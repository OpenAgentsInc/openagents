import {
  addDeclaredRoute,
  declareRoute,
  isValidRouteAuthScope,
  ROUTE_AUTH_SCOPES,
  validateDeclaredRouteSpecs,
  type DeclaredRouteHandler,
  type DeclaredRouteSpec,
  type RouteAuthScope,
  type RouteHttpMethod
} from "../lib/routeAuthCore.ts"

export {
  addDeclaredRoute,
  declareRoute,
  isValidRouteAuthScope,
  ROUTE_AUTH_SCOPES,
  validateDeclaredRouteSpecs,
  type DeclaredRouteHandler,
  type DeclaredRouteSpec,
  type RouteAuthScope,
  type RouteHttpMethod
}

/**
 * Registered static authorization policy for 1Password secret providers and
 * ephemeral in-thread Secret Request routes (`src/server/routes/secretRoutes.ts`).
 */
export const SECRET_ROUTE_AUTH_SPECS = {
  listProviders: {
    method: "GET",
    path: "/api/secrets/providers",
    authScope: "authenticated",
    summary: "List configured secret provider metadata (zero credentials or tokens)"
  },
  testProviderReference: {
    method: "POST",
    path: "/api/secrets/providers/test",
    authScope: "authenticated",
    summary: "Validate and probe 1Password secret reference readability without returning secret values"
  },
  listSessionRequests: {
    method: "GET",
    path: "/api/sessions/:id/secret-requests",
    authScope: "authenticated",
    summary: "List metadata-only ephemeral secret requests for a session"
  },
  createSessionRequest: {
    method: "POST",
    path: "/api/sessions/:id/secret-requests",
    authScope: "authenticated",
    summary: "Create a pending ephemeral secret request in session memory (never persisted to transcripts)"
  },
  answerSessionRequest: {
    method: "POST",
    path: "/api/sessions/:id/secret-requests/:requestId/answer",
    authScope: "authenticated",
    summary: "Answer a pending secret request via 1Password op:// reference or direct masked input in session memory"
  },
  consumeSandboxSecretRef: {
    method: "POST",
    path: "/api/internal/sandbox/secrets/consume",
    authScope: "internal_secret",
    summary: "Consume a one-time ephemeral secret ref for loopback proxy injection using the sandbox bridge secret"
  }
} as const satisfies Record<string, DeclaredRouteSpec>

export const SECRET_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  SECRET_ROUTE_AUTH_SPECS
)

/**
 * Registered static authorization policy for Diagnostics & Managed Policy routes
 * (`src/server/routes/diagnosticsRoutes.ts`).
 */
export const DIAGNOSTICS_ROUTE_AUTH_SPECS = {
  getDiagnostics: {
    method: "GET",
    path: "/api/diagnostics",
    authScope: "authenticated",
    summary: "Inspect live Convex/Sandbox/Desktop connection health, recent trace IDs, host CPU/RAM pressure, OTLP config, and active managed policy"
  },
  updateOtlpConfig: {
    method: "PUT",
    path: "/api/diagnostics/otlp",
    authScope: "authenticated",
    summary: "Update OpenTelemetry OTLP export configuration (enforcing enterprise ManagedPolicy lockouts)"
  }
} as const satisfies Record<string, DeclaredRouteSpec>

export const DIAGNOSTICS_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  DIAGNOSTICS_ROUTE_AUTH_SPECS
)

/**
 * Registered static authorization policy for Metered Web Search & URL/PDF Reader routes
 * (`src/server/routes/webReaderRoutes.ts`).
 */
export const WEB_READER_ROUTE_AUTH_SPECS = {
  searchWeb: {
    method: "POST",
    path: "/api/web/search",
    authScope: "authenticated",
    summary: "Run a metered Exa web search with parameter clamping and untrusted-content attribution"
  },
  fetchWeb: {
    method: "POST",
    path: "/api/web/fetch",
    authScope: "authenticated",
    summary: "Fetch and extract clean text/metadata from public HTTPS URLs, arXiv papers, or PDFs with SSRF protection"
  }
} as const satisfies Record<string, DeclaredRouteSpec>

export const WEB_READER_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  WEB_READER_ROUTE_AUTH_SPECS
)

/**
 * Registered static authorization policy for OpenAgents Cloud hosted inference gateway
 * (`src/server/routes/inferenceRoutes.ts`).
 */
export const INFERENCE_ROUTE_AUTH_SPECS = {
  chatCompletions: {
    method: "POST",
    path: "/api/v1/inference",
    authScope: "authenticated",
    summary:
      "Stream or run OpenAgents Cloud OpenAI-compatible Chat Completions via Vertex AI for logged-in accounts"
  },
  prewarmOptions: {
    method: "OPTIONS",
    path: "/api/v1/inference",
    authScope: "public",
    summary:
      "Prewarm TLS/HTTP2 connection to the inference gateway and advertise supported request encodings"
  },
  openAiChatCompletions: {
    method: "POST",
    path: "/api/v1/chat/completions",
    authScope: "authenticated",
    summary:
      "OpenAI-compatible Chat Completions alias delegating directly to /api/v1/inference with @tier:* and X-OpenAgents-Min-Tier enforcement"
  },
  openAiChatCompletionsOptions: {
    method: "OPTIONS",
    path: "/api/v1/chat/completions",
    authScope: "public",
    summary:
      "Prewarm TLS/HTTP2 connection to the OpenAI-compatible /api/v1/chat/completions alias"
  }
} as const satisfies Record<string, DeclaredRouteSpec>

export const INFERENCE_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  INFERENCE_ROUTE_AUTH_SPECS
)

/**
 * Registered static authorization policy for Unified Cross-Platform Auto-Updater manifest
 * (`src/server/routes/updateRoutes.ts`).
 */
export const UPDATE_ROUTE_AUTH_SPECS = {
  getManifest: {
    method: "GET",
    path: "/api/updates/manifest",
    authScope: "public",
    summary:
      "Return latest OpenAgents update manifest (dev tracks main commits; production tracks SemVer version bumps)"
  }
} as const satisfies Record<string, DeclaredRouteSpec>

export const UPDATE_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  UPDATE_ROUTE_AUTH_SPECS
)

/**
 * Registered static authorization policy for Sovereign Portable Identity (NIP-98 /
 * NIP-AGENT kind 30187) & Owner-Encrypted NIP-ATIF export routes
 * (`src/server/routes/nostrIdentityRoutes.ts`).
 */
export const NOSTR_IDENTITY_ROUTE_AUTH_SPECS = {
  authNip98: {
    method: "POST",
    path: "/api/auth/nostr/nip98",
    authScope: "public",
    summary:
      "Verify a BIP-340 signed NIP-98 (kind 27235) Nostr auth event with replay protection and issue a session or link npub identity"
  },
  getSovereignIdentity: {
    method: "GET",
    path: "/api/identity/sovereign",
    authScope: "authenticated",
    summary:
      "Fetch linked Nostr npub, data-rights flags (owner-encrypted default & eval opt-in), and export summary"
  },
  updateDataRights: {
    method: "PUT",
    path: "/api/identity/data-rights",
    authScope: "authenticated",
    summary:
      "Update per-account ownerEncryptedDefault and explicit allowRedactedEvalSharing consent flags"
  },
  exportNipAgent: {
    method: "POST",
    path: "/api/identity/nip-agent/export",
    authScope: "authenticated",
    summary:
      "Export a BIP-340 signed, deterministically secret-scrubbed NIP-AGENT (kind 30187) portable agent/runtime definition"
  },
  importNipAgent: {
    method: "POST",
    path: "/api/identity/nip-agent/import",
    authScope: "authenticated",
    summary:
      "Verify BIP-340 signature, canonical digest, and secret hygiene before importing a signed NIP-AGENT (kind 30187) bundle"
  },
  exportAtif: {
    method: "POST",
    path: "/api/identity/atif/export",
    authScope: "authenticated",
    summary:
      "Export an owner-encrypted AES-256-GCM NIP-ATIF bundle by default, or deterministic PII/secret-redacted eval export only when explicitly consented"
  }
} as const satisfies Record<string, DeclaredRouteSpec>

export const NOSTR_IDENTITY_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  NOSTR_IDENTITY_ROUTE_AUTH_SPECS
)

/**
 * Static route authorization policy registry for every route declared in
 * `src/server/apiRoutes.ts`. Verified at build time by `scripts/check-architecture.mjs`.
 */
export const API_ROUTE_AUTH_POLICY: Readonly<Record<string, RouteAuthScope>> = {
  "GET /api/health": "public",
  "GET /.well-known/jwks.json": "public",
  "POST /api/auth/sync-token": "authenticated",
  "GET /api/auth/me": "public",
  "GET /api/auth/account": "public",
  "GET /api/auth/workos/config": "public",
  "GET /api/auth/workos/oauth/start": "public",
  "POST /api/auth/workos/magic/start": "public",
  "POST /api/auth/workos/magic/verify": "public",
  "POST /api/auth/workos/exchange": "oauth_scoped",
  "POST /api/auth/refresh": "oauth_scoped",
  "GET /api/auth/login": "public",
  "POST /api/auth/workos/action": "internal_secret",
  "POST /api/auth/workos/webhook": "public",
  "GET /api/auth/workos/callback": "oauth_scoped",
  "GET /api/auth/github/connect": "authenticated",
  "POST /api/auth/github/connect": "authenticated",
  "POST /api/integrations/github/connect": "authenticated",
  "GET /api/integrations/github/token": "authenticated",
  "POST /api/integrations/github/token": "authenticated",
  "DELETE /api/integrations/github/token": "authenticated",
  "POST /api/integrations/github/tools/execute": "authenticated",
  "GET /api/auth/github/native-start": "oauth_scoped",
  "GET /api/auth/github/native-complete": "oauth_scoped",
  "GET /auth/github/callback": "oauth_scoped",
  "GET /api/auth/github/callback": "oauth_scoped",
  "POST /api/auth/github/disconnect": "authenticated",
  "GET /api/credits/status": "authenticated",
  "POST /api/credits/claim": "authenticated",
  "GET /api/mode": "authenticated",
  "POST /api/credits/checkout": "authenticated",
  "POST /api/credits/redeem": "authenticated",
  "GET /api/billing/profile": "authenticated",
  "PATCH /api/billing/profile": "authenticated",
  "POST /api/billing/portal": "authenticated",
  "GET /api/billing/history": "authenticated",
  "POST /api/webhooks/stripe-credits": "public",
  "POST /api/voice/token": "authenticated",
  "POST /api/audio/transcriptions": "authenticated",
  "POST /api/sync/promote": "authenticated",
  "GET /api/sync/promoted": "authenticated",
  "GET /api/auth/logout": "public",
  "POST /api/auth/logout": "public",
  "POST /api/auth/revoke": "public",
  "GET /api/v1/conversations": "authenticated",
  "POST /api/v1/conversations": "authenticated",
  "POST /api/v1/conversations/import": "authenticated",
  "POST /api/v1/conversations/import/batch": "authenticated",
  "POST /api/v1/conversations/import/uploads": "authenticated",
  "PUT /api/v1/conversations/import/uploads/:uploadId/parts/:index": "authenticated",
  "POST /api/v1/conversations/import/uploads/:uploadId/complete": "authenticated",
  "DELETE /api/v1/conversations/import/uploads/:uploadId": "authenticated",
  "POST /api/internal/sandbox/events": "internal_secret",
  "POST /api/internal/sandbox/checkpoint": "internal_secret",
  "POST /api/internal/sandbox/recover": "internal_secret",
  "GET /api/v1/conversations/:id": "authenticated",
  "PATCH /api/v1/conversations/:id/meta": "authenticated",
  "GET /api/v1/conversations/:id/events": "authenticated",
  "GET /api/v1/conversations/:id/stream": "authenticated",
  "POST /api/v1/sync": "authenticated",
  "GET /api/v1/control/sessions": "authenticated",
  "POST /api/v1/control/sessions/read": "authenticated",
  "POST /api/v1/control/sessions/send": "authenticated",
  "POST /api/v1/control/sessions/stop": "authenticated",
  "GET /api/v1/usage/summary": "authenticated",
  "GET /api/v1/credits/ledger": "authenticated",
  "GET /api/v1/account/stream": "authenticated",
  "GET /api/sessions/:id/snapshot": "authenticated",
  "GET /api/sessions/:id/goal": "authenticated",
  "GET /api/sessions/:id/stream": "authenticated",
  "POST /api/sessions/:id/turn": "authenticated",
  "POST /api/sessions/:id/approve": "authenticated",
  "POST /api/sessions/:id/steer": "authenticated",
  "POST /api/sessions/:id/stop": "authenticated",
  "GET /api/environments": "authenticated",
  "POST /api/environments": "authenticated",
  "DELETE /api/environments/:id": "authenticated",
  "GET /api/teams": "authenticated",
  "POST /api/teams": "authenticated",
  "GET /api/teams/:id": "team_member",
  "PATCH /api/teams/:id": "team_member",
  "POST /api/teams/:id/members": "team_member",
  "PATCH /api/teams/:id/members/:memberId": "team_member",
  "DELETE /api/teams/:id/members/:memberId": "team_member",
  "POST /api/teams/invitations/:inviteId/accept": "authenticated",
  "DELETE /api/teams/invitations/:inviteId": "team_member",
  "GET /api/desktop/hosts": "authenticated",
  "GET /api/chat/environments/v1": "authenticated",
  "POST /api/desktop/token": "authenticated",
  "POST /api/desktop/pair/init": "public",
  "POST /api/desktop/pair/approve": "authenticated",
  "POST /api/desktop/pair/claim": "public",
  "POST /api/desktop/hosts/register": "authenticated",
  "POST /api/desktop/hosts/:id/grants": "authenticated",
  "POST /api/desktop/hosts/:id/revoke": "authenticated",
  "POST /api/desktop/hosts/:id/heartbeat": "authenticated",
  "GET /api/desktop/hosts/:id/poll": "authenticated",
  "POST /api/desktop/hosts/:id/results/:requestId": "authenticated",
  "POST /api/desktop/hosts/:id/exec/start": "authenticated",
  "POST /api/desktop/hosts/:id/exec/poll": "authenticated",
  "POST /api/desktop/hosts/:id/exec/kill": "authenticated",
  "POST /api/desktop/hosts/:id/exec-results/:requestId": "authenticated",
  "POST /api/desktop/hosts/:id/control": "authenticated",
  "POST /api/desktop/hosts/:id/control-results/:commandId": "authenticated",
  "GET /api/desktop/hosts/:id/control-audit": "authenticated",
  "GET /api/internal/desktop/hosts": "internal_secret",
  "POST /api/internal/desktop/exec": "internal_secret",
  "GET /api/memory/facts": "authenticated",
  "POST /api/memory/facts": "authenticated",
  "PATCH /api/memory/facts": "authenticated",
  "DELETE /api/memory/facts": "authenticated",
  "GET /api/memory/verify": "authenticated",
  "GET /api/internal/memory/facts": "internal_secret",
  "POST /api/internal/memory/facts": "internal_secret",
  "PATCH /api/internal/memory/facts": "internal_secret",
  "DELETE /api/internal/memory/facts": "internal_secret",
  "GET /api/internal/memory/verify": "internal_secret",
  "POST /api/internal/chats/list": "internal_secret",
  "POST /api/internal/chats/read": "internal_secret",
  "POST /api/internal/chats/search": "internal_secret",
  "POST /api/v1/traces/check": "authenticated",
  "POST /api/v1/traces/uploads": "authenticated",
  "PUT /api/v1/traces/uploads/:uploadId/chunks/:index": "authenticated",
  "POST /api/v1/traces/uploads/:uploadId/complete": "authenticated",
  "POST /api/v1/traces": "authenticated",
  "GET /api/v1/traces/search": "authenticated",
  "GET /api/v1/traces/stats": "authenticated",
  "GET /api/v1/traces": "authenticated",
  "GET /api/v1/traces/:id/raw": "authenticated",
  "GET /api/v1/traces/:id/steps": "authenticated",
  "GET /api/v1/traces/:id": "authenticated",
  "DELETE /api/v1/traces/:id": "authenticated"
}

/**
 * Static route authorization policy registry for AgentReady discovery & public
 * documentation routes (`src/server/AgentReadyRoutes.ts`).
 */
export const AGENT_READY_ROUTE_AUTH_POLICY: Readonly<Record<string, RouteAuthScope>> = {
  "GET /robots.txt": "public",
  "GET /.well-known/security.txt": "public",
  "GET /security.txt": "public",
  "GET /sitemap.xml": "public",
  "GET /schemamap.xml": "public",
  "GET /feeds/pages.jsonl": "public",
  "GET /llms.txt": "public",
  "GET /llms-full.txt": "public",
  "GET /docs/llms.txt": "public",
  "GET /api/llms.txt": "public",
  "GET /docs/integrations/claude-code.md": "public",
  "GET /docs/integrations/codex.md": "public",
  "GET /docs/integrations/cursor.md": "public",
  "GET /docs/integrations/cline.md": "public",
  "GET /docs/integrations/roo-code.md": "public",
  "GET /docs/integrations/opencode.md": "public",
  "GET /docs/integrations/openai-node.md": "public",
  "GET /docs/integrations/openai-python.md": "public",
  "GET /index.md": "public",
  "GET /AGENTS.md": "public",
  "GET /agents.md": "public",
  "GET /skill.md": "public",
  "GET /agents/register.md": "public",
  "GET /auth.md": "public",
  "GET /import.md": "public",
  "GET /.well-known/ard.json": "public",
  "GET /.well-known/ai-catalog.json": "public",
  "GET /.well-known/api-catalog": "public",
  "GET /openapi.json": "public",
  "GET /api/openapi.json": "public",
  "GET /server.json": "public",
  "GET /.well-known/mcp/server-card.json": "public",
  "GET /mcp/server-card": "public",
  "GET /mcp/gateway/server-card": "public",
  "GET /.well-known/oauth-authorization-server": "public",
  "GET /.well-known/openid-configuration": "public",
  "GET /.well-known/oauth-protected-resource/api/v1": "public",
  "OPTIONS /api/auth/agent/identity": "public",
  "GET /api/auth/agent/identity": "oauth_scoped",
  "POST /api/auth/agent/identity": "oauth_scoped",
  "OPTIONS /api/auth/agent/claim": "public",
  "GET /api/auth/agent/claim": "oauth_scoped",
  "POST /api/auth/agent/claim": "oauth_scoped",
  "OPTIONS /api/auth/agent/events": "public",
  "GET /api/auth/agent/events": "oauth_scoped",
  "POST /api/auth/agent/events": "oauth_scoped",
  "GET /.well-known/agent-card.json": "public",
  "GET /.well-known/agent.json": "public",
  "GET /.well-known/agent-skills/index.json": "public",
  "GET /.well-known/agent-skills/openagents/SKILL.md": "public",
  "OPTIONS /ask": "public",
  "GET /ask": "public",
  "POST /ask": "public"
}

/**
 * Static route authorization policy registry for `src/mcp/HttpRoutes.ts`.
 */
export const MCP_HTTP_ROUTE_AUTH_POLICY: Readonly<Record<string, RouteAuthScope>> = {
  "GET /.well-known/oauth-protected-resource": "public",
  "GET /.well-known/oauth-protected-resource/mcp": "public",
  "GET /.well-known/oauth-protected-resource/mcp/gateway": "public",
  "GET /.well-known/oauth-client.json": "public",
  "POST /api/mcp/events/webhook/:subscriptionId": "public",
  "OPTIONS /mcp": "public",
  "GET /mcp": "oauth_scoped",
  "DELETE /mcp": "oauth_scoped",
  "POST /mcp": "oauth_scoped",
  "OPTIONS /mcp/gateway": "public",
  "GET /mcp/gateway": "oauth_scoped",
  "DELETE /mcp/gateway": "oauth_scoped",
  "POST /mcp/gateway": "oauth_scoped",
  "POST /api/mcp/gateway/skills": "oauth_scoped",
  "POST /api/mcp/gateway/search": "oauth_scoped",
  "POST /api/mcp/gateway/describe": "oauth_scoped",
  "POST /api/mcp/gateway/call": "oauth_scoped",
  "POST /api/mcp/gateway/execute": "oauth_scoped",
  "POST /api/mcp/gateway/resume": "oauth_scoped",
  "POST /api/mcp/gateway/resource": "oauth_scoped",
  "POST /api/internal/mcp/gateway/skills": "internal_secret",
  "POST /api/internal/mcp/gateway/search": "internal_secret",
  "POST /api/internal/mcp/gateway/describe": "internal_secret",
  "POST /api/internal/mcp/gateway/call": "internal_secret",
  "POST /api/internal/mcp/gateway/execute": "internal_secret",
  "POST /api/internal/mcp/gateway/resume": "internal_secret",
  "POST /api/internal/mcp/gateway/resource": "internal_secret"
}

/**
 * Registered static authorization policy for Cloud KMS & Enterprise BYOK/CMEK
 * encryption routes (`src/server/routes/encryptionRoutes.ts`, Wave E0).
 */
export const ENCRYPTION_ROUTE_AUTH_SPECS = {
  encryptionStatus: {
    method: "GET",
    path: "/api/encryption/status",
    authScope: "authenticated",
    summary:
      "Inspect active Cloud KMS provider mode, active tenant keyEpoch, and team CMEK status"
  },
  registerTeamCmk: {
    method: "POST",
    path: "/api/teams/:teamId/cmk",
    authScope: "team_member",
    summary:
      "Verify customer KMS key round-trip access, register cmkConfigurations, and provision a CMEK-wrapped tenant DEK"
  },
  evictTeamCmk: {
    method: "POST",
    path: "/api/teams/:teamId/cmk/evict",
    authScope: "team_member",
    summary:
      "Immediately evict and zeroize all cached RAM DEKs for a team (instant CMEK kill-switch)"
  }
} as const satisfies Record<string, DeclaredRouteSpec>

export const ENCRYPTION_ROUTE_SPECS_REGISTRY: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  ENCRYPTION_ROUTE_AUTH_SPECS
)

/**
 * Registered static authorization policy for RFC 8628-compatible Agent Device Auth &
 * scoped `oa_mcp1.*` token management routes (`src/server/routes/agentDeviceAuthRoutes.ts`, #14514).
 */
export const AGENT_DEVICE_AUTH_ROUTE_AUTH_SPECS = {
  startOptions: {
    method: "OPTIONS",
    path: "/api/auth/device/start",
    authScope: "public",
    summary: "CORS preflight for zero-install agent device authorization start"
  },
  start: {
    method: "POST",
    path: "/api/auth/device/start",
    authScope: "public",
    summary: "Start an RFC 8628-compatible browser-approved agent device authorization flow"
  },
  pollOptions: {
    method: "OPTIONS",
    path: "/api/auth/device/poll",
    authScope: "public",
    summary: "CORS preflight for agent device authorization polling"
  },
  poll: {
    method: "POST",
    path: "/api/auth/device/poll",
    authScope: "public",
    summary: "Single-consume poll for an approved scoped oa_mcp1.* agent token"
  },
  lookup: {
    method: "GET",
    path: "/api/auth/device/lookup",
    authScope: "authenticated",
    summary: "Inspect a pending user_code and list the signed-in user's teams & projects for /activate"
  },
  approve: {
    method: "POST",
    path: "/api/auth/device/approve",
    authScope: "authenticated",
    summary: "Approve a pending agent user_code and bind a scoped oa_mcp1.* token to the chosen team/visibility"
  },
  deny: {
    method: "POST",
    path: "/api/auth/device/deny",
    authScope: "authenticated",
    summary: "Deny a pending agent user_code"
  },
  listTokens: {
    method: "GET",
    path: "/api/auth/agent/tokens",
    authScope: "authenticated",
    summary: "List active and historical scoped agent tokens issued by the signed-in user"
  },
  issueToken: {
    method: "POST",
    path: "/api/auth/agent/tokens",
    authScope: "authenticated",
    summary: "Directly mint a scoped, revocable oa_mcp1.* agent token bound to a team/project/visibility"
  },
  revokeToken: {
    method: "DELETE",
    path: "/api/auth/agent/tokens/:sessionId",
    authScope: "authenticated",
    summary: "Immediately revoke a scoped agent token across both MCP and REST /api/v1 endpoints"
  }
} as const satisfies Record<string, DeclaredRouteSpec>

export const AGENT_DEVICE_AUTH_ROUTE_SPECS_REGISTRY: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  AGENT_DEVICE_AUTH_ROUTE_AUTH_SPECS
)

/**
 * Static route authorization policy specs for headless AI Agent self-registration
 * and owner GitHub linking (`src/server/routes/agentSelfRegistrationRoutes.ts`).
 */
export const AGENT_SELF_REGISTRATION_ROUTE_AUTH_SPECS = {
  registerOptions: {
    method: "OPTIONS",
    path: "/api/auth/agent/register",
    authScope: "public",
    summary: "CORS preflight for headless AI agent self-registration"
  },
  register: {
    method: "POST",
    path: "/api/auth/agent/register",
    authScope: "public",
    summary: "Self-register a headless AI agent account and receive a human GitHub verification link ($5.00 credit)"
  },
  pollOptions: {
    method: "OPTIONS",
    path: "/api/auth/agent/register/poll",
    authScope: "public",
    summary: "CORS preflight for headless AI agent registration key polling"
  },
  poll: {
    method: "POST",
    path: "/api/auth/agent/register/poll",
    authScope: "public",
    summary: "Single-consume poll for a GitHub-verified agent oa_live_... API key and $5.00 credit balance"
  },
  statusOptions: {
    method: "OPTIONS",
    path: "/api/auth/agent/status",
    authScope: "public",
    summary: "CORS preflight for agent registration or active key status check"
  },
  status: {
    method: "GET",
    path: "/api/auth/agent/status",
    authScope: "public",
    summary: "Non-destructive status check for a pending registration_token or active oa_live_... agent API key"
  },
  githubStart: {
    method: "GET",
    path: "/api/auth/agent/github/start",
    authScope: "oauth_scoped",
    summary: "Direct owner GitHub OAuth verification link for a pending AI agent registration (no OpenAgents UI required)"
  }
} as const satisfies Record<string, DeclaredRouteSpec>

export const AGENT_SELF_REGISTRATION_ROUTE_SPECS_REGISTRY: ReadonlyArray<DeclaredRouteSpec> =
  Object.values(AGENT_SELF_REGISTRATION_ROUTE_AUTH_SPECS)

/**
 * Registered static authorization policy for Model Mesh MVP routes
 * (`src/server/routes/meshRoutes.ts`, #14625).
 */
export const MESH_ROUTE_AUTH_SPECS = {
  overview: { method: "GET", path: "/api/mesh/overview", authScope: "public", summary: "Public Model Mesh aggregate network summary enriched with authenticated account state when signed in" },
  topology: { method: "GET", path: "/api/mesh/topology", authScope: "authenticated", summary: "Project live paired Desktop hosts, hosted OpenAgents Pylons, and PirateFace swarm telemetry into SplineGraph topology" },
  listApiKeys: { method: "GET", path: "/api/mesh/api-keys", authScope: "authenticated", summary: "List non-secret metadata for account-owned oa_live_ Model Mesh API keys" },
  createApiKey: { method: "POST", path: "/api/mesh/api-keys", authScope: "authenticated", summary: "Mint a new oa_live_ Model Mesh API key (returning plaintext secret once; supports atomic rotateKeyId)" },
  updateApiKey: { method: "PATCH", path: "/api/mesh/api-keys/:id", authScope: "authenticated", summary: "Update label or minTier privacy floor on an active Model Mesh API key" },
  revokeApiKey: { method: "DELETE", path: "/api/mesh/api-keys/:id", authScope: "authenticated", summary: "Immediately revoke a Model Mesh API key so future bearer requests fail closed with 401" },
  piratefacePyramid: { method: "GET", path: "/api/mesh/pirateface/pyramid", authScope: "public", summary: "Passkey-free 60s SWR-cached PirateFace BEP 52 swarm pyramid graph with strict IP/passkey redaction and offline fallback" },
  piratefaceSearch: { method: "GET", path: "/api/mesh/pirateface/search", authScope: "public", summary: "Passkey-free 60s SWR-cached PirateFace open-weight model/quant search returning sanitized BEP 52 btmh roots and seeder counts" },
  piratefaceBySha256: { method: "POST", path: "/api/mesh/pirateface/by-sha256", authScope: "public", summary: "Passkey-free bounded (<= 32 hashes) SHA-256 to BEP 52 piecesRoot and seeder count lookup for /models/:slug and Forge" },
  piratefaceBySha256Query: { method: "GET", path: "/api/mesh/pirateface/by-sha256", authScope: "public", summary: "Passkey-free 60s SWR-cached single-hash GET alias (?sha256=...) returning BEP 52 btmh and live seeder count for /swarm and /models/:slug" },
  remoteSwarmControl: { method: "POST", path: "/api/mesh/swarm/control", authScope: "authenticated", summary: "Dispatch authenticated remote Seed, Pause, or Resume commands to an owned paired Desktop host over DesktopHostHub" },
  announcePylon: { method: "POST", path: "/api/mesh/v1/pylons/announce", authScope: "authenticated", summary: "Register or refresh an authenticated PLANE_3 Pylon candidate or signed kind 30200 NIP-PYLON beacon" },
  removePylon: { method: "DELETE", path: "/api/mesh/v1/pylons/:id", authScope: "authenticated", summary: "Remove an owner-authenticated PLANE_3 Pylon candidate and its cached prefix affinity hints" },
  recordCacheAffinity: { method: "POST", path: "/api/mesh/v1/pylons/cache-affinity", authScope: "authenticated", summary: "Admit a signed monotonic KV prefix cache-affinity hint for sticky PLANE_3 Pylon routing" }
} as const satisfies Record<string, DeclaredRouteSpec>

export const STATUS_ROUTE_AUTH_SPECS = {
  snapshot: {
    method: "GET",
    path: "/api/status/snapshot",
    authScope: "public",
    summary: "Fetch public sanitized 4-plane network status, tok/s throughput, online devices, and provisioning posture"
  },
  stream: {
    method: "GET",
    path: "/api/status/stream",
    authScope: "public",
    summary: "Stream 2-second coalesced public network status snapshots over SSE"
  },
  usage: {
    method: "GET",
    path: "/api/status/usage",
    authScope: "public",
    summary: "Fetch sanitized network-wide token, request, and spend usage time-series across 24h, 7d, 30d, and 90d"
  }
} as const satisfies Record<string, DeclaredRouteSpec>

export const STATUS_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  STATUS_ROUTE_AUTH_SPECS
)

export const EFFUSE_TPS_ROUTE_AUTH_SPECS = {
  overview: {
    method: "GET",
    path: "/effuse/tps",
    authScope: "public",
    summary: "Render Effuse SSR + X-Effuse 4-plane live tokens/sec observatory overview"
  },
  devices: {
    method: "GET",
    path: "/effuse/tps/devices",
    authScope: "public",
    summary: "Render Effuse compute planes, pressure hotspots, and filterable device directory"
  },
  usagePage: {
    method: "GET",
    path: "/effuse/tps/usage",
    authScope: "public",
    summary: "Render Effuse network and optional account token, spend, and request usage dashboard"
  },
  fleetPage: {
    method: "GET",
    path: "/effuse/tps/fleet",
    authScope: "public",
    summary: "Render Effuse hardware fleet tok/s benchmarks and live model family throughput"
  },
  snapshot: {
    method: "GET",
    path: "/api/effuse/tps/snapshot",
    authScope: "public",
    summary: "Fetch Effuse-served public sanitized 4-plane tok/s and device capacity snapshot"
  },
  stream: {
    method: "GET",
    path: "/api/effuse/tps/stream",
    authScope: "public",
    summary: "Stream 2-second coalesced Effuse tok/s snapshots over SSE"
  },
  usageApi: {
    method: "GET",
    path: "/api/effuse/tps/usage",
    authScope: "public",
    summary: "Fetch Effuse-served sanitized network-wide token, spend, and request usage series"
  },
  usageCsv: {
    method: "GET",
    path: "/api/effuse/tps/usage.csv",
    authScope: "public",
    summary: "Export Effuse network token, request, and USD spend time-series as CSV"
  },
  fleetApi: {
    method: "GET",
    path: "/api/effuse/tps/fleet",
    authScope: "public",
    summary: "Fetch live model-family tok/s paired with hardware fleet throughput benchmarks"
  }
} as const satisfies Record<string, DeclaredRouteSpec>

export const EFFUSE_TPS_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  EFFUSE_TPS_ROUTE_AUTH_SPECS
)

export const DECLAUDE_ROUTE_AUTH_SPECS = {
  landing: {
    method: "GET",
    path: "/declaude",
    authScope: "public",
    summary: "Render public Effuse SSR Declaude Initiative landing page (7-layer drop-in replacement matrix & 60s quickstart)"
  },
  markdown: {
    method: "GET",
    path: "/declaude.md",
    authScope: "public",
    summary: "Serve plain-Markdown agent-readable Declaude Initiative landing page and 7-layer replacement matrix"
  }
} as const satisfies Record<string, DeclaredRouteSpec>

export const DECLAUDE_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  DECLAUDE_ROUTE_AUTH_SPECS
)

export const MESH_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  MESH_ROUTE_AUTH_SPECS
)

/**
 * Static route authorization policy registry for `src/mcp/GatewayRoutes.ts`.
 */
export const MCP_GATEWAY_ROUTE_AUTH_POLICY: Readonly<Record<string, RouteAuthScope>> = {
  "GET /api/projects/:id/mcp/connectors": "authenticated",
  "GET /api/projects/:id/mcp/connectors/:connectorId/health": "authenticated",
  "POST /api/projects/:id/mcp/connectors/:connectorId/probe": "authenticated",
  "POST /api/projects/:id/mcp/connectors": "authenticated",
  "DELETE /api/projects/:id/mcp/connectors/:connectorId": "authenticated",
  "POST /api/projects/:id/mcp/connectors/:connectorId/oauth/start": "authenticated",
  "POST /api/projects/:id/mcp/connectors/:connectorId/account": "authenticated",
  "GET /api/mcp/oauth/callback": "oauth_scoped",
  "POST /api/mcp/oauth/complete-url": "authenticated",
  "GET /api/projects/:id/mcp/resource": "authenticated",
  "GET /api/projects/:id/mcp/tools": "authenticated",
  "GET /api/projects/:id/mcp/skills": "authenticated",
  "POST /api/projects/:id/mcp/call": "authenticated",
  "POST /mcp/up/:plugin": "authenticated",
  "GET /mcp/up/:plugin": "authenticated",
  "DELETE /mcp/up/:plugin": "authenticated",
  "POST /api/internal/mcp/tools": "internal_secret",
  "POST /api/internal/mcp/skills": "internal_secret",
  "POST /api/internal/mcp/call": "internal_secret"
}

/**
 * Unified lookup map of all statically declared route authorization policies
 * across `apiRoutes.ts`, `AgentReadyRoutes.ts`, and `src/mcp/*Routes.ts`.
 */
export const STATIC_ROUTE_AUTH_POLICY: Readonly<Record<string, RouteAuthScope>> = {
  ...API_ROUTE_AUTH_POLICY,
  ...AGENT_READY_ROUTE_AUTH_POLICY,
  ...MCP_HTTP_ROUTE_AUTH_POLICY,
  ...MCP_GATEWAY_ROUTE_AUTH_POLICY
}

/**
 * Static route authorization policy specs for `src/server/routes/gatewayV1Routes.ts`
 * (`https://openagents.com/api/v1` Discount Inference Gateway — `#14712`, `GW-01..GW-07`).
 */
export const GATEWAY_V1_ROUTE_AUTH_SPECS = {
  listModels: { method: "GET", path: "/api/v1/models", authScope: "public", summary: "List live OpenAgents inference models, USD pricing, reference list discounts, ZDR, and Merkle roots" },
  listPublicModels: { method: "GET", path: "/api/public/models", authScope: "public", summary: "Unauthenticated public model catalog alias with SHA-256 pricing_version" },
  pricingChanges: { method: "GET", path: "/api/v1/pricing/changes", authScope: "authenticated", summary: "Poll idempotent RFC 3339 pricing change feed for OpenAgents catalog models" },
  modelSupply: { method: "GET", path: "/api/v1/models/supply", authScope: "authenticated", summary: "Preflight supply count under price ceiling, ZDR, quantization, and prompt-cache filters" },
  openApiSpec: { method: "GET", path: "/api/v1/openapi.json", authScope: "public", summary: "Serve OpenAPI 3.1 machine-readable specification for https://openagents.com/api/v1" },
  accountBalance: { method: "GET", path: "/api/v1/account/balance", authScope: "authenticated", summary: "Read prepaid USD balance, available balance, reserved holds, and auto-recharge status" },
  getAutoRecharge: { method: "GET", path: "/api/v1/account/auto-recharge", authScope: "authenticated", summary: "Read account USD prepaid auto-recharge configuration" },
  putAutoRecharge: { method: "PUT", path: "/api/v1/account/auto-recharge", authScope: "authenticated", summary: "Configure account USD prepaid auto-recharge threshold and top-up amount" },
  usageRequests: { method: "GET", path: "/api/v1/usage/requests", authScope: "authenticated", summary: "List cursor-paginated metadata-only settled inference request receipts (zero prompt bodies)" },
  usageDaily: { method: "GET", path: "/api/v1/usage/daily", authScope: "authenticated", summary: "Read inclusive calendar daily USD spend, savings, and honest cache_hit_pct aggregates" },
  usageTeamSavings: { method: "GET", path: "/api/v1/usage/team-savings", authScope: "authenticated", summary: "Read cumulative billed vs list USD savings, per-model/key breakdown, and dedicated fleet upsell signal" },
  listKeyTaskBudgets: { method: "GET", path: "/api/v1/keys/:keyId/task-budgets", authScope: "authenticated", summary: "List per-task USD micro-budgets owned by an API key" },
  createKeyTaskBudget: { method: "POST", path: "/api/v1/keys/:keyId/task-budgets", authScope: "authenticated", summary: "Create a per-task USD micro-budget for an autonomous agent run" },
  getKeyTaskBudget: { method: "GET", path: "/api/v1/keys/:keyId/task-budgets/:budgetId", authScope: "authenticated", summary: "Inspect a single per-task USD micro-budget" },
  patchKeyTaskBudget: { method: "PATCH", path: "/api/v1/keys/:keyId/task-budgets/:budgetId", authScope: "authenticated", summary: "Update label or USD cap of an open per-task budget" },
  closeKeyTaskBudget: { method: "POST", path: "/api/v1/keys/:keyId/task-budgets/:budgetId/close", authScope: "authenticated", summary: "Close a per-task USD budget to prevent further inference holds" },
  imagesGenerations: { method: "POST", path: "/api/v1/images/generations", authScope: "authenticated", summary: "Generate or edit images via Vertex AI Imagen 4 & Gemini Image billed to OpenAgents USD cloud credits" },
  openAiImagesGenerations: { method: "POST", path: "/v1/images/generations", authScope: "authenticated", summary: "OpenAI-compatible /v1/images/generations alias billed to OpenAgents USD cloud credits" }
} as const satisfies Record<string, DeclaredRouteSpec>

export const GATEWAY_V1_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  GATEWAY_V1_ROUTE_AUTH_SPECS
)

/**
 * Registered static authorization policy for v0.4+ gated OpenAgents Data Broker routes
 * (`src/server/routes/dataBrokerRoutes.ts`).
 */
export const DATA_BROKER_ROUTE_AUTH_SPECS = {
  checkDigests: {
    method: "POST",
    path: "/api/v1/data-broker/check-digests",
    authScope: "authenticated",
    summary: "Check which ATIF-v1.8 stepsDigests are already owned by the OpenAgents Data Broker"
  },
  estimate: {
    method: "POST",
    path: "/api/v1/data-broker/estimate",
    authScope: "authenticated",
    summary: "Issue a signed 15-minute Bitcoin valuation quote in sats for redacted ATIF-v1.8 traces"
  },
  sell: {
    method: "POST",
    path: "/api/v1/data-broker/sell",
    authScope: "authenticated",
    summary: "Verify BIP-340 TraceSaleAgreementV1, enforce secret tripwire, archive ATIF-v1.8 traces, and settle BOLT11 sats via Spark"
  },
  getPurchase: {
    method: "GET",
    path: "/api/v1/data-broker/purchases/:purchaseId",
    authScope: "authenticated",
    summary: "Inspect settlement receipt and reconcile in-flight Spark payouts for a trace purchase"
  }
} as const satisfies Record<string, DeclaredRouteSpec>

export const DATA_BROKER_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  DATA_BROKER_ROUTE_AUTH_SPECS
)

/**
 * Registered static authorization policy for Stage 6 (`PLG-06`, `#14933`) Dual-Rail Plugin
 * Capability Clearing, Conservation-Checked Receipts, Transitive Royalties & `NIP-MKT` `3188`
 * routes (`src/server/routes/pluginClearingRoutes.ts`).
 */
export const PLUGIN_CLEARING_ROUTE_AUTH_SPECS = {
  quoteCapability: {
    method: "POST",
    path: "/api/v1/plugins/clearing/quote",
    authScope: "authenticated",
    summary: "Compute integer usdMicros capability quote and conservation split preview for an admitted plugin"
  },
  settleX402: {
    method: "POST",
    path: "/api/v1/plugins/clearing/x402/settle",
    authScope: "authenticated",
    summary: "Settle a bounded HTTP 402 capability challenge against account USD credits and emit a JCS receipt"
  },
  refundX402: {
    method: "POST",
    path: "/api/v1/plugins/clearing/x402/refund",
    authScope: "authenticated",
    summary: "Refund a pre-answer failed capability call and restore held account USD credits in full"
  },
  getReceipt: {
    method: "GET",
    path: "/api/v1/plugins/clearing/receipts/:receiptId",
    authScope: "authenticated",
    summary: "Inspect a conservation-verified capability receipt and USD credit summary"
  },
  sweepRoyalties: {
    method: "POST",
    path: "/api/v1/plugins/clearing/royalties/sweep",
    authScope: "authenticated",
    summary: "Run idempotent transitive dependency royalty sweep across served capability receipts"
  },
  mktEnvelope: {
    method: "POST",
    path: "/api/v1/plugins/clearing/mkt/envelope",
    authScope: "authenticated",
    summary: "Validate, append, or unlock an encrypted NIP-MKT kind 3188 commercial capability envelope"
  },
  registerVerifiedPlugin: {
    method: "POST",
    path: "/api/v1/plugins/clearing/register",
    authScope: "authenticated",
    summary: "Register a Psionic-Gym-verified community plugin on the 70/20/10 clearing gateway"
  },
  listVerifiedPlugins: {
    method: "GET",
    path: "/api/v1/tools/cap",
    authScope: "public",
    summary: "List Psionic-Gym-verified community plugins registered on the Tool Gateway"
  },
  invokePluginCapSingle: {
    method: "POST",
    path: "/api/v1/tools/cap/:pluginId",
    authScope: "authenticated",
    summary: "Invoke a verified community plugin with USD hold or NIP-X402 preimage and 70/20/10 DAG settlement"
  },
  invokePluginCapNamespaced: {
    method: "POST",
    path: "/api/v1/tools/cap/:namespace/:name",
    authScope: "authenticated",
    summary: "Invoke a namespaced verified community plugin with USD hold or NIP-X402 preimage and 70/20/10 DAG settlement"
  },
  pluginConsoleCoalesce: {
    method: "GET",
    path: "/api/v1/plugins/console",
    authScope: "public",
    summary: "Render the React-free CoalescePage Plugin Console SSR and X-Coalesce JSON visit envelope"
  }
} as const satisfies Record<string, DeclaredRouteSpec>

export const PLUGIN_CLEARING_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  PLUGIN_CLEARING_ROUTE_AUTH_SPECS
)

export const PLUGIN_CLEARING_ALL_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> =
  PLUGIN_CLEARING_ROUTE_SPECS

/**
 * Registered static authorization policy for slim `/api/projects*` CRUD & telemetry updates
 * (`src/server/routes/projectsRoutes.ts`, `#15001`).
 */
export const PROJECTS_ROUTE_AUTH_SPECS = {
  listProjects: {
    method: "GET",
    path: "/api/projects",
    authScope: "authenticated",
    summary: "List projects accessible to the authenticated account or team"
  },
  upsertProject: {
    method: "POST",
    path: "/api/projects",
    authScope: "authenticated",
    summary: "Create or update a project definition, visibility, milestones, or live telemetry"
  },
  getProject: {
    method: "GET",
    path: "/api/projects/:id",
    authScope: "team_member",
    summary: "Fetch project configuration, milestones, and live telemetry"
  },
  patchProject: {
    method: "PATCH",
    path: "/api/projects/:id",
    authScope: "team_member",
    summary: "Patch project visibility, statusLabel, milestones, or training telemetry"
  },
  deleteProject: {
    method: "DELETE",
    path: "/api/projects/:id",
    authScope: "team_member",
    summary: "Delete a project"
  }
} as const satisfies Record<string, DeclaredRouteSpec>

export const PROJECTS_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  PROJECTS_ROUTE_AUTH_SPECS
)

/**
 * Registered static authorization policy for unauthenticated public follow-along
 * project graph, team/project JSON API, and agent-readable Markdown mirror routes
 * (`src/server/routes/publicProjectRoutes.ts`, `#15001`).
 */
export const PUBLIC_PROJECT_ROUTE_AUTH_SPECS = {
  getProjectsGraph: {
    method: "GET",
    path: "/api/public/projects/graph",
    authScope: "public",
    summary: "Fetch public teams, follow-along projects, and radial topology graph"
  },
  getGraphAlias: {
    method: "GET",
    path: "/api/public/graph",
    authScope: "public",
    summary: "Alias for /api/public/projects/graph"
  },
  getTeam: {
    method: "GET",
    path: "/api/public/teams/:teamSlug",
    authScope: "public",
    summary: "Fetch a public team profile, its public projects, and scoped topology graph"
  },
  getProject: {
    method: "GET",
    path: "/api/public/teams/:teamSlug/projects/:projectSlug",
    authScope: "public",
    summary: "Fetch a public follow-along project detail bundle with live multi-repo GitHub issues, commits, milestones, and telemetry"
  },
  getDirectoryMarkdown: {
    method: "GET",
    path: "/p/index.md",
    authScope: "public",
    summary: "Serve agent-readable Markdown directory of public OpenAgents teams and projects"
  },
  getZealotsAliasMarkdown: {
    method: "GET",
    path: "/p/zealots/index.md",
    authScope: "public",
    summary: "Serve agent-readable Markdown mirror for Psionic Zealot v1 (/p/zealots/index.md)"
  },
  getProjectMarkdown: {
    method: "GET",
    path: "/p/:teamSlug/:projectSlug/index.md",
    authScope: "public",
    summary: "Serve agent-readable Markdown mirror of a public follow-along project"
  },
  getOpenAgentsProjectMarkdown: {
    method: "GET",
    path: "/openagents/:projectSlug/index.md",
    authScope: "public",
    summary: "Serve agent-readable Markdown mirror for a flagship OpenAgents public project"
  }
} as const satisfies Record<string, DeclaredRouteSpec>

export const PUBLIC_PROJECT_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  PUBLIC_PROJECT_ROUTE_AUTH_SPECS
)

/**
 * Registered static authorization policy for OpenAgents Transaction Explorer
 * public JSON API, SSE live feed, owner disclosure endpoints, NIP-98 ingest,
 * and agent-readable Markdown mirrors (`src/server/routes/explorerRoutes.ts`, `#15022`).
 */
export const EXPLORER_ROUTE_AUTH_SPECS = {
  getStats: {
    method: "GET",
    path: "/api/v1/explorer/stats",
    authScope: "public",
    summary: "Fetch verified Explorer KPI counters across Bitcoin, Sovereign commerce, module royalties, and Cloud rollups"
  },
  listTransactions: {
    method: "GET",
    path: "/api/v1/explorer/transactions",
    authScope: "public",
    summary: "List conservation-verified Explorer transactions with family, rail, disclosure, actor, and artifact filters"
  },
  getTransaction: {
    method: "GET",
    path: "/api/v1/explorer/transactions/:txId",
    authScope: "public",
    summary: "Fetch one public Explorer transaction envelope with itemized legs and proofs (404 on L3_aggregate_only)"
  },
  listRollups: {
    method: "GET",
    path: "/api/v1/explorer/rollups",
    authScope: "public",
    summary: "List closed-epoch Explorer aggregate rollups enforcing k >= 5 confidentiality thresholds"
  },
  getActor: {
    method: "GET",
    path: "/api/v1/explorer/actors/:actorId",
    authScope: "public",
    summary: "Resolve an Explorer actor profile, verified treasury balance, counterparties, and recent settlements"
  },
  getArtifact: {
    method: "GET",
    path: "/api/v1/explorer/artifacts/:artifactKey",
    authScope: "public",
    summary: "Fetch cumulative multi-party payout attribution and contributors for an artifact key"
  },
  getArtifactWildcard: {
    method: "GET",
    path: "/api/v1/explorer/artifacts/*",
    authScope: "public",
    summary: "Fetch cumulative multi-party payout attribution for a slash-delimited artifact key"
  },
  getGraph: {
    method: "GET",
    path: "/api/v1/explorer/graph",
    authScope: "public",
    summary: "Fetch bounded Unit-ported openagents.dataflow-graph.v1 and radial SplineGraph topology"
  },
  streamEvents: {
    method: "GET",
    path: "/api/v1/explorer/stream",
    authScope: "public",
    summary: "Stream real-time SSE explorer.tx.settled (L0-L2) and explorer.rollup.closed (closed L3 epochs) events"
  },
  listMyTransactions: {
    method: "GET",
    path: "/api/v1/explorer/me/transactions",
    authScope: "authenticated",
    summary: "List caller-owned Explorer transactions with unredacted sealed metadata decrypted for the owner"
  },
  changeDisclosure: {
    method: "POST",
    path: "/api/v1/explorer/disclosure",
    authScope: "authenticated",
    summary: "Promote or redact caller-owned Explorer transaction disclosure level (refusing < L0 on Sovereign agents)"
  },
  ingestAttestations: {
    method: "POST",
    path: "/api/v1/explorer/ingest",
    authScope: "authenticated",
    summary: "Ingest 1..50 signed ExplorerTxAttestationV1 records via NIP-98 or Bearer auth with idempotent tier promotion"
  },
  getOverviewMarkdown: {
    method: "GET",
    path: "/explorer.md",
    authScope: "public",
    summary: "Serve agent-readable Markdown mirror of the OpenAgents Transaction Explorer"
  },
  getTransactionMarkdown: {
    method: "GET",
    path: "/explorer/tx/:txId.md",
    authScope: "public",
    summary: "Serve agent-readable Markdown mirror for a public Explorer transaction"
  },
  getActorMarkdown: {
    method: "GET",
    path: "/explorer/actor/:actorId.md",
    authScope: "public",
    summary: "Serve agent-readable Markdown mirror for an Explorer actor profile"
  },
  getArtifactMarkdown: {
    method: "GET",
    path: "/explorer/artifact/:artifactKey.md",
    authScope: "public",
    summary: "Serve agent-readable Markdown mirror for an Explorer artifact attribution ledger"
  },
  getArtifactWildcardMarkdown: {
    method: "GET",
    path: "/explorer/artifact/*",
    authScope: "public",
    summary: "Serve agent-readable Markdown mirror for a slash-delimited Explorer artifact key"
  }
} as const satisfies Record<string, DeclaredRouteSpec>

export const EXPLORER_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  EXPLORER_ROUTE_AUTH_SPECS
)

/**
 * Registered static authorization policy for secret-scrubbed fragment-key `AES-256-GCM`
 * read-only session permalinks (`src/server/routes/shareRoutes.ts`, `#15050`).
 */
export const SHARE_ROUTE_AUTH_SPECS = {
  createShare: {
    method: "POST",
    path: "/api/v1/shares",
    authScope: "public",
    summary: "Upload a secret-scrubbed AES-256-GCM encrypted session snapshot and mint an unlisted permalink + revocation token"
  },
  getShare: {
    method: "GET",
    path: "/api/v1/shares/:shareId",
    authScope: "public",
    summary: "Fetch encrypted ciphertext or public snapshot for an active shared session permalink (404 when revoked or expired)"
  },
  revokeShare: {
    method: "DELETE",
    path: "/api/v1/shares/:shareId",
    authScope: "public",
    summary: "Immediately revoke a shared session permalink via owner revocation HMAC token or owner account authentication"
  }
} as const satisfies Record<string, DeclaredRouteSpec>

export const SHARE_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  SHARE_ROUTE_AUTH_SPECS
)

/**
 * Registered static authorization policy for Mode-2 `OA3E v3` Cloud Mirror,
 * Passkey `PRF` key-ring unwrap, and lid-closed `Continue in Cloud` (`#15046`).
 */
export const CLOUD_MIRROR_ROUTE_AUTH_SPECS = {
  getKeyRing: {
    method: "GET",
    path: "/api/v1/cloud-mirror/key-ring",
    authScope: "authenticated",
    summary: "Fetch wrapped OA3E v3 Mode-2 mirror key-ring metadata for Passkey PRF unwrap"
  },
  putKeyRing: {
    method: "PUT",
    path: "/api/v1/cloud-mirror/key-ring",
    authScope: "authenticated",
    summary: "Upsert wrapped OA3E v3 Mode-2 mirror key-ring metadata"
  },
  listSessions: {
    method: "GET",
    path: "/api/v1/cloud-mirror/sessions",
    authScope: "authenticated",
    summary: "List OA3E v3 encrypted mirrored host sessions for the authenticated account"
  },
  upsertSession: {
    method: "POST",
    path: "/api/v1/cloud-mirror/sessions",
    authScope: "authenticated",
    summary: "Upsert an OA3E v3 encrypted SessionHost summary, transcript, and optional handoff checkpoint"
  },
  getSession: {
    method: "GET",
    path: "/api/v1/cloud-mirror/sessions/:originHostId/:originSessionId",
    authScope: "authenticated",
    summary: "Fetch a full OA3E v3 encrypted mirrored session transcript and handoff checkpoint"
  },
  deleteSession: {
    method: "DELETE",
    path: "/api/v1/cloud-mirror/sessions/:originHostId/:originSessionId",
    authScope: "authenticated",
    summary: "Delete a mirrored host session from OpenAgents Cloud"
  },
  continueInCloud: {
    method: "POST",
    path: "/api/v1/cloud-mirror/continue",
    authScope: "authenticated",
    summary: "Hydrate a sleeping computer's mirrored session and optional handoff checkpoint into an oa-sandbox:trixie-coax Cloud conversation"
  }
} as const satisfies Record<string, DeclaredRouteSpec>

export const CLOUD_MIRROR_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  CLOUD_MIRROR_ROUTE_AUTH_SPECS
)

/**
 * Registered static authorization policy for Effuse Sync HTTP RPC & Blob routes
 * (`src/server/routes/effuseSyncRpcRoutes.ts`, `#15135`).
 */
export const EFFUSE_SYNC_RPC_ROUTE_AUTH_SPECS = {
  query: {
    method: "POST",
    path: "/api/sync/query",
    authScope: "authenticated",
    summary: "Execute an authenticated Effuse sync query across D1-D8 SQL repositories"
  },
  mutate: {
    method: "POST",
    path: "/api/sync/mutate",
    authScope: "authenticated",
    summary: "Execute an authenticated, idempotency-keyed Effuse sync mutation across D1-D8 SQL repositories"
  },
  mutationAlias: {
    method: "POST",
    path: "/api/sync/mutation",
    authScope: "authenticated",
    summary: "Compatibility alias for POST /api/sync/mutate"
  },
  generateUploadUrl: {
    method: "POST",
    path: "/api/sync/blobs/upload-url",
    authScope: "authenticated",
    summary: "Mint a short-lived HMAC-signed blob upload URL backed by BlobRegistryService"
  },
  putBlobUpload: {
    method: "PUT",
    path: "/api/sync/blobs/upload/:blobId",
    authScope: "public",
    summary: "Upload binary blob bytes via HMAC-signed upload ticket or authenticated session/bearer credentials"
  },
  postBlobUpload: {
    method: "POST",
    path: "/api/sync/blobs/upload/:blobId",
    authScope: "public",
    summary: "POST upload alias for binary blob bytes via HMAC-signed upload ticket or authenticated credentials"
  },
  getBlob: {
    method: "GET",
    path: "/api/sync/blobs/:blobId",
    authScope: "public",
    summary: "Download stored blob bytes via HMAC-signed download ticket or owner-authenticated credentials"
  }
} as const satisfies Record<string, DeclaredRouteSpec>

export const EFFUSE_SYNC_RPC_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  EFFUSE_SYNC_RPC_ROUTE_AUTH_SPECS
)

/**
 * Registered static authorization policy for recurring Stripe subscription checkout,
 * rollover webhooks, and overflow settings (`src/server/routes/stripeSubscriptionWebhooks.ts`, `#15123`).
 */
export const STRIPE_SUBSCRIPTION_WEBHOOK_ROUTE_AUTH_SPECS = {
  createSubscriptionCheckout: {
    method: "POST",
    path: "/api/billing/subscription/checkout",
    authScope: "authenticated",
    summary:
      "Create a Stripe recurring Checkout session for Plus ($20), Super ($100), or Ultra ($200) monthly plans ($0 seat tax)"
  },
  patchSubscriptionSettings: {
    method: "PATCH",
    path: "/api/billing/subscription",
    authScope: "authenticated",
    summary:
      "Update subscription overflow toggle (keepGoingOnCredits), autoTopUpEnabled, and team memberSpendCapUsd"
  },
  stripeSubscriptionWebhook: {
    method: "POST",
    path: "/api/webhooks/stripe-subscriptions",
    authScope: "public",
    summary:
      "Verify HMAC-SHA256 Stripe-Signature and idempotently process recurring subscription lifecycle & rollover events"
  }
} as const satisfies Record<string, DeclaredRouteSpec>

export const STRIPE_SUBSCRIPTION_WEBHOOK_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> =
  Object.values(STRIPE_SUBSCRIPTION_WEBHOOK_ROUTE_AUTH_SPECS)

/**
 * Registered static authorization policy for Managed Tool Gateway (`/api/v1/tools/*`),
 * Zero-Plaintext OAuth Connectors (`/api/v1/connectors*`) & Enterprise Policy (`GET /api/v1/policy/self`, `#15124`).
 */
export const MANAGED_TOOL_GATEWAY_ROUTE_AUTH_SPECS = {
  searchFast: { method: "POST", path: "/api/v1/tools/search/fast", authScope: "authenticated", summary: "Free fast web search for all signed-in tiers with fair per-account rate limiting" },
  scrape: { method: "POST", path: "/api/v1/tools/scrape", authScope: "authenticated", summary: "Metered SSRF-safe web extraction returning structured markdown" },
  mediaImage: { method: "POST", path: "/api/v1/tools/media/image", authScope: "authenticated", summary: "Metered managed image generation via OpenAgents Cloud" },
  mediaVideo: { method: "POST", path: "/api/v1/tools/media/video", authScope: "authenticated", summary: "Metered managed video generation via OpenAgents Cloud" },
  audioStt: { method: "POST", path: "/api/v1/tools/audio/stt", authScope: "authenticated", summary: "Metered managed speech-to-text transcription" },
  audioTts: { method: "POST", path: "/api/v1/tools/audio/tts", authScope: "authenticated", summary: "Metered managed text-to-speech synthesis" },
  audioLive: { method: "POST", path: "/api/v1/tools/audio/live", authScope: "authenticated", summary: "Metered co-located live voice gateway session bootstrap" },
  browserCreate: { method: "POST", path: "/api/v1/tools/browser/sessions", authScope: "authenticated", summary: "Open an isolated managed headless browser session" },
  browserAction: { method: "POST", path: "/api/v1/tools/browser/sessions/:id/action", authScope: "authenticated", summary: "Execute a DOM/navigation action inside an isolated headless browser session" },
  browserClose: { method: "POST", path: "/api/v1/tools/browser/sessions/:id/close", authScope: "authenticated", summary: "Close an isolated headless browser session and discard ephemeral context" },
  sandboxExec: { method: "POST", path: "/api/v1/tools/sandboxes/exec", authScope: "authenticated", summary: "Execute a stateless sandboxed command with x-idempotency-key and zero host credential mounts" },
  sandboxCreate: { method: "POST", path: "/api/v1/tools/sandboxes/sessions", authScope: "authenticated", summary: "Create a persistent-CWD sandbox session with zero host credential mounts" },
  sandboxSessionExec: { method: "POST", path: "/api/v1/tools/sandboxes/sessions/:id/exec", authScope: "authenticated", summary: "Execute a command inside a sandbox session preserving server-tracked CWD and idempotency" },
  sandboxTerminate: { method: "POST", path: "/api/v1/tools/sandboxes/sessions/:id/terminate", authScope: "authenticated", summary: "Capture workspace snapshot-before-terminate and tear down a sandbox session" },
  connectorsList: { method: "GET", path: "/api/v1/connectors", authScope: "authenticated", summary: "List managed OAuth/API connector metadata with ETag/304 and zero raw secrets" },
  connectorsCreate: { method: "POST", path: "/api/v1/connectors", authScope: "authenticated", summary: "Create a ProviderVaultCrypto-encrypted connector bound to LastHopCredentialProxy" },
  connectorsGet: { method: "GET", path: "/api/v1/connectors/:id", authScope: "authenticated", summary: "Fetch single connector metadata with ETag/304 and zero raw secrets" },
  connectorsPatch: { method: "PATCH", path: "/api/v1/connectors/:id", authScope: "authenticated", summary: "Update or rotate a managed connector credential without exposing raw tokens" },
  connectorsDelete: { method: "DELETE", path: "/api/v1/connectors/:id", authScope: "authenticated", summary: "Revoke and delete a managed connector and evict its LastHopCredentialProxy handle" },
  policySelf: { method: "GET", path: "/api/v1/policy/self", authScope: "authenticated", summary: "Fetch Enterprise Managed Policy with X-Psionic-Instance-Id, ETag/304, no-redirect auth, and failClosedValue poison pills" }
} as const satisfies Record<string, DeclaredRouteSpec>

export const MANAGED_TOOL_GATEWAY_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> =
  Object.values(MANAGED_TOOL_GATEWAY_ROUTE_AUTH_SPECS)

/**
 * Registered static authorization policy for Persistent Scale-to-Zero Cloud Agents (`/api/v1/cloud-agents*`)
 * & RFC 8693 Host-Scoped Audience Token Exchange (`POST /api/v1/auth/token-exchange`, `#15124`).
 */
export const CLOUD_AGENT_ROUTE_AUTH_SPECS = {
  listAgents: { method: "GET", path: "/api/v1/cloud-agents", authScope: "authenticated", summary: "List persistent scale-to-zero Cloud Agents without waking sleeping containers on x-psionic-background: 1" },
  eligibility: { method: "GET", path: "/api/v1/cloud-agents/eligibility", authScope: "authenticated", summary: "Check persistent Cloud Agent plan eligibility (Plus=1 4G/25G, Super=2 4G/100G, Ultra=4 8G/100G)" },
  createAgent: { method: "POST", path: "/api/v1/cloud-agents", authScope: "authenticated", summary: "Provision an idempotent persistent scale-to-zero Cloud Agent volume and PsionicDaemonServer image" },
  getAgent: { method: "GET", path: "/api/v1/cloud-agents/:id", authScope: "authenticated", summary: "Inspect a single persistent Cloud Agent enforcing RFC 8693 host:<agentId> audience scoping" },
  startAgent: { method: "POST", path: "/api/v1/cloud-agents/:id/start", authScope: "authenticated", summary: "Wake a sleeping Cloud Agent (202 waking -> 200 running; x-psionic-background: 1 never wakes)" },
  sleepAgent: { method: "POST", path: "/api/v1/cloud-agents/:id/sleep", authScope: "authenticated", summary: "Scale an active Cloud Agent back to zero ($0 idle compute) while retaining its persistent volume" },
  registerTrigger: { method: "POST", path: "/api/v1/cloud-agents/:id/triggers", authScope: "authenticated", summary: "Register a scheduled cron routine with zero-token gateCommand pre-check on a Cloud Agent" },
  dispatchTrigger: { method: "POST", path: "/api/v1/cloud-agents/:id/triggers/dispatch", authScope: "authenticated", summary: "Dispatch an idempotent scheduled cron tick enforcing zero-token gateCommand before waking LLM" },
  handoffAgent: { method: "POST", path: "/api/v1/cloud-agents/:id/handoff", authScope: "authenticated", summary: "Execute OA3E v3 CloudMirror + git-patch bidirectional handoff while pausing source cron/bot triggers" },
  tokenExchange: { method: "POST", path: "/api/v1/auth/token-exchange", authScope: "authenticated", summary: "RFC 8693 OAuth 2.0 Token Exchange minting short-lived host:<agentId> audience passes (~60s refresh skew)" }
} as const satisfies Record<string, DeclaredRouteSpec>

export const CLOUD_AGENT_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  CLOUD_AGENT_ROUTE_AUTH_SPECS
)

/**
 * Registered static authorization policy for Lane 4 (`/earn bug`) Wasm-scrubbed ATIF bug reports,
 * clean-room `--network=none` reproduction, and `SO-09` `hard-negatives.jsonl` export (`#15126`).
 */
export const EARN_BUG_REPORT_ROUTE_AUTH_SPECS = {
  submitBugReport: { method: "POST", path: "/api/v1/earn/bug-reports", authScope: "authenticated", summary: "Submit a Wasm-scrubbed openagents.bug-report.v1 slice for faultSignature dedupe, --network=none clean-room repro, and 50-500 sat Spark L2 bounty settlement" },
  exportHardNegatives: { method: "GET", path: "/api/v1/earn/bug-reports/hard-negatives.jsonl", authScope: "authenticated", summary: "Export verified SO-09 hard-negatives.jsonl training lines from reproduced bug reports" }
} as const satisfies Record<string, DeclaredRouteSpec>

export const EARN_BUG_REPORT_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  EARN_BUG_REPORT_ROUTE_AUTH_SPECS
)

/**
 * Registered static authorization policy for Connected Desktop Hosts, Coalesce Onboarding Sheet,
 * Remote GPU Quickstart Proxy, Hybrid Offload USD Savings & Opt-In CloudMirror Preferences (`#15127`).
 */
export const DESKTOP_HOST_ROUTE_AUTH_SPECS = {
  listHosts: { method: "GET", path: "/api/desktop/hosts", authScope: "authenticated", summary: "List connected desktop workstation hosts and control audit summary" },
  chatEnvironmentsV1: { method: "GET", path: "/api/chat/environments/v1", authScope: "authenticated", summary: "Project connected desktop hosts into mobile/chat environment descriptors" },
  mintDesktopToken: { method: "POST", path: "/api/desktop/token", authScope: "authenticated", summary: "Mint a 14-day workstation bridge token and bootstrap CLI command" },
  pairInit: { method: "POST", path: "/api/desktop/pair/init", authScope: "public", summary: "Initialize a short-lived 6-digit / QR desktop machine pairing session" },
  pairApprove: { method: "POST", path: "/api/desktop/pair/approve", authScope: "authenticated", summary: "Approve a 6-digit desktop pairing code from an authenticated phone or browser" },
  pairClaim: { method: "POST", path: "/api/desktop/pair/claim", authScope: "public", summary: "Poll or claim an approved desktop pairing session with its single-use poll token" },
  registerHost: { method: "POST", path: "/api/desktop/hosts/register", authScope: "authenticated", summary: "Register or refresh a connected desktop workstation host" },
  issueGrant: { method: "POST", path: "/api/desktop/hosts/:id/grants", authScope: "authenticated", summary: "Issue a capability grant for a connected desktop host" },
  revokeHost: { method: "POST", path: "/api/desktop/hosts/:id/revoke", authScope: "authenticated", summary: "Revoke a connected desktop host and invalidate active grants" },
  heartbeatHost: { method: "POST", path: "/api/desktop/hosts/:id/heartbeat", authScope: "authenticated", summary: "Record a desktop host heartbeat, telemetry snapshot, and pending control command" },
  pollExec: { method: "GET", path: "/api/desktop/hosts/:id/poll", authScope: "authenticated", summary: "Long-poll pending remote command execution requests for a desktop host" },
  submitExecResult: { method: "POST", path: "/api/desktop/hosts/:id/results/:requestId", authScope: "authenticated", summary: "Submit stdout/stderr/exitCode completion result for a desktop exec request" },
  execStart: { method: "POST", path: "/api/desktop/hosts/:id/exec/start", authScope: "authenticated", summary: "Start a detached resumable execution operation on a desktop host" },
  execPoll: { method: "POST", path: "/api/desktop/hosts/:id/exec/poll", authScope: "authenticated", summary: "Poll incremental output chunks for a detached desktop execution operation" },
  execKill: { method: "POST", path: "/api/desktop/hosts/:id/exec/kill", authScope: "authenticated", summary: "Terminate a detached execution operation on a desktop host" },
  submitExecOpResult: { method: "POST", path: "/api/desktop/hosts/:id/exec-results/:requestId", authScope: "authenticated", summary: "Submit detached exec operation status/chunk result from desktop host daemon" },
  dispatchControl: { method: "POST", path: "/api/desktop/hosts/:id/control", authScope: "authenticated", summary: "Dispatch an audited remote control action to a desktop host" },
  submitControlResult: { method: "POST", path: "/api/desktop/hosts/:id/control-results/:commandId", authScope: "authenticated", summary: "Submit audited remote control action completion result from desktop host" },
  listControlAudit: { method: "GET", path: "/api/desktop/hosts/:id/control-audit", authScope: "authenticated", summary: "List audited remote control actions executed on a desktop host" },
  internalListHosts: { method: "GET", path: "/api/internal/desktop/hosts", authScope: "internal_secret", summary: "List connected desktop hosts for sandbox bridge or authenticated account" },
  internalExec: { method: "POST", path: "/api/internal/desktop/exec", authScope: "internal_secret", summary: "Execute a command on a connected desktop host with side-effect outbox protection" },
  hostedOnboardingCoalesce: { method: "GET", path: "/api/desktop/onboarding", authScope: "public", summary: "Render the React-free CoalescePage HostedOnboardingSheet SSR and X-Coalesce JSON visit envelope" },
  hostSetupStatus: { method: "GET", path: "/api/desktop/hosts/:id/setup/status", authScope: "authenticated", summary: "Proxy GET /api/setup/status to an authenticated paired desktop host daemon" },
  hostLocalModelsCatalog: { method: "GET", path: "/api/desktop/hosts/:id/local-models/catalog", authScope: "authenticated", summary: "Proxy GET /api/local-models/catalog to an authenticated paired desktop host daemon" },
  hostLocalModelsStatus: { method: "GET", path: "/api/desktop/hosts/:id/local-models/status", authScope: "authenticated", summary: "Proxy GET /api/local-models/status to an authenticated paired desktop host daemon" },
  hostLocalModelsJobs: { method: "GET", path: "/api/desktop/hosts/:id/local-models/jobs", authScope: "authenticated", summary: "Proxy GET /api/local-models/jobs to an authenticated paired desktop host daemon" },
  hostLocalModelsQuickstart: { method: "POST", path: "/api/desktop/hosts/:id/local-models/quickstart", authScope: "authenticated", summary: "Start 1-click Zeratul/PQ4A Quickstart remotely on an authenticated paired desktop host" },
  hostLocalModelsPause: { method: "POST", path: "/api/desktop/hosts/:id/local-models/jobs/:jobId/pause", authScope: "authenticated", summary: "Pause an active Quickstart or pack download job on a paired desktop host" },
  hostLocalModelsResume: { method: "POST", path: "/api/desktop/hosts/:id/local-models/jobs/:jobId/resume", authScope: "authenticated", summary: "Resume a paused Quickstart or pack download job on a paired desktop host" },
  hostLocalModelsEject: { method: "POST", path: "/api/desktop/hosts/:id/local-models/eject", authScope: "authenticated", summary: "Eject active S2 local model weights from VRAM on a paired desktop host" },
  getOffloadSavings: { method: "GET", path: "/api/desktop/offload-savings", authScope: "authenticated", summary: "Read live HybridOffloadRouter local-GPU USD credit savings summary" },
  recordOffloadSavings: { method: "POST", path: "/api/desktop/offload-savings/record", authScope: "authenticated", summary: "Record a paired-host GPU turn offload and return updated Saved $X.XX USD summary" },
  getMirroredPreferences: { method: "GET", path: "/api/desktop/preferences/mirror", authScope: "authenticated", summary: "Fetch opt-in CloudMirrorStore synced pinned model defaults and firstRunSkipped flag" },
  putMirroredPreferences: { method: "PUT", path: "/api/desktop/preferences/mirror", authScope: "authenticated", summary: "Persist opt-in CloudMirrorStore pinned defaults while rejecting raw BYOK credentials" }
} as const satisfies Record<string, DeclaredRouteSpec>

export const DESKTOP_HOST_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  DESKTOP_HOST_ROUTE_AUTH_SPECS
)

/**
 * Registered modular route policy groups enforced across `src/server/routes/*.ts`.
 */
export const REGISTERED_ROUTE_MODULES: ReadonlyArray<string> = [
  "agentDeviceAuthRoutes",
  "agentSelfRegistrationRoutes",
  "authWorkosRoutes",
  "browserSessionRoutes",
  "cloudAgentRoutes",
  "cloudMirrorRoutes",
  "composerRoutes",
  "conversationSyncRoutes",
  "dataBrokerRoutes",
  "declaudeRoutes",
  "desktopHostRoutes",
  "diagnosticsRoutes",
  "earnBugReportRoutes",
  "effuseSyncRpcDispatch",
  "effuseSyncRpcDispatchPart2",
  "effuseSyncRpcRoutes",
  "effuseTpsRoutes",
  "embeddingsRoutes",
  "encryptionRoutes",
  "explorerRoutes",
  "gatewayV1Routes",
  "githubAuthRoutes",
  "handoffRoutes",
  "imageGenerationRoutes",
  "inferenceRoutes",
  "managedToolGatewayRoutes",
  "memoryChatInternalRoutes",
  "meshRoutes",
  "nostrIdentityRoutes",
  "openagentsHandoffRoutes",
  "pluginClearingRoutes",
  "previewRoutes",
  "projectsRoutes",
  "providerAccountRoutes",
  "providerExecutionRoutes",
  "publicProjectRoutes",
  "remoteRuntimeRoutes",
  "runtimeRoutes",
  "secretRoutes",
  "sessionControlRoutes",
  "shareRoutes",
  "statusRoutes",
  "stripeCreditsRoutes",
  "stripeSubscriptionWebhooks",
  "syncPromoteRoutes",
  "teamsRoutes",
  "threadHygieneRoutes",
  "traceRoutes",
  "updateRoutes",
  "voiceClusterRoutes",
  "webReaderRoutes",
  "workbenchRoutes",
  "workspaceProxyRoutes"
]
