import {
  getPlatformBridge,
  type PlatformBridge,
  resolveRuntimeFetch,
} from "@openagentsinc/app-contracts";
import { Data, Effect, Semaphore } from "effect";
import {
  bytesToBase64Url,
  decodeBase64OrUrl,
  sha256,
  utf8Encode,
  validateCandidateRouteUrl,
} from "./hostSecurity.ts";

export const DEFAULT_EXECUTOR_BASE_URL = "https://api.executor.sh";
export const EXECUTOR_OAUTH_CALLBACK_SCHEME = "com.openagents.app";
export const EXECUTOR_OAUTH_REDIRECT_URI = "com.openagents.app:/executor/callback";
export const EXECUTOR_GRANTS_STORAGE_KEY = "openagents.executor_grants.v1";
export const DEFAULT_REFRESH_EXPIRY_SKEW_MS = 60_000;

export class ExecutorAuthError extends Data.TaggedError("ExecutorAuthError")<{
  readonly code:
    | "invalid_url"
    | "redirect_blocked"
    | "discovery_failed"
    | "dcr_failed"
    | "oauth_cancelled"
    | "oauth_callback_invalid"
    | "token_exchange_failed"
    | "grant_not_found"
    | "missing_refresh_token"
    | "refresh_failed"
    | "bridge_unavailable"
    | "fetch_unavailable";
  readonly message: string;
  readonly status?: number | undefined;
}> {}

export interface ExecutorGrantStorage {
  getItem(key: string): string | undefined;
  setItem(key: string, value: string): void;
  deleteItem?(key: string): void;
}

export interface ExecutorOAuthSessionBridge {
  startOAuthSession(authorizeUrl: string, callbackScheme: string): Promise<string>;
}

export interface ExecutorGrantIdentity {
  readonly serverOrigin: string;
  readonly userId: string;
  readonly orgId: string;
}

export interface ExecutorOAuthDiscovery {
  readonly serverOrigin: string;
  readonly resource: string;
  readonly issuer: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly registrationEndpoint?: string | undefined;
  readonly scopesSupported: ReadonlyArray<string>;
  readonly codeChallengeMethodsSupported: ReadonlyArray<string>;
}

export interface ExecutorDcrClientRegistration {
  readonly clientId: string;
  readonly clientSecret?: string | undefined;
  readonly registrationAccessToken?: string | undefined;
}

export interface ExecutorGrantRecord extends ExecutorGrantIdentity {
  readonly key: string;
  readonly resource: string;
  readonly orgName?: string | undefined;
  readonly userEmail?: string | undefined;
  readonly clientId: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly registrationEndpoint?: string | undefined;
  readonly accessToken: string;
  readonly refreshToken?: string | undefined;
  readonly tokenType: string;
  readonly scope?: string | undefined;
  readonly expiresAtMs: number;
  readonly updatedAtMs: number;
}

export interface PkcePair {
  readonly codeVerifier: string;
  readonly codeChallenge: string;
  readonly codeChallengeMethod: "S256";
}

// ============================================================================
// Pure-TS RFC 7636 PKCE (Hermes + Node deterministic, zero native crypto deps)
// ============================================================================

/**
 * Generates a cryptographically random RFC 7636 PKCE `code_verifier`
 * (43..128 unreserved URL-safe characters from `[A-Za-z0-9_-]`).
 */
export function generatePkceVerifier(byteLength = 32): string {
  const clampedBytes = Math.max(32, Math.min(96, Math.round(byteLength)));
  const bytes = new Uint8Array(clampedBytes);
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.getRandomValues === "function") {
    cryptoObj.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return bytesToBase64Url(bytes);
}

/**
 * Computes the RFC 7636 `S256` code challenge:
 * `BASE64URL-ENCODE(SHA256(ASCII(code_verifier)))` without `=` padding.
 * Uses pure-JS FIPS 180-4 SHA-256 (`hostSecurity.sha256`) so it works identically
 * in Hermes (iOS/Android) and Node/Vitest without native crypto modules.
 */
export function computePkceChallengeS256(codeVerifier: string): string {
  const digest = sha256(utf8Encode(codeVerifier));
  return bytesToBase64Url(digest);
}

export function createPkcePair(byteLength = 32): PkcePair {
  const codeVerifier = generatePkceVerifier(byteLength);
  return {
    codeVerifier,
    codeChallenge: computePkceChallengeS256(codeVerifier),
    codeChallengeMethod: "S256",
  };
}

function generateStateToken(): string {
  const bytes = new Uint8Array(18);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return bytesToBase64Url(bytes);
}

// ============================================================================
// OS Keychain Grant Storage (`openagents.executor_grants.v1`)
// ============================================================================

function getNativeOABridge(): Pick<
  PlatformBridge,
  "getSecureItem" | "setSecureItem" | "deleteSecureItem"
> | null {
  return getPlatformBridge();
}

const fallbackMemoryStore = new Map<string, string>();

export function createDefaultExecutorGrantStorage(): ExecutorGrantStorage {
  return {
    getItem(key: string): string | undefined {
      const bridge = getNativeOABridge();
      if (bridge) {
        try {
          return bridge.getSecureItem(key);
        } catch {
          // Fall through to memory store.
        }
      }
      return fallbackMemoryStore.get(key);
    },
    setItem(key: string, value: string): void {
      const bridge = getNativeOABridge();
      if (bridge) {
        try {
          bridge.setSecureItem(key, value);
          return;
        } catch {
          // Fall through to memory store.
        }
      }
      fallbackMemoryStore.set(key, value);
    },
    deleteItem(key: string): void {
      const bridge = getNativeOABridge();
      if (bridge) {
        try {
          bridge.deleteSecureItem(key);
          return;
        } catch {
          // Fall through to memory store.
        }
      }
      fallbackMemoryStore.delete(key);
    },
  };
}

export function createInMemoryExecutorGrantStorage(): ExecutorGrantStorage & {
  readonly map: Map<string, string>;
} {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key),
    setItem: (key, value) => {
      map.set(key, value);
    },
    deleteItem: (key) => {
      map.delete(key);
    },
  };
}

export function normalizeExecutorOrigin(rawUrl: string): string | null {
  const checked = validateCandidateRouteUrl(rawUrl);
  if (!checked.ok) return null;
  return checked.normalizedUrl;
}

/**
 * Canonical isolation tuple key `(serverOrigin, userId, orgId)`.
 * Guarantees multi-account & multi-org grants can never collide or leak across orgs/servers.
 */
export function makeExecutorGrantKey(identity: ExecutorGrantIdentity): string {
  const normalizedOrigin =
    normalizeExecutorOrigin(identity.serverOrigin) ?? identity.serverOrigin.trim().replace(/\/+$/, "").toLowerCase();
  const userId = identity.userId.trim();
  const orgId = identity.orgId.trim();
  return JSON.stringify([normalizedOrigin, userId, orgId]);
}

function isValidGrantRecord(candidate: unknown): candidate is ExecutorGrantRecord {
  if (!candidate || typeof candidate !== "object") return false;
  const obj = candidate as Partial<ExecutorGrantRecord>;
  return (
    typeof obj.key === "string" &&
    obj.key.length > 0 &&
    typeof obj.serverOrigin === "string" &&
    obj.serverOrigin.length > 0 &&
    typeof obj.resource === "string" &&
    obj.resource.length > 0 &&
    typeof obj.userId === "string" &&
    obj.userId.length > 0 &&
    typeof obj.orgId === "string" &&
    obj.orgId.length > 0 &&
    typeof obj.clientId === "string" &&
    obj.clientId.length > 0 &&
    typeof obj.authorizationEndpoint === "string" &&
    typeof obj.tokenEndpoint === "string" &&
    typeof obj.accessToken === "string" &&
    obj.accessToken.length > 0 &&
    typeof obj.tokenType === "string" &&
    typeof obj.expiresAtMs === "number" &&
    Number.isFinite(obj.expiresAtMs) &&
    typeof obj.updatedAtMs === "number" &&
    Number.isFinite(obj.updatedAtMs)
  );
}

function readGrantMap(storage: ExecutorGrantStorage): Record<string, ExecutorGrantRecord> {
  try {
    const raw = storage.getItem(EXECUTOR_GRANTS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, ExecutorGrantRecord> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (isValidGrantRecord(v)) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeGrantMap(
  map: Record<string, ExecutorGrantRecord>,
  storage: ExecutorGrantStorage,
): void {
  storage.setItem(EXECUTOR_GRANTS_STORAGE_KEY, JSON.stringify(map));
}

export function loadExecutorGrants(
  storage: ExecutorGrantStorage = createDefaultExecutorGrantStorage(),
): ReadonlyArray<ExecutorGrantRecord> {
  return Object.values(readGrantMap(storage)).sort((a, b) => b.updatedAtMs - a.updatedAtMs);
}

export function getExecutorGrant(
  identity: ExecutorGrantIdentity,
  storage: ExecutorGrantStorage = createDefaultExecutorGrantStorage(),
): ExecutorGrantRecord | null {
  const key = makeExecutorGrantKey(identity);
  const map = readGrantMap(storage);
  return map[key] ?? null;
}

export function saveExecutorGrant(
  grant: Omit<ExecutorGrantRecord, "key"> & { readonly key?: string },
  storage: ExecutorGrantStorage = createDefaultExecutorGrantStorage(),
): ExecutorGrantRecord {
  const normalizedOrigin = normalizeExecutorOrigin(grant.serverOrigin) ?? grant.serverOrigin.trim();
  const key = makeExecutorGrantKey({
    serverOrigin: normalizedOrigin,
    userId: grant.userId,
    orgId: grant.orgId,
  });
  const record: ExecutorGrantRecord = {
    ...grant,
    serverOrigin: normalizedOrigin,
    userId: grant.userId.trim(),
    orgId: grant.orgId.trim(),
    key,
  };
  const map = readGrantMap(storage);
  map[key] = record;
  writeGrantMap(map, storage);
  return record;
}

export function removeExecutorGrant(
  identity: ExecutorGrantIdentity,
  storage: ExecutorGrantStorage = createDefaultExecutorGrantStorage(),
): boolean {
  const key = makeExecutorGrantKey(identity);
  const map = readGrantMap(storage);
  if (!(key in map)) return false;
  delete map[key];
  writeGrantMap(map, storage);
  return true;
}

export function clearExecutorGrants(
  storage: ExecutorGrantStorage = createDefaultExecutorGrantStorage(),
): void {
  if (typeof storage.deleteItem === "function") {
    storage.deleteItem(EXECUTOR_GRANTS_STORAGE_KEY);
  } else {
    storage.setItem(EXECUTOR_GRANTS_STORAGE_KEY, "{}");
  }
}

// ============================================================================
// URL Validation + Safe Fetch Helpers
// ============================================================================

function validateUrlOrFail(
  rawUrl: string,
  label: string,
): Effect.Effect<{ readonly normalizedOrigin: string; readonly fullUrl: string }, ExecutorAuthError> {
  const checked = validateCandidateRouteUrl(rawUrl);
  if (!checked.ok) {
    return Effect.fail(
      new ExecutorAuthError({
        code: "invalid_url",
        message: `Invalid ${label}: ${checked.detail}`,
      }),
    );
  }
  return Effect.succeed({
    normalizedOrigin: checked.normalizedUrl,
    fullUrl: rawUrl.trim(),
  });
}

function safeFetchJson(
  url: string,
  init: RequestInit,
  fetchImpl?: typeof globalThis.fetch,
): Effect.Effect<{ readonly status: number; readonly ok: boolean; readonly json: unknown }, ExecutorAuthError> {
  const fetchFn = resolveRuntimeFetch(fetchImpl);
  if (typeof fetchFn !== "function") {
    return Effect.fail(
      new ExecutorAuthError({
        code: "fetch_unavailable",
        message: "Runtime fetch implementation is unavailable.",
      }),
    );
  }

  return Effect.tryPromise({
    try: async () => {
      const response = await fetchFn(url, {
        ...init,
        redirect: "manual",
      });
      if (response.status >= 300 && response.status < 400) {
        throw new ExecutorAuthError({
          code: "redirect_blocked",
          message: `Blocked HTTP ${response.status} redirect for ${url}.`,
          status: response.status,
        });
      }
      const text = await response.text();
      let json: unknown = null;
      if (text.trim().length > 0) {
        try {
          json = JSON.parse(text);
        } catch {
          json = { rawText: text };
        }
      }
      return { status: response.status, ok: response.ok, json };
    },
    catch: (err) => {
      if (err instanceof ExecutorAuthError) return err;
      return new ExecutorAuthError({
        code: "discovery_failed",
        message: err instanceof Error ? err.message : "Network request failed.",
      });
    },
  });
}

// ============================================================================
// RFC 9728 + RFC 8414 Discovery + DCR + RFC 8707 Resource Indicators
// ============================================================================

export interface DiscoverExecutorOAuthOptions {
  readonly fetchImpl?: typeof globalThis.fetch | undefined;
}

/**
 * Discovers Executor OAuth 2.1 endpoints via:
 * 1. RFC 9728 Protected Resource Metadata (`/.well-known/oauth-protected-resource/api`, fallback `/.well-known/oauth-protected-resource`)
 * 2. RFC 8414 Authorization Server Metadata (`/.well-known/oauth-authorization-server`)
 * Validates every discovered origin & endpoint URL through `validateCandidateRouteUrl`.
 */
export function discoverExecutorOAuthEffect(
  serverUrl: string = DEFAULT_EXECUTOR_BASE_URL,
  options: DiscoverExecutorOAuthOptions = {},
): Effect.Effect<ExecutorOAuthDiscovery, ExecutorAuthError> {
  return Effect.gen(function* () {
    const validatedServer = yield* validateUrlOrFail(serverUrl, "Executor server URL");
    const serverOrigin = validatedServer.normalizedOrigin;

    // Step 1: RFC 9728 Protected Resource Metadata
    const prmCandidates = [
      `${serverOrigin}/.well-known/oauth-protected-resource/api`,
      `${serverOrigin}/.well-known/oauth-protected-resource`,
    ];

    let prmObj: Record<string, unknown> | null = null;
    for (const prmUrl of prmCandidates) {
      const res = yield* safeFetchJson(
        prmUrl,
        { method: "GET", headers: { Accept: "application/json" } },
        options.fetchImpl,
      );
      if (res.ok && res.json && typeof res.json === "object" && !Array.isArray(res.json)) {
        prmObj = res.json as Record<string, unknown>;
        break;
      }
      if (res.status !== 404) {
        return yield* Effect.fail(
          new ExecutorAuthError({
            code: "discovery_failed",
            message: `Protected resource metadata failed (HTTP ${res.status}).`,
            status: res.status,
          }),
        );
      }
    }

    const rawResource =
      typeof prmObj?.resource === "string" && prmObj.resource.trim().length > 0
        ? prmObj.resource.trim()
        : `${serverOrigin}/api`;
    yield* validateUrlOrFail(rawResource, "RFC 8707 resource URL");

    const authServers = Array.isArray(prmObj?.authorization_servers)
      ? prmObj.authorization_servers.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
      : [];
    const rawAuthServer = authServers[0]?.trim() || serverOrigin;
    const validatedAuthServer = yield* validateUrlOrFail(rawAuthServer, "authorization server URL");

    // RFC 8414 §3 path-aware well-known URL
    const parsedAuth = new URL(validatedAuthServer.fullUrl);
    const trimmedPath = parsedAuth.pathname.replace(/\/+$/, "");
    const asMetadataCandidates = trimmedPath && trimmedPath !== "/"
      ? [
          `${validatedAuthServer.normalizedOrigin}/.well-known/oauth-authorization-server${trimmedPath}`,
          `${validatedAuthServer.normalizedOrigin}/.well-known/oauth-authorization-server`,
        ]
      : [
          `${validatedAuthServer.normalizedOrigin}/.well-known/oauth-authorization-server`,
          `${validatedAuthServer.normalizedOrigin}/.well-known/openid-configuration`,
        ];

    let asObj: Record<string, unknown> | null = null;
    for (const asUrl of asMetadataCandidates) {
      const res = yield* safeFetchJson(
        asUrl,
        { method: "GET", headers: { Accept: "application/json" } },
        options.fetchImpl,
      );
      if (res.ok && res.json && typeof res.json === "object" && !Array.isArray(res.json)) {
        asObj = res.json as Record<string, unknown>;
        break;
      }
      if (res.status !== 404) {
        return yield* Effect.fail(
          new ExecutorAuthError({
            code: "discovery_failed",
            message: `Authorization server metadata failed (HTTP ${res.status}).`,
            status: res.status,
          }),
        );
      }
    }

    if (!asObj) {
      return yield* Effect.fail(
        new ExecutorAuthError({
          code: "discovery_failed",
          message: "Authorization server metadata was not found (RFC 8414).",
        }),
      );
    }

    const authorizationEndpoint =
      typeof asObj.authorization_endpoint === "string" ? asObj.authorization_endpoint.trim() : "";
    const tokenEndpoint =
      typeof asObj.token_endpoint === "string" ? asObj.token_endpoint.trim() : "";
    const registrationEndpoint =
      typeof asObj.registration_endpoint === "string" && asObj.registration_endpoint.trim().length > 0
        ? asObj.registration_endpoint.trim()
        : undefined;

    if (!authorizationEndpoint || !tokenEndpoint) {
      return yield* Effect.fail(
        new ExecutorAuthError({
          code: "discovery_failed",
          message: "RFC 8414 metadata missing authorization_endpoint or token_endpoint.",
        }),
      );
    }

    yield* validateUrlOrFail(authorizationEndpoint, "authorization_endpoint");
    yield* validateUrlOrFail(tokenEndpoint, "token_endpoint");
    if (registrationEndpoint) {
      yield* validateUrlOrFail(registrationEndpoint, "registration_endpoint");
    }

    const issuer =
      typeof asObj.issuer === "string" && asObj.issuer.trim().length > 0
        ? asObj.issuer.trim()
        : validatedAuthServer.normalizedOrigin;

    const scopesSupported = Array.isArray(asObj.scopes_supported)
      ? asObj.scopes_supported.filter((s): s is string => typeof s === "string")
      : Array.isArray(prmObj?.scopes_supported)
        ? prmObj.scopes_supported.filter((s): s is string => typeof s === "string")
        : [];

    const codeChallengeMethodsSupported = Array.isArray(asObj.code_challenge_methods_supported)
      ? asObj.code_challenge_methods_supported.filter((s): s is string => typeof s === "string")
      : ["S256"];

    return {
      serverOrigin,
      resource: rawResource,
      issuer,
      authorizationEndpoint,
      tokenEndpoint,
      registrationEndpoint,
      scopesSupported,
      codeChallengeMethodsSupported,
    };
  });
}

export function discoverExecutorOAuth(
  serverUrl: string = DEFAULT_EXECUTOR_BASE_URL,
  options: DiscoverExecutorOAuthOptions = {},
): Promise<ExecutorOAuthDiscovery> {
  return Effect.runPromise(discoverExecutorOAuthEffect(serverUrl, options));
}

export interface RegisterExecutorDcrOptions {
  readonly clientName?: string | undefined;
  readonly redirectUri?: string | undefined;
  readonly scope?: string | undefined;
  readonly fetchImpl?: typeof globalThis.fetch | undefined;
}

/**
 * RFC 7591 Dynamic Client Registration (DCR) for public native PKCE clients.
 */
export function registerExecutorDcrClientEffect(
  discovery: Pick<ExecutorOAuthDiscovery, "registrationEndpoint">,
  options: RegisterExecutorDcrOptions = {},
): Effect.Effect<ExecutorDcrClientRegistration, ExecutorAuthError> {
  return Effect.gen(function* () {
    if (!discovery.registrationEndpoint) {
      return yield* Effect.fail(
        new ExecutorAuthError({
          code: "dcr_failed",
          message: "Authorization server does not advertise a registration_endpoint.",
        }),
      );
    }
    yield* validateUrlOrFail(discovery.registrationEndpoint, "registration_endpoint");

    const redirectUri = options.redirectUri ?? EXECUTOR_OAUTH_REDIRECT_URI;
    const res = yield* safeFetchJson(
      discovery.registrationEndpoint,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          client_name: options.clientName ?? "OpenAgents Mobile",
          redirect_uris: [redirectUri],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
          ...(options.scope ? { scope: options.scope } : {}),
        }),
      },
      options.fetchImpl,
    );

    if (!res.ok || !res.json || typeof res.json !== "object") {
      return yield* Effect.fail(
        new ExecutorAuthError({
          code: "dcr_failed",
          message: `Dynamic client registration failed (HTTP ${res.status}).`,
          status: res.status,
        }),
      );
    }

    const obj = res.json as Record<string, unknown>;
    const clientId = typeof obj.client_id === "string" ? obj.client_id.trim() : "";
    if (!clientId) {
      return yield* Effect.fail(
        new ExecutorAuthError({
          code: "dcr_failed",
          message: "Dynamic client registration response missing client_id.",
        }),
      );
    }

    return {
      clientId,
      clientSecret: typeof obj.client_secret === "string" ? obj.client_secret : undefined,
      registrationAccessToken:
        typeof obj.registration_access_token === "string" ? obj.registration_access_token : undefined,
    };
  });
}

export function registerExecutorDcrClient(
  discovery: Pick<ExecutorOAuthDiscovery, "registrationEndpoint">,
  options: RegisterExecutorDcrOptions = {},
): Promise<ExecutorDcrClientRegistration> {
  return Effect.runPromise(registerExecutorDcrClientEffect(discovery, options));
}

export interface BuildExecutorAuthorizeUrlParams {
  readonly discovery: Pick<ExecutorOAuthDiscovery, "authorizationEndpoint" | "resource">;
  readonly clientId: string;
  readonly codeChallenge: string;
  readonly state: string;
  readonly redirectUri?: string | undefined;
  readonly scope?: string | undefined;
}

/**
 * Builds the OAuth 2.1 authorize URL including PKCE `S256` AND RFC 8707 `resource` indicator.
 */
export function buildExecutorAuthorizeUrl(params: BuildExecutorAuthorizeUrlParams): string {
  const checkedAuth = validateCandidateRouteUrl(params.discovery.authorizationEndpoint);
  if (!checkedAuth.ok) {
    throw new ExecutorAuthError({
      code: "invalid_url",
      message: `Invalid authorization_endpoint: ${checkedAuth.detail}`,
    });
  }
  const url = new URL(params.discovery.authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("redirect_uri", params.redirectUri ?? EXECUTOR_OAUTH_REDIRECT_URI);
  url.searchParams.set("code_challenge", params.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", params.state);
  url.searchParams.set("resource", params.discovery.resource);
  if (params.scope && params.scope.trim().length > 0) {
    url.searchParams.set("scope", params.scope.trim());
  }
  return url.toString();
}

export interface ParsedExecutorOAuthCallback {
  readonly code: string;
  readonly state: string;
}

export function parseExecutorOAuthCallbackUrl(
  callbackUrl: string,
  expectedState: string,
  expectedScheme: string = EXECUTOR_OAUTH_CALLBACK_SCHEME,
): Effect.Effect<ParsedExecutorOAuthCallback, ExecutorAuthError> {
  const trimmed = callbackUrl.trim();
  if (!trimmed) {
    return Effect.fail(
      new ExecutorAuthError({
        code: "oauth_cancelled",
        message: "OAuth sign-in was cancelled.",
      }),
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return Effect.fail(
      new ExecutorAuthError({
        code: "oauth_callback_invalid",
        message: "Malformed OAuth callback URL.",
      }),
    );
  }

  const normalizedExpected = expectedScheme.trim().toLowerCase().replace(/:$/, "");
  const actualScheme = parsed.protocol.toLowerCase().replace(/:$/, "");
  if (actualScheme !== normalizedExpected) {
    return Effect.fail(
      new ExecutorAuthError({
        code: "oauth_callback_invalid",
        message: `Unexpected callback scheme '${actualScheme}'.`,
      }),
    );
  }

  const params = parsed.searchParams;
  if (
    params.has("access_token") ||
    params.has("refresh_token") ||
    parsed.hash.toLowerCase().includes("access_token=")
  ) {
    return Effect.fail(
      new ExecutorAuthError({
        code: "oauth_callback_invalid",
        message: "Raw OAuth tokens are forbidden in client callback redirects.",
      }),
    );
  }

  const err = params.get("error")?.trim();
  if (err) {
    return Effect.fail(
      new ExecutorAuthError({
        code: err === "access_denied" ? "oauth_cancelled" : "oauth_callback_invalid",
        message: params.get("error_description")?.trim() || err,
      }),
    );
  }

  const state = params.get("state")?.trim() ?? "";
  if (state !== expectedState) {
    return Effect.fail(
      new ExecutorAuthError({
        code: "oauth_callback_invalid",
        message: "OAuth callback state mismatch.",
      }),
    );
  }

  const code = params.get("code")?.trim() ?? "";
  if (!code) {
    return Effect.fail(
      new ExecutorAuthError({
        code: "oauth_callback_invalid",
        message: "OAuth callback missing authorization code.",
      }),
    );
  }

  return Effect.succeed({ code, state });
}

function decodeJwtPayloadClaims(token: string): Record<string, unknown> {
  const parts = token.split(".");
  if (parts.length < 2 || !parts[1]) return {};
  const decoded = decodeBase64OrUrl(parts[1]);
  if (!decoded) return {};
  try {
    const text = new TextDecoder().decode(decoded);
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export interface ExchangeExecutorCodeParams {
  readonly discovery: ExecutorOAuthDiscovery;
  readonly clientId: string;
  readonly code: string;
  readonly codeVerifier: string;
  readonly redirectUri?: string | undefined;
  readonly fallbackUserId?: string | undefined;
  readonly fallbackOrgId?: string | undefined;
  readonly fetchImpl?: typeof globalThis.fetch | undefined;
  readonly nowMs?: (() => number) | undefined;
}

/**
 * Exchanges the authorization code + PKCE `code_verifier` + RFC 8707 `resource` indicator
 * for access & refresh tokens and constructs an isolated `(serverOrigin, userId, orgId)` grant record.
 */
export function exchangeExecutorAuthorizationCodeEffect(
  params: ExchangeExecutorCodeParams,
): Effect.Effect<ExecutorGrantRecord, ExecutorAuthError> {
  return Effect.gen(function* () {
    yield* validateUrlOrFail(params.discovery.tokenEndpoint, "token_endpoint");
    const now = (params.nowMs ?? Date.now)();
    const body = new URLSearchParams();
    body.set("grant_type", "authorization_code");
    body.set("code", params.code);
    body.set("redirect_uri", params.redirectUri ?? EXECUTOR_OAUTH_REDIRECT_URI);
    body.set("client_id", params.clientId);
    body.set("code_verifier", params.codeVerifier);
    body.set("resource", params.discovery.resource);

    const res = yield* safeFetchJson(
      params.discovery.tokenEndpoint,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: body.toString(),
      },
      params.fetchImpl,
    );

    if (!res.ok || !res.json || typeof res.json !== "object") {
      return yield* Effect.fail(
        new ExecutorAuthError({
          code: "token_exchange_failed",
          message: `Token exchange failed (HTTP ${res.status}).`,
          status: res.status,
        }),
      );
    }

    const obj = res.json as Record<string, unknown>;
    const accessToken = typeof obj.access_token === "string" ? obj.access_token.trim() : "";
    if (!accessToken) {
      return yield* Effect.fail(
        new ExecutorAuthError({
          code: "token_exchange_failed",
          message: "Token exchange response missing access_token.",
        }),
      );
    }

    const refreshToken =
      typeof obj.refresh_token === "string" && obj.refresh_token.trim().length > 0
        ? obj.refresh_token.trim()
        : undefined;
    const expiresInSec =
      typeof obj.expires_in === "number" && Number.isFinite(obj.expires_in) && obj.expires_in > 0
        ? obj.expires_in
        : 3600;
    const tokenType =
      typeof obj.token_type === "string" && obj.token_type.trim().length > 0
        ? obj.token_type.trim()
        : "Bearer";
    const scope = typeof obj.scope === "string" ? obj.scope.trim() : undefined;

    const jwtClaims = decodeJwtPayloadClaims(accessToken);
    const userId =
      (typeof obj.user_id === "string" && obj.user_id.trim()) ||
      (typeof obj.sub === "string" && obj.sub.trim()) ||
      (typeof jwtClaims.sub === "string" && jwtClaims.sub.trim()) ||
      params.fallbackUserId?.trim() ||
      "default_user";
    const orgId =
      (typeof obj.org_id === "string" && obj.org_id.trim()) ||
      (typeof obj.organization_id === "string" && obj.organization_id.trim()) ||
      (typeof jwtClaims.org_id === "string" && jwtClaims.org_id.trim()) ||
      (typeof jwtClaims.organization_id === "string" && jwtClaims.organization_id.trim()) ||
      params.fallbackOrgId?.trim() ||
      "default";
    const orgName =
      (typeof obj.org_name === "string" && obj.org_name.trim()) ||
      (typeof jwtClaims.org_name === "string" && jwtClaims.org_name.trim()) ||
      undefined;
    const userEmail =
      (typeof obj.email === "string" && obj.email.trim()) ||
      (typeof jwtClaims.email === "string" && jwtClaims.email.trim()) ||
      undefined;

    const key = makeExecutorGrantKey({
      serverOrigin: params.discovery.serverOrigin,
      userId,
      orgId,
    });

    return {
      key,
      serverOrigin: params.discovery.serverOrigin,
      resource: params.discovery.resource,
      userId,
      orgId,
      orgName,
      userEmail,
      clientId: params.clientId,
      authorizationEndpoint: params.discovery.authorizationEndpoint,
      tokenEndpoint: params.discovery.tokenEndpoint,
      registrationEndpoint: params.discovery.registrationEndpoint,
      accessToken,
      refreshToken,
      tokenType,
      scope,
      expiresAtMs: now + expiresInSec * 1000,
      updatedAtMs: now,
    };
  });
}

export interface RefreshExecutorTokenOptions {
  readonly fetchImpl?: typeof globalThis.fetch | undefined;
  readonly nowMs?: (() => number) | undefined;
}

/**
 * Refreshes an Executor OAuth grant.
 * CRITICAL SECURITY & SPEC FIX (`EXE-D07`): ALWAYS sends RFC 8707 `resource` on refresh
 * so audience-bound resource servers never reject or mis-scope refreshed access tokens.
 */
export function refreshExecutorTokenEffect(
  grant: ExecutorGrantRecord,
  options: RefreshExecutorTokenOptions = {},
): Effect.Effect<ExecutorGrantRecord, ExecutorAuthError> {
  return Effect.gen(function* () {
    if (!grant.refreshToken) {
      return yield* Effect.fail(
        new ExecutorAuthError({
          code: "missing_refresh_token",
          message: `Grant ${grant.key} has no refresh_token.`,
        }),
      );
    }

    yield* validateUrlOrFail(grant.tokenEndpoint, "token_endpoint");
    yield* validateUrlOrFail(grant.resource, "RFC 8707 resource URL");

    const now = (options.nowMs ?? Date.now)();
    const body = new URLSearchParams();
    body.set("grant_type", "refresh_token");
    body.set("refresh_token", grant.refreshToken);
    body.set("client_id", grant.clientId);
    body.set("resource", grant.resource);
    if (grant.scope) {
      body.set("scope", grant.scope);
    }

    const res = yield* safeFetchJson(
      grant.tokenEndpoint,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: body.toString(),
      },
      options.fetchImpl,
    );

    if (!res.ok || !res.json || typeof res.json !== "object") {
      return yield* Effect.fail(
        new ExecutorAuthError({
          code: "refresh_failed",
          message: `Token refresh failed (HTTP ${res.status}).`,
          status: res.status,
        }),
      );
    }

    const obj = res.json as Record<string, unknown>;
    const accessToken = typeof obj.access_token === "string" ? obj.access_token.trim() : "";
    if (!accessToken) {
      return yield* Effect.fail(
        new ExecutorAuthError({
          code: "refresh_failed",
          message: "Token refresh response missing access_token.",
        }),
      );
    }

    const nextRefreshToken =
      typeof obj.refresh_token === "string" && obj.refresh_token.trim().length > 0
        ? obj.refresh_token.trim()
        : grant.refreshToken;
    const expiresInSec =
      typeof obj.expires_in === "number" && Number.isFinite(obj.expires_in) && obj.expires_in > 0
        ? obj.expires_in
        : 3600;
    const scope =
      typeof obj.scope === "string" && obj.scope.trim().length > 0
        ? obj.scope.trim()
        : grant.scope;

    return {
      ...grant,
      accessToken,
      refreshToken: nextRefreshToken,
      scope,
      expiresAtMs: now + expiresInSec * 1000,
      updatedAtMs: now,
    };
  });
}

// ============================================================================
// Single-Flight 1-Permit Semaphore Refresh Coordinator
// ============================================================================

export interface ExecutorAuthCoordinatorOptions {
  readonly storage?: ExecutorGrantStorage | undefined;
  readonly fetchImpl?: typeof globalThis.fetch | undefined;
  readonly nowMs?: (() => number) | undefined;
  readonly expirySkewMs?: number | undefined;
}

export interface ExecutorAuthCoordinator {
  readonly storage: ExecutorGrantStorage;
  getValidGrantEffect(
    identity: ExecutorGrantIdentity,
    options?: { readonly forceRefresh?: boolean },
  ): Effect.Effect<ExecutorGrantRecord, ExecutorAuthError>;
  getValidGrant(
    identity: ExecutorGrantIdentity,
    options?: { readonly forceRefresh?: boolean },
  ): Promise<ExecutorGrantRecord>;
  listGrants(): ReadonlyArray<ExecutorGrantRecord>;
  saveGrant(grant: Omit<ExecutorGrantRecord, "key"> & { readonly key?: string }): ExecutorGrantRecord;
  removeGrant(identity: ExecutorGrantIdentity): boolean;
}

/**
 * Creates a multi-account Executor auth coordinator where every `(serverOrigin, userId, orgId)`
 * grant is guarded by a dedicated 1-permit Effect `Semaphore` (`Semaphore.makeUnsafe(1)`).
 * Concurrent callers needing a refresh serialize behind the 1-permit semaphore, re-read the
 * latest rotated grant inside the permit, and deduplicate rotating refresh-token exchanges to 1.
 */
export function createExecutorAuthCoordinator(
  options: ExecutorAuthCoordinatorOptions = {},
): ExecutorAuthCoordinator {
  const storage = options.storage ?? createDefaultExecutorGrantStorage();
  const nowMs = options.nowMs ?? Date.now;
  const expirySkewMs = options.expirySkewMs ?? DEFAULT_REFRESH_EXPIRY_SKEW_MS;
  const semaphoresByKey = new Map<string, Semaphore.Semaphore>();

  const getSemaphoreForKey = (key: string): Semaphore.Semaphore => {
    let sem = semaphoresByKey.get(key);
    if (!sem) {
      sem = Semaphore.makeUnsafe(1);
      semaphoresByKey.set(key, sem);
    }
    return sem;
  };

  const getValidGrantEffect = (
    identity: ExecutorGrantIdentity,
    callOptions?: { readonly forceRefresh?: boolean },
  ): Effect.Effect<ExecutorGrantRecord, ExecutorAuthError> => {
    const key = makeExecutorGrantKey(identity);
    const sem = getSemaphoreForKey(key);

    return sem.withPermit(
      Effect.gen(function* () {
        // Re-read inside the 1-permit semaphore so waiters observe the freshly rotated grant.
        const current = getExecutorGrant(identity, storage);
        if (!current) {
          return yield* Effect.fail(
            new ExecutorAuthError({
              code: "grant_not_found",
              message: `No stored Executor grant for ${key}.`,
            }),
          );
        }

        const isFresh =
          callOptions?.forceRefresh !== true &&
          current.expiresAtMs - nowMs() > expirySkewMs;
        if (isFresh) {
          return current;
        }

        const refreshed = yield* refreshExecutorTokenEffect(current, {
          fetchImpl: options.fetchImpl,
          nowMs,
        });
        return saveExecutorGrant(refreshed, storage);
      }),
    );
  };

  return {
    storage,
    getValidGrantEffect,
    getValidGrant: (identity, callOptions) =>
      Effect.runPromise(getValidGrantEffect(identity, callOptions)),
    listGrants: () => loadExecutorGrants(storage),
    saveGrant: (grant) => saveExecutorGrant(grant, storage),
    removeGrant: (identity) => removeExecutorGrant(identity, storage),
  };
}

let defaultCoordinator: ExecutorAuthCoordinator | null = null;

export function getDefaultExecutorAuthCoordinator(): ExecutorAuthCoordinator {
  if (!defaultCoordinator) {
    defaultCoordinator = createExecutorAuthCoordinator();
  }
  return defaultCoordinator;
}

// ============================================================================
// High-Level End-to-End Executor OAuth Sign-In Helper
// ============================================================================

export interface AuthorizeExecutorServerOptions {
  readonly bridge: ExecutorOAuthSessionBridge;
  readonly clientId?: string | undefined;
  readonly clientName?: string | undefined;
  readonly callbackScheme?: string | undefined;
  readonly redirectUri?: string | undefined;
  readonly scope?: string | undefined;
  readonly storage?: ExecutorGrantStorage | undefined;
  readonly fetchImpl?: typeof globalThis.fetch | undefined;
  readonly nowMs?: (() => number) | undefined;
}

/**
 * Full Executor Cloud / Self-Host OAuth 2.1 flow:
 * 1. Validate server URL via `validateCandidateRouteUrl`
 * 2. Discover RFC 9728 + RFC 8414 metadata
 * 3. Perform RFC 7591 DCR (if `clientId` not pre-supplied)
 * 4. Generate RFC 7636 PKCE (`S256`) + CSRF state + RFC 8707 `resource`
 * 5. Launch native ASWebAuthenticationSession / Custom Tabs (`com.openagents.app`)
 * 6. Exchange code with `code_verifier` + `resource` and save isolated grant in Keychain
 */
export function authorizeExecutorServerEffect(
  serverUrl: string = DEFAULT_EXECUTOR_BASE_URL,
  options: AuthorizeExecutorServerOptions,
): Effect.Effect<ExecutorGrantRecord, ExecutorAuthError> {
  return Effect.gen(function* () {
    const discovery = yield* discoverExecutorOAuthEffect(serverUrl, {
      fetchImpl: options.fetchImpl,
    });
    const callbackScheme = options.callbackScheme ?? EXECUTOR_OAUTH_CALLBACK_SCHEME;
    const redirectUri = options.redirectUri ?? EXECUTOR_OAUTH_REDIRECT_URI;
    const scope =
      options.scope ??
      (discovery.scopesSupported.length > 0 ? discovery.scopesSupported.join(" ") : "openid profile offline_access");

    const clientId = options.clientId
      ? options.clientId
      : (yield* registerExecutorDcrClientEffect(discovery, {
          clientName: options.clientName,
          redirectUri,
          scope,
          fetchImpl: options.fetchImpl,
        })).clientId;

    const pkce = createPkcePair();
    const state = generateStateToken();
    const authorizeUrl = buildExecutorAuthorizeUrl({
      discovery,
      clientId,
      codeChallenge: pkce.codeChallenge,
      state,
      redirectUri,
      scope,
    });

    const callbackUrl = yield* Effect.tryPromise({
      try: () => options.bridge.startOAuthSession(authorizeUrl, callbackScheme),
      catch: (err) =>
        new ExecutorAuthError({
          code: "oauth_cancelled",
          message: err instanceof Error ? err.message : "OAuth session failed.",
        }),
    });

    const parsed = yield* parseExecutorOAuthCallbackUrl(callbackUrl, state, callbackScheme);
    const grant = yield* exchangeExecutorAuthorizationCodeEffect({
      discovery,
      clientId,
      code: parsed.code,
      codeVerifier: pkce.codeVerifier,
      redirectUri,
      fetchImpl: options.fetchImpl,
      nowMs: options.nowMs,
    });

    return saveExecutorGrant(grant, options.storage ?? createDefaultExecutorGrantStorage());
  });
}

export function authorizeExecutorServer(
  serverUrl: string = DEFAULT_EXECUTOR_BASE_URL,
  options: AuthorizeExecutorServerOptions,
): Promise<ExecutorGrantRecord> {
  return Effect.runPromise(authorizeExecutorServerEffect(serverUrl, options));
}
