import type { Effect } from "effect"
import { HttpRouter, type HttpServerRequest, type HttpServerResponse } from "effect/http"

/** Static route authorization policy contract enforced by `scripts/check-architecture.mjs`. */
export type RouteAuthScope = "public" | "authenticated" | "team_member" | "internal_secret" | "oauth_scoped"

export const ROUTE_AUTH_SCOPES: ReadonlyArray<RouteAuthScope> = [
  "public", "authenticated", "team_member", "internal_secret", "oauth_scoped"
]

export type RouteHttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS"

export interface DeclaredRouteSpec {
  readonly method: RouteHttpMethod
  readonly path: HttpRouter.PathInput
  readonly authScope: RouteAuthScope
  readonly summary: string
}

export const isValidRouteAuthScope = (value: string): value is RouteAuthScope =>
  ROUTE_AUTH_SCOPES.includes(value as RouteAuthScope)

export type DeclaredRouteHandler<E, R> =
  | HttpServerResponse.HttpServerResponse
  | Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>
  | ((
      request: HttpServerRequest.HttpServerRequest
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>)

export const declareRoute = <E = never, R = never>(
  spec: DeclaredRouteSpec,
  handler: DeclaredRouteHandler<E, R>
) => HttpRouter.route(spec.method, spec.path, handler)

export const addDeclaredRoute = <E = never, R = never>(
  router: HttpRouter.HttpRouter,
  spec: DeclaredRouteSpec,
  handler: DeclaredRouteHandler<E, R>
) => router.add(spec.method, spec.path, handler)

/**
 * Registered static authorization policy for mobile push & Live Activity routes
 * (`src/server/routes/mobilePushRoutes.ts`).
 */
export const MOBILE_PUSH_ROUTE_AUTH_SPECS = {
  listDevices: {
    method: "GET",
    path: "/api/mobile/push/devices",
    authScope: "authenticated",
    summary: "List registered mobile push devices and effective notification preferences"
  },
  registerDevice: {
    method: "POST",
    path: "/api/mobile/push/devices",
    authScope: "authenticated",
    summary: "Register or update APNs/FCM push and iOS Live Activity tokens for a device"
  },
  rotateTokens: {
    method: "PATCH",
    path: "/api/mobile/push/devices/:deviceId/tokens",
    authScope: "authenticated",
    summary: "Rotate push or Live Activity push-to-start/update tokens for a device"
  },
  unregisterDevice: {
    method: "DELETE",
    path: "/api/mobile/push/devices/:deviceId",
    authScope: "authenticated",
    summary: "Unregister a mobile push device and revoke its tokens"
  },
  getPreferences: {
    method: "GET",
    path: "/api/mobile/push/preferences",
    authScope: "authenticated",
    summary: "Read effective mobile notification preferences and quiet hours"
  },
  updatePreferences: {
    method: "PUT",
    path: "/api/mobile/push/preferences",
    authScope: "authenticated",
    summary: "Update account-wide or per-device mobile notification preferences"
  }
} as const satisfies Record<string, DeclaredRouteSpec>

export const MOBILE_PUSH_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  MOBILE_PUSH_ROUTE_AUTH_SPECS
)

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
 * Registered static authorization policy for Test-Time Capabilities & NIP-CAP
 * Separated Authority Grant routes (`src/server/routes/capabilityRoutes.ts`).
 */
export const CAPABILITY_ROUTE_AUTH_SPECS = {
  listCapabilities: {
    method: "GET",
    path: "/api/capabilities",
    authScope: "authenticated",
    summary: "List drafted, evaluated, admitted, and revoked test-time capabilities and active NIP-CAP grants"
  },
  draftCapability: {
    method: "POST",
    path: "/api/capabilities/draft",
    authScope: "authenticated",
    summary: "Draft a new test-time capability definition and eval cases (non-executable until evaluated and admitted)"
  },
  evalCapability: {
    method: "POST",
    path: "/api/capabilities/:id/eval",
    authScope: "authenticated",
    summary: "Run capability eval suite under a fresh bounded NIP-CAP evaluation grant (zero operational writes)"
  },
  admitCapability: {
    method: "POST",
    path: "/api/capabilities/:id/admit",
    authScope: "authenticated",
    summary: "Request, approve, or reject explicit operational admission for an evaluated capability"
  },
  executeCapability: {
    method: "POST",
    path: "/api/capabilities/:id/execute",
    authScope: "authenticated",
    summary: "Execute an admitted capability under its active operational NIP-CAP grant with per-effect enforcement"
  },
  revokeCapability: {
    method: "DELETE",
    path: "/api/capabilities/:id",
    authScope: "authenticated",
    summary: "Revoke operational NIP-CAP grants for a capability"
  },
  exportCapabilityManifest: {
    method: "GET",
    path: "/api/capabilities/:id/manifest",
    authScope: "authenticated",
    summary: "Export a SHA-256-digested, secret-scrubbed signed NIP-EXT capability manifest"
  },
  listVerifiedPlugins: {
    method: "GET",
    path: "/api/capabilities/plugins",
    authScope: "authenticated",
    summary: "List Ch 274 verified synthesized test-time plugins registered for Episode 289 routing"
  },
  detectMissingCapability: {
    method: "POST",
    path: "/api/capabilities/plugins/detect",
    authScope: "authenticated",
    summary: "Detect whether a user prompt matches a built-in Episode 289 route, a registered plugin, or triggers test-time synthesis"
  },
  draftSynthesizedPlugin: {
    method: "POST",
    path: "/api/capabilities/plugins/draft",
    authScope: "authenticated",
    summary: "Draft a typed SynthesizedPluginManifestV1 (openagents.skill.v1) and executable positive/negative/boundary eval cases"
  },
  quarantineSynthesizedPlugin: {
    method: "POST",
    path: "/api/capabilities/plugins/quarantine",
    authScope: "authenticated",
    summary: "Run drafted plugin eval cases live and compute a fail-closed Ch 274 / DSE-6 quarantine receipt"
  },
  registerVerifiedPlugin: {
    method: "POST",
    path: "/api/capabilities/plugins/register",
    authScope: "authenticated",
    summary: "Register a Ch 274 verified plugin manifest into the live capability registry for automatic OpenAgentsCloudRouter dispatch"
  }
} as const satisfies Record<string, DeclaredRouteSpec>

export const CAPABILITY_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  CAPABILITY_ROUTE_AUTH_SPECS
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
 * Registered static authorization policy for public read-only follow-along
 * project graph, team/project JSON API, and agent-readable Markdown mirror routes
 * (`src/server/routes/publicProjectRoutes.ts`).
 */
export const PUBLIC_PROJECT_ROUTE_AUTH_SPECS = {
  getGraph: {
    method: "GET",
    path: "/api/public/graph",
    authScope: "public",
    summary: "Fetch the allowlist-projected public teams, projects, and 3D topology graph"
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
    summary: "Fetch a public follow-along project detail bundle with live GitHub issues, commits, milestones, and plan"
  },
  getDirectoryMarkdown: {
    method: "GET",
    path: "/p/index.md",
    authScope: "public",
    summary: "Serve agent-readable Markdown directory of public OpenAgents teams and projects"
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
  "GET /api/audio/transcripts": "authenticated",
  "POST /api/audio/transcripts": "authenticated",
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
  "GET /api/teams/:id/docs": "team_member",
  "POST /api/teams/:id/docs": "team_member",
  "GET /api/teams/:id/docs/:docId": "team_member",
  "PATCH /api/teams/:id/docs/:docId": "team_member",
  "PUT /api/teams/:id/docs/:docId/content": "team_member",
  "POST /api/teams/:id/docs/:docId/images": "team_member",
  "GET /api/teams/:id/docs/:docId/steps": "team_member",
  "POST /api/teams/:id/docs/:docId/steps": "team_member",
  "POST /api/teams/:id/docs/:docId/edit": "team_member",
  "GET /api/projects": "authenticated",
  "POST /api/projects": "authenticated",
  "GET /api/projects/:id": "team_member",
  "PATCH /api/projects/:id": "team_member",
  "DELETE /api/projects/:id": "team_member",
  "GET /api/projects/:id/workspace": "team_member",
  "POST /api/projects/:id/coordinator/message": "team_member",
  "POST /api/projects/:id/coordinator/launch-plan": "team_member",
  "POST /api/projects/:id/threads/:threadId/answer": "team_member",
  "POST /api/projects/:id/threads": "team_member",
  "PATCH /api/projects/:id/threads/:threadId": "team_member",
  "POST /api/projects/:id/prs": "team_member",
  "POST /api/projects/:id/prs/sync": "team_member",
  "POST /api/projects/:id/prs/:prId/merge": "team_member",
  "PATCH /api/projects/:id/prs/:prId": "team_member",
  "POST /api/projects/:id/library": "team_member",
  "POST /api/projects/:id/library/:itemId/comments": "team_member",
  "POST /api/projects/:id/library/upload": "team_member",
  "GET /api/projects/:id/library/:itemId/blob": "team_member",
  "DELETE /api/projects/:id/library/:itemId": "team_member",
  "POST /api/projects/:id/routines": "team_member",
  "PATCH /api/projects/:id/routines/:routineId": "team_member",
  "POST /api/projects/:id/routines/:routineId/run": "team_member",
  "DELETE /api/projects/:id/routines/:routineId": "team_member",
  "PUT /api/projects/:id/connectors/:slug": "team_member",
  "PUT /api/projects/:id/memory": "team_member",
  "POST /api/internal/projects/routines/tick": "internal_secret",
  "POST /api/projects/:id/prs/:prId/verify": "team_member",
  "POST /api/projects/:id/merge-queue/process": "team_member",
  "POST /api/projects/:id/health/verify": "team_member",
  "POST /api/internal/projects/merge-queue/tick": "internal_secret",
  "POST /api/webhooks/github": "public",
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
 * Registered static authorization policy for public Sarah Quantum Risk
 * Assessment & Lead-Generation Funnel routes (`src/server/routes/sarahRoutes.ts`).
 */
export const SARAH_PUBLIC_ROUTE_AUTH_SPECS = {
  initSession: {
    method: "POST",
    path: "/api/public/sarah/session",
    authScope: "public",
    summary: "Initialize or resume an isolated public Sarah Quantum Risk Assessment session"
  },
  mintVoiceToken: {
    method: "POST",
    path: "/api/public/sarah/voice-token",
    authScope: "public",
    summary: "Mint a single-use, origin- and rate-gated Vercel AI Gateway Realtime client secret for /sarah"
  },
  probeTls: {
    method: "POST",
    path: "/api/public/sarah/tls-probe",
    authScope: "public",
    summary: "Probe a public port-443 domain for hybrid Post-Quantum TLS 1.3 (SSRF-hardened)"
  },
  executeTool: {
    method: "POST",
    path: "/api/public/sarah/tool-call",
    authScope: "public",
    summary: "Execute deterministic deal rules, exposure profile updates, lead capture, or checkout"
  },
  textTurn: {
    method: "POST",
    path: "/api/public/sarah/turn",
    authScope: "public",
    summary: "Run a text-mode advisor turn on /sarah with automatic stack extraction & scorecard update"
  },
  recordVoiceTurn: {
    method: "POST",
    path: "/api/public/sarah/voice-turn",
    authScope: "public",
    summary: "Persist completed realtime voice turn text transcripts and playable RIFF WAV audio blobs"
  },
  listRecordings: {
    method: "GET",
    path: "/api/public/sarah/recordings/:sessionToken",
    authScope: "public",
    summary: "List persisted text transcript turns and RIFF WAV audio recording metadata for a signed Sarah session"
  },
  downloadAudio: {
    method: "GET",
    path: "/api/public/sarah/audio/:sessionToken/:audioId",
    authScope: "public",
    summary: "Stream a persisted RIFF WAV voice turn audio recording for a signed Sarah session"
  },
  downloadBrief: {
    method: "GET",
    path: "/api/public/sarah/brief/:sessionToken",
    authScope: "public",
    summary: "Download the signed session's tailored Quantum Exposure & Hardening Brief (.md)"
  },
  listGitHubRepos: {
    method: "GET",
    path: "/api/public/sarah/github/repos",
    authScope: "authenticated",
    summary: "List connected GitHub repositories for a logged-in OpenAgents account on /sarah"
  },
  analyzeRepo: {
    method: "POST",
    path: "/api/public/sarah/repo-analyze",
    authScope: "authenticated",
    summary: "Run Sarah's PQC repository scanner for a logged-in account and sync findings into OpenAgents Web UI (/chat/:id)"
  },
  repoWorkspaceChat: {
    method: "POST",
    path: "/api/public/sarah/repo-chat",
    authScope: "authenticated",
    summary: "Send an authenticated repo-grounded chat message synced directly with the user's OpenAgents Web UI conversation"
  }
} as const satisfies Record<string, DeclaredRouteSpec>

export const SARAH_PUBLIC_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  SARAH_PUBLIC_ROUTE_AUTH_SPECS
)

/**
 * Registered static authorization policy for Owner-Only Cloud Psionic Sarah
 * routes at `/sarah-private` (`src/server/routes/sarahPrivateRoutes.ts`).
 */
export const SARAH_PRIVATE_ROUTE_AUTH_SPECS = {
  health: {
    method: "GET",
    path: "/api/sarah-private/health",
    authScope: "authenticated",
    summary: "Check live GCP Cloud Psionic Sarah GPU health (owner-only)"
  },
  turn: {
    method: "POST",
    path: "/api/sarah-private/turn",
    authScope: "authenticated",
    summary: "Run an audio or text voice turn against the private Cloud Psionic Sarah GPU (owner-only)"
  },
  reset: {
    method: "POST",
    path: "/api/sarah-private/reset",
    authScope: "authenticated",
    summary: "Reset conversation history on the private Cloud Psionic Sarah GPU (owner-only)"
  }
} as const satisfies Record<string, DeclaredRouteSpec>

/**
 * Registered static authorization policy for Episode 289 Composable General Agent
 * Sarah routes at `/sarah` (`src/server/routes/sarahEp289Routes.ts`).
 */
export const SARAH_EP289_PUBLIC_ROUTE_AUTH_SPECS = {
  initSession: {
    method: "POST",
    path: "/api/public/sarah-agent/session",
    authScope: "public",
    summary: "Initialize or resume an isolated Episode 289 Composable General Agent Sarah session"
  },
  mintVoiceToken: {
    method: "POST",
    path: "/api/public/sarah-agent/voice-token",
    authScope: "public",
    summary: "Mint a single-use, origin- and rate-gated Gemini Live Realtime voice token for /sarah"
  },
  textTurn: {
    method: "POST",
    path: "/api/public/sarah-agent/turn",
    authScope: "public",
    summary: "Run an Episode 289 Composable General Agent turn through One Router + Sarah"
  },
  executeTool: {
    method: "POST",
    path: "/api/public/sarah-agent/tool-call",
    authScope: "public",
    summary: "Execute Sarah Episode 289 tools (One Router, Test-Time Plugins, RSI loops, mode switch, KB)"
  },
  recordVoiceTurn: {
    method: "POST",
    path: "/api/public/sarah-agent/voice-turn",
    authScope: "public",
    summary: "Persist completed realtime voice turn text transcripts and playable RIFF WAV audio blobs"
  },
  listRecordings: {
    method: "GET",
    path: "/api/public/sarah-agent/recordings/:sessionToken",
    authScope: "public",
    summary: "List persisted text transcript turns and RIFF WAV audio recording metadata for a Sarah session"
  },
  downloadAudio: {
    method: "GET",
    path: "/api/public/sarah-agent/audio/:sessionToken/:audioId",
    authScope: "public",
    summary: "Stream a persisted RIFF WAV voice turn audio recording for a signed Sarah session"
  },
  downloadBrief: {
    method: "GET",
    path: "/api/public/sarah-agent/brief/:sessionToken",
    authScope: "public",
    summary: "Download the signed session's Episode 289 Route, Plugin & RSI Brief (.md)"
  },
  listGitHubRepos: {
    method: "GET",
    path: "/api/public/sarah-agent/github/repos",
    authScope: "authenticated",
    summary: "List connected GitHub repositories for a logged-in OpenAgents account on /sarah"
  },
  analyzeRepo: {
    method: "POST",
    path: "/api/public/sarah-agent/repo-analyze",
    authScope: "authenticated",
    summary: "Attach and inspect a GitHub repository from /sarah and sync into OpenAgents Web UI (/chat/:id)"
  },
  repoWorkspaceChat: {
    method: "POST",
    path: "/api/public/sarah-agent/repo-chat",
    authScope: "authenticated",
    summary: "Send an authenticated repo-grounded chat message synced directly with /chat/:id"
  },
  getMemory: {
    method: "GET",
    path: "/api/public/sarah-agent/memory",
    authScope: "public",
    summary: "Load Sarah pinned SOUL/USER/LORE/PROJECT memories and Morning Pickup from MemoryLedgerStore"
  },
  runDream: {
    method: "POST",
    path: "/api/public/sarah-agent/dream",
    authScope: "public",
    summary: "Run off-hot-path Auto Dream consolidation and Morning Pickup synthesis into MemoryLedgerStore"
  },
  recordFeedback: {
    method: "POST",
    path: "/api/public/sarah-agent/feedback",
    authScope: "public",
    summary: "Record Sarah voice barge-in/frustration/check-in signals into ImplicitFeedbackHarvesterService and query backoff/briefings"
  }
} as const satisfies Record<string, DeclaredRouteSpec>

export const SARAH_EP289_PUBLIC_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  SARAH_EP289_PUBLIC_ROUTE_AUTH_SPECS
)

/**
 * Registered static authorization policy for Uniform Action Bus & Catalog Export routes
 * (`src/server/routes/actionInvokeRoutes.ts`, #14467).
 */
export const ACTION_INVOKE_ROUTE_AUTH_SPECS = {
  invokePost: {
    method: "POST",
    path: "/api/v1/invoke",
    authScope: "authenticated",
    summary:
      "Invoke any versioned openagents.<domain>.<verb> workspace action with CAS, idempotency_key, and structured outcome envelopes"
  },
  invokeGet: {
    method: "GET",
    path: "/api/v1/invoke/:scope/:scopeId/v:version/:action",
    authScope: "authenticated",
    summary:
      "Invoke a side-effect-free openagents.<domain>.<verb> action via cacheable GET (<= 8 KiB) with private ETag / 304 Not Modified"
  },
  exportCatalog: {
    method: "GET",
    path: "/api/v1/catalog/export",
    authScope: "authenticated",
    summary:
      "Export versioned JSON Schema action contracts, SHA-256 digests, effect levels, and idempotency metadata (?catalog=scoped|all)"
  }
} as const satisfies Record<string, DeclaredRouteSpec>

export const ACTION_INVOKE_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  ACTION_INVOKE_ROUTE_AUTH_SPECS
)

/**
 * Registered static authorization policy for Autonomous Substrate Outbound Credential Proxy
 * routes (`src/server/routes/autonomousSubstrateRoutes.ts`, #14469).
 */
export const AUTONOMOUS_SUBSTRATE_ROUTE_AUTH_SPECS = {
  egressProxy: {
    method: "POST",
    path: "/api/v1/egress-proxy",
    authScope: "authenticated",
    summary:
      "Execute an outbound HTTPS request injecting AES-256-GCM sealed headers outside the caller sandbox under outbound_network_policies"
  },
  internalSandboxEgressProxy: {
    method: "POST",
    path: "/api/internal/sandbox/egress-proxy",
    authScope: "internal_secret",
    summary:
      "Internal sandbox bridge endpoint resolving session-bound outbound_network_policies header injection with zero secret exposure to guest processes"
  },
  serveWorkspaceWebsiteRoot: {
    method: "GET",
    path: "/sites/:siteSlug",
    authScope: "public",
    summary:
      "Serve root route of a multi-route workspace website enforcing #authority authenticated/access_code/public split access and public leak gating"
  },
  serveWorkspaceWebsiteSubpath: {
    method: "GET",
    path: "/sites/:siteSlug/*",
    authScope: "public",
    summary:
      "Serve longest-prefix subpath route of a multi-route workspace website enforcing #authority authenticated/access_code/public split access and public leak gating"
  },
  projectSubstrateOverview: {
    method: "GET",
    path: "/api/projects/:projectId/substrate-overview",
    authScope: "authenticated",
    summary:
      "Aggregate project-scoped programmable substrate state (schedules, functions, workflows, SQL DBs, machines, websites, tags, USD spend, and 24-bin telemetry)"
  }
} as const satisfies Record<string, DeclaredRouteSpec>

export const AUTONOMOUS_SUBSTRATE_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  AUTONOMOUS_SUBSTRATE_ROUTE_AUTH_SPECS
)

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
 * Registered static authorization policy for Torrent Seeding XP (`NIP-XP` `swarm-seed`)
 * and OpenAgents Pro USD credit reward routes (`src/server/routes/swarmXpRoutes.ts`, #14534, #14536).
 */
export const SWARM_XP_ROUTE_AUTH_SPECS = {
  status: {
    method: "GET",
    path: "/api/xp/swarm/status",
    authScope: "authenticated",
    summary:
      "Return authenticated user's verified NIP-XP swarm-seed XP, trainer-curve-v1 level, quest progress, and Pro USD credit grants"
  },
  link: {
    method: "POST",
    path: "/api/xp/swarm/link",
    authScope: "authenticated",
    summary:
      "Verify a BIP-340 Schnorr kind 13195 key-link event and bind a Seeder Nostr pubkey to the authenticated OpenAgents account"
  },
  challenge: {
    method: "POST",
    path: "/api/xp/swarm/challenge",
    authScope: "authenticated",
    summary:
      "Issue a CSPRNG K=8 random 16 KiB BEP 52 Merkle block Proof-of-Seeding challenge for a pinned swarm model"
  },
  submitChallenge: {
    method: "POST",
    path: "/api/xp/swarm/challenge/submit",
    authScope: "authenticated",
    summary:
      "Verify signed BEP 52 Merkle block proofs within burst deadline, emit signed kind 1985 openagents.swarm verdict, and mint kind 3193 XP award when qualified"
  },
  claim: {
    method: "POST",
    path: "/api/xp/swarm/claim",
    authScope: "authenticated",
    summary:
      "Settle unclaimed verified swarm-seed XP milestones and weekly stipends into expiring Pro USD credit grants via CreditLedgerService"
  },
  revoke: {
    method: "POST",
    path: "/api/xp/swarm/revoke",
    authScope: "authenticated",
    summary:
      "Admin-gated referee route: publish an irreversible kind 3194 NIP-XP revocation for a swarm-seed award and claw back unspent Pro USD credits"
  },
  pylonAward: {
    method: "POST",
    path: "/api/xp/pylon/award",
    authScope: "authenticated",
    summary:
      "Verify buyer-signed kind 3201 receipts and independent kind 30211 IR7 audit verdicts to mint idempotent Pylon XP (pylon-serve, pylon-split-stage, pylon-check) and optional buyer-funded USD settlements"
  },
  pylonRevoke: {
    method: "POST",
    path: "/api/xp/pylon/revoke",
    authScope: "authenticated",
    summary:
      "Verify a signed PA_VERDICT_STRIKE kind 30211 audit verdict and publish an atomic kind 3194 NIP-XP revocation deducting revoked XP and halting promo claims"
  },
  canaryEpochs: {
    method: "POST",
    path: "/api/xp/canary/epochs",
    authScope: "authenticated",
    summary: "Register a committed HMAC-SHA256 blind canary prompt digest epoch for Pylon spot-check verification"
  }
} as const satisfies Record<string, DeclaredRouteSpec>

export const SWARM_XP_ROUTE_SPECS_REGISTRY: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  SWARM_XP_ROUTE_AUTH_SPECS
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
 * Registered static authorization policy for Sovereign Company-Alignment LoRA
 * (`zerosft-colleague-grpo-nullspace-v1`) routes (`src/server/routes/companyAlignmentLoraRoutes.ts`, #14567).
 */
export const COMPANY_ALIGNMENT_LORA_ROUTE_AUTH_SPECS = {
  listRuns: {
    method: "GET",
    path: "/api/teams/:teamId/alignment/runs",
    authScope: "team_member",
    summary: "List Sovereign Company-Alignment LoRA runs and active Operator adapter pins for a team"
  },
  createRun: {
    method: "POST",
    path: "/api/teams/:teamId/alignment/runs",
    authScope: "team_member",
    summary: "Create a Sovereign Company-Alignment run and generate randomized double-blind voting pairs"
  },
  getRun: {
    method: "GET",
    path: "/api/teams/:teamId/alignment/runs/:runId",
    authScope: "team_member",
    summary: "Read alignment run status, Bradley-Terry baseline Elo, judge calibration, and Gate 1-7 UI summary"
  },
  getBallots: {
    method: "GET",
    path: "/api/teams/:teamId/alignment/runs/:runId/ballots",
    authScope: "team_member",
    summary: "Fetch anonymized double-blind A/B comparison ballots for the current voter"
  },
  submitVote: {
    method: "POST",
    path: "/api/teams/:teamId/alignment/runs/:runId/votes",
    authScope: "team_member",
    summary: "Submit a double-blind pairwise team vote (prefer_a, prefer_b, tie, or skip)"
  },
  calibrateJudge: {
    method: "POST",
    path: "/api/teams/:teamId/alignment/runs/:runId/calibrate-judge",
    authScope: "team_member",
    summary: "Calibrate bidirectional ColleagueJudge against held-out blind human votes (enforces >= 70%)"
  },
  startTraining: {
    method: "POST",
    path: "/api/teams/:teamId/alignment/runs/:runId/train",
    authScope: "team_member",
    summary: "Stage zerosft-colleague-grpo-nullspace-v1 Psionic job manifest and launch supervised training"
  },
  evaluateAdapter: {
    method: "POST",
    path: "/api/teams/:teamId/alignment/runs/:runId/evaluate",
    authScope: "team_member",
    summary: "Evaluate candidate LoRA manifest fail-closed against Gates 1-7 and CMEK-wrap metadata"
  },
  activateAdapter: {
    method: "POST",
    path: "/api/teams/:teamId/alignment/runs/:runId/activate",
    authScope: "team_member",
    summary: "Activate a Gate 1-7 admitted, CMEK-wrapped LoRA pin on the target Operator"
  },
  rollbackOperator: {
    method: "POST",
    path: "/api/teams/:teamId/alignment/operators/:operatorId/rollback",
    authScope: "team_member",
    summary: "Roll back an Operator's active LoRA pin to its previous pin or untouched base checkpoint"
  }
} as const satisfies Record<string, DeclaredRouteSpec>

export const COMPANY_ALIGNMENT_LORA_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  COMPANY_ALIGNMENT_LORA_ROUTE_AUTH_SPECS
)

/**
 * Registered static authorization policy for Model Mesh MVP routes
 * (`src/server/routes/meshRoutes.ts`, #14625).
 */
export const MESH_ROUTE_AUTH_SPECS = {
  overview: {
    method: "GET",
    path: "/api/mesh/overview",
    authScope: "public",
    summary:
      "Public Model Mesh aggregate network summary enriched with authenticated account state when signed in"
  },
  earnStatus: {
    method: "GET",
    path: "/api/mesh/earn/status",
    authScope: "authenticated",
    summary:
      "Fetch Model Mesh Earn preferences, NIP-XP status, paired Desktop host posture, and unified activity feed"
  },
  updateEarnPreferences: {
    method: "POST",
    path: "/api/mesh/earn/preferences",
    authScope: "authenticated",
    summary:
      "Persist Model Mesh Earn Mode toggle and 5 workload class flags and dispatch non-blocking sync to online paired hosts"
  },
  topology: {
    method: "GET",
    path: "/api/mesh/topology",
    authScope: "authenticated",
    summary:
      "Project live paired Desktop hosts, hosted OpenAgents Pylons, and PirateFace swarm telemetry into SplineGraph topology"
  },
  listForgeJobs: {
    method: "GET",
    path: "/api/mesh/forge/jobs",
    authScope: "authenticated",
    summary: "List account-owned Model Mesh Forge jobs with optional status filter"
  },
  createForgeJob: {
    method: "POST",
    path: "/api/mesh/forge/jobs",
    authScope: "authenticated",
    summary:
      "Validate and persist a Surgical LoRA or JSONL fine-tune Forge job wired to BehavioralSurgeryMarketplaceService"
  },
  getForgeJob: {
    method: "GET",
    path: "/api/mesh/forge/jobs/:id",
    authScope: "authenticated",
    summary: "Inspect a single account-owned Model Mesh Forge job and its stage event rail"
  },
  listApiKeys: {
    method: "GET",
    path: "/api/mesh/api-keys",
    authScope: "authenticated",
    summary: "List non-secret metadata for account-owned oa_live_ Model Mesh API keys"
  },
  createApiKey: {
    method: "POST",
    path: "/api/mesh/api-keys",
    authScope: "authenticated",
    summary:
      "Mint a new oa_live_ Model Mesh API key (returning plaintext secret once; supports atomic rotateKeyId)"
  },
  updateApiKey: {
    method: "PATCH",
    path: "/api/mesh/api-keys/:id",
    authScope: "authenticated",
    summary: "Update label or minTier privacy floor on an active Model Mesh API key"
  },
  revokeApiKey: {
    method: "DELETE",
    path: "/api/mesh/api-keys/:id",
    authScope: "authenticated",
    summary: "Immediately revoke a Model Mesh API key so future bearer requests fail closed with 401"
  },
  piratefacePyramid: {
    method: "GET",
    path: "/api/mesh/pirateface/pyramid",
    authScope: "public",
    summary:
      "Passkey-free 60s SWR-cached PirateFace BEP 52 swarm pyramid graph with strict IP/passkey redaction and offline fallback"
  },
  piratefaceSearch: {
    method: "GET",
    path: "/api/mesh/pirateface/search",
    authScope: "public",
    summary:
      "Passkey-free 60s SWR-cached PirateFace open-weight model/quant search returning sanitized BEP 52 btmh roots and seeder counts"
  },
  piratefaceBySha256: {
    method: "POST",
    path: "/api/mesh/pirateface/by-sha256",
    authScope: "public",
    summary:
      "Passkey-free bounded (<= 32 hashes) SHA-256 to BEP 52 piecesRoot and seeder count lookup for /models/:slug and Forge"
  },
  piratefaceBySha256Query: {
    method: "GET",
    path: "/api/mesh/pirateface/by-sha256",
    authScope: "public",
    summary:
      "Passkey-free 60s SWR-cached single-hash GET alias (?sha256=...) returning BEP 52 btmh and live seeder count for /swarm and /models/:slug"
  },
  remoteSwarmControl: {
    method: "POST",
    path: "/api/mesh/swarm/control",
    authScope: "authenticated",
    summary:
      "Dispatch authenticated remote Seed, Pause, or Resume commands to an owned paired Desktop host over DesktopHostHub"
  },
  publishForgeJob: {
    method: "POST",
    path: "/api/mesh/forge/jobs/:id/publish",
    authScope: "authenticated",
    summary:
      "Publish a completed account-owned Forge LoRA adapter to PirateFace BEP 52 with deterministic btmh and #1216 .psig manifest"
  },
  fundRollout: {
    method: "POST",
    path: "/api/mesh/v1/rollouts/fund",
    authScope: "authenticated",
    summary:
      "Authorize an account-scoped USD-micros budget grant for W4 Tassadar rollout settlement (fail-closed SEC-01)"
  },
  leaseRollout: {
    method: "POST",
    path: "/api/mesh/v1/rollouts/lease",
    authScope: "authenticated",
    summary: "Lease a bounded non-repeating W4 Tassadar rollout batch for an idle Pylon"
  },
  validateRollout: {
    method: "POST",
    path: "/api/mesh/v1/rollouts/validate",
    authScope: "authenticated",
    summary:
      "Record an authenticated second-party validator principal's BIP-340 Schnorr attestation (kind 31934) for a leased rollout batch (SEC-02)"
  },
  submitRollout: {
    method: "POST",
    path: "/api/mesh/v1/rollouts/submit",
    authScope: "authenticated",
    summary:
      "Verify a G=4..8 W4 Tassadar rollout bundle with BIP-340 validator attestation, pack BEP 52 shard, and settle NIP-XP + USD credits"
  },
  announcePylon: {
    method: "POST",
    path: "/api/mesh/v1/pylons/announce",
    authScope: "authenticated",
    summary: "Register or refresh an authenticated PLANE_3 Pylon candidate or signed kind 30200 NIP-PYLON beacon"
  },
  removePylon: {
    method: "DELETE",
    path: "/api/mesh/v1/pylons/:id",
    authScope: "authenticated",
    summary: "Remove an owner-authenticated PLANE_3 Pylon candidate and its cached prefix affinity hints"
  },
  recordCacheAffinity: {
    method: "POST",
    path: "/api/mesh/v1/pylons/cache-affinity",
    authScope: "authenticated",
    summary: "Admit a signed monotonic KV prefix cache-affinity hint for sticky PLANE_3 Pylon routing"
  }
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
  "GET /api/mcp/oauth/callback": "oauth_scoped",
  "POST /api/mcp/oauth/complete-url": "authenticated",
  "GET /api/projects/:id/mcp/resource": "authenticated",
  "GET /api/projects/:id/mcp/tools": "authenticated",
  "GET /api/projects/:id/mcp/skills": "authenticated",
  "POST /api/projects/:id/mcp/call": "authenticated",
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
  listModels: {
    method: "GET",
    path: "/api/v1/models",
    authScope: "public",
    summary: "List live OpenAgents inference models, USD pricing, reference list discounts, ZDR, and Merkle roots"
  },
  listPublicModels: {
    method: "GET",
    path: "/api/public/models",
    authScope: "public",
    summary: "Unauthenticated public model catalog alias with SHA-256 pricing_version"
  },
  pricingChanges: {
    method: "GET",
    path: "/api/v1/pricing/changes",
    authScope: "authenticated",
    summary: "Poll idempotent RFC 3339 pricing change feed for OpenAgents catalog models"
  },
  modelSupply: {
    method: "GET",
    path: "/api/v1/models/supply",
    authScope: "authenticated",
    summary: "Preflight supply count under price ceiling, ZDR, quantization, and prompt-cache filters"
  },
  openApiSpec: {
    method: "GET",
    path: "/api/v1/openapi.json",
    authScope: "public",
    summary: "Serve OpenAPI 3.1 machine-readable specification for https://openagents.com/api/v1"
  },
  accountBalance: {
    method: "GET",
    path: "/api/v1/account/balance",
    authScope: "authenticated",
    summary: "Read prepaid USD balance, available balance, reserved holds, and auto-recharge status"
  },
  getAutoRecharge: {
    method: "GET",
    path: "/api/v1/account/auto-recharge",
    authScope: "authenticated",
    summary: "Read account USD prepaid auto-recharge configuration"
  },
  putAutoRecharge: {
    method: "PUT",
    path: "/api/v1/account/auto-recharge",
    authScope: "authenticated",
    summary: "Configure account USD prepaid auto-recharge threshold and top-up amount"
  },
  usageRequests: {
    method: "GET",
    path: "/api/v1/usage/requests",
    authScope: "authenticated",
    summary: "List cursor-paginated metadata-only settled inference request receipts (zero prompt bodies)"
  },
  usageDaily: {
    method: "GET",
    path: "/api/v1/usage/daily",
    authScope: "authenticated",
    summary: "Read inclusive calendar daily USD spend, savings, and honest cache_hit_pct aggregates"
  },
  usageTeamSavings: {
    method: "GET",
    path: "/api/v1/usage/team-savings",
    authScope: "authenticated",
    summary: "Read cumulative billed vs list USD savings, per-model/key breakdown, and dedicated fleet upsell signal"
  },
  listKeyTaskBudgets: {
    method: "GET",
    path: "/api/v1/keys/:keyId/task-budgets",
    authScope: "authenticated",
    summary: "List per-task USD micro-budgets owned by an API key"
  },
  createKeyTaskBudget: {
    method: "POST",
    path: "/api/v1/keys/:keyId/task-budgets",
    authScope: "authenticated",
    summary: "Create a per-task USD micro-budget for an autonomous agent run"
  },
  getKeyTaskBudget: {
    method: "GET",
    path: "/api/v1/keys/:keyId/task-budgets/:budgetId",
    authScope: "authenticated",
    summary: "Inspect a single per-task USD micro-budget"
  },
  patchKeyTaskBudget: {
    method: "PATCH",
    path: "/api/v1/keys/:keyId/task-budgets/:budgetId",
    authScope: "authenticated",
    summary: "Update label or USD cap of an open per-task budget"
  },
  closeKeyTaskBudget: {
    method: "POST",
    path: "/api/v1/keys/:keyId/task-budgets/:budgetId/close",
    authScope: "authenticated",
    summary: "Close a per-task USD budget to prevent further inference holds"
  },
  listExperiments: {
    method: "GET",
    path: "/api/v1/experiments",
    authScope: "authenticated",
    summary: "List sticky A/B routing experiments and variant quality/savings stats"
  },
  createExperiment: {
    method: "POST",
    path: "/api/v1/experiments",
    authScope: "authenticated",
    summary: "Create a sticky A/B routing experiment (X-OA-Experiment)"
  },
  getExperiment: {
    method: "GET",
    path: "/api/v1/experiments/:experimentId",
    authScope: "authenticated",
    summary: "Inspect one A/B experiment and deterministic pass-rate / spend statistics"
  },
  createFeedback: {
    method: "POST",
    path: "/api/v1/feedback",
    authScope: "authenticated",
    summary: "Score a completed inference request for evidence-gated experiment promotion"
  },
  pylonSellerEarnings: {
    method: "GET",
    path: "/api/mesh/seller/earnings",
    authScope: "authenticated",
    summary: "Read verified Pylon Compute Seller per-settled-token USD earnings ledger"
  }
} as const satisfies Record<string, DeclaredRouteSpec>

export const GATEWAY_V1_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  GATEWAY_V1_ROUTE_AUTH_SPECS
)

/**
 * Registered modular route policy groups enforced across `src/server/routes/*.ts`.
 */
export const REGISTERED_ROUTE_MODULES: ReadonlyArray<string> = [
  "authWorkosRoutes",
  "githubAuthRoutes",
  "conversationSyncRoutes",
  "sessionControlRoutes",
  "teamsRoutes",
  "teamDocsRoutes",
  "projectsRoutes",
  "interactionsRoutes",
  "proContextRoutes",
  "proGovernanceRoutes",
  "proWorkAndSurfaceRoutes",
  "platformV1CoreRoutes",
  "platformV1ManagedRoutes",
  "slackAgentRoutes",
  "slackAgentWavesRoutes",
  "projectAutomationRoutes",
  "desktopHostRoutes",
  "memoryChatInternalRoutes",
  "traceRoutes", "providerAccountRoutes", "providerExecutionRoutes",
  "workspaceProxyRoutes", "previewRoutes", "workbenchRoutes",
  "mobilePushRoutes", "composerRoutes", "workflowRoutes",
  "sourceControlRoutes", "handoffRoutes", "threadHygieneRoutes",
  "secretRoutes", "diagnosticsRoutes", "runtimeRoutes",
  "remoteRuntimeRoutes", "capabilityRoutes", "browserSessionRoutes",
  "webReaderRoutes", "consumerOAuthRoutes", "scopedConnectorsRoutes",
  "openApiConnectorRoutes", "briefingRoutes", "nostrIdentityRoutes",
  "inferenceRoutes", "updateRoutes", "publicProjectRoutes",
  "sarahRoutes", "stripeCreditsRoutes", "proAudioRoutes",
  "syncPromoteRoutes", "actionInvokeRoutes", "autonomousSubstrateRoutes",
  "encryptionRoutes", "swarmXpRoutes", "agentDeviceAuthRoutes",
  "operatorRolesRoutes", "operatorInboxRoutes", "companyAlignmentLoraRoutes",
  "openagentsHandoffRoutes", "meshRoutes", "statusRoutes",
  "sarahEp289Routes", "sarahPrivateRoutes", "voiceClusterRoutes",
  "embeddingsRoutes", "gatewayV1Routes"
]

/**
 * Validates that every declared route spec in a modular route table specifies
 * an explicit, recognized `RouteAuthScope` and a non-empty summary.
 */
export const validateDeclaredRouteSpecs = (
  specs: ReadonlyArray<DeclaredRouteSpec>
): ReadonlyArray<string> => {
  const issues: Array<string> = []
  for (const spec of specs) {
    if (!isValidRouteAuthScope(spec.authScope)) {
      issues.push(`${spec.method} ${spec.path}: invalid authScope "${String(spec.authScope)}"`)
    }
    if (spec.summary.trim().length === 0) {
      issues.push(`${spec.method} ${spec.path}: missing route summary`)
    }
  }
  return issues
}
