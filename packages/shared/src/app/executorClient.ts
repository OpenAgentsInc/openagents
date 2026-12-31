import {
  getPlatformBridge,
  type PlatformBridge,
  resolveRuntimeFetch,
} from "@openagentsinc/app-contracts";
import { Data, Effect } from "effect";
import {
  type ExecutorAuthCoordinator,
  type ExecutorGrantRecord,
  type ExecutorOAuthDiscovery,
  discoverExecutorOAuthEffect,
} from "./executorAuth.ts";
import { validateCandidateRouteUrl } from "./hostSecurity.ts";

export const CUSTOM_MCP_SERVERS_STORAGE_KEY = "openagents.custom_mcp_servers.v1";

export class ExecutorClientError extends Data.TaggedError("ExecutorClientError")<{
  readonly code:
    | "invalid_url"
    | "origin_mismatch"
    | "ssrf_blocked"
    | "redirect_blocked"
    | "http_error"
    | "invalid_response"
    | "fetch_unavailable";
  readonly message: string;
  readonly status?: number | undefined;
}> {}

export interface ExecutorInventoryApp {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly iconName: string;
  readonly provider?: string | undefined;
  readonly hasUi: boolean;
  readonly connected: boolean;
  readonly toolCount: number;
  readonly orgId: string;
  readonly serverOrigin: string;
  readonly grantKey: string;
}

export interface ExecutorInventorySnapshot {
  readonly orgId: string;
  readonly serverOrigin: string;
  readonly fetchedAtMs: number;
  readonly apps: ReadonlyArray<ExecutorInventoryApp>;
}

export interface ExecutorPendingApproval {
  readonly id: string;
  readonly runId: string;
  readonly orgId: string;
  readonly serverOrigin: string;
  readonly appName: string;
  readonly toolName: string;
  readonly title: string;
  readonly providerIcon?: string | undefined;
  readonly args: Readonly<Record<string, unknown>>;
  readonly riskLevel: "low" | "medium" | "high";
  readonly status: "pending" | "approved" | "denied" | "expired";
  readonly createdAt?: string | undefined;
  readonly expiresAt?: string | undefined;
  readonly reviewUrl?: string | undefined;
}

export interface CustomMcpToolSummary {
  readonly name: string;
  readonly description?: string | undefined;
}

export interface CustomMcpServerRecord {
  readonly id: string;
  readonly url: string;
  readonly origin: string;
  readonly name: string;
  readonly description?: string | undefined;
  readonly requiresAuth: boolean;
  readonly oauthDiscovery?: ExecutorOAuthDiscovery | undefined;
  readonly tools: ReadonlyArray<CustomMcpToolSummary>;
  readonly addedAtMs: number;
  readonly updatedAtMs: number;
}

export interface CustomMcpProbeResult {
  readonly ok: boolean;
  readonly normalizedUrl: string;
  readonly origin: string;
  readonly serverName: string;
  readonly serverVersion?: string | undefined;
  readonly protocolVersion?: string | undefined;
  readonly requiresAuth: boolean;
  readonly oauthDiscovery?: ExecutorOAuthDiscovery | undefined;
  readonly tools: ReadonlyArray<CustomMcpToolSummary>;
  readonly error?: string | undefined;
  readonly detail?: string | undefined;
}

export interface CustomMcpStorage {
  getItem(key: string): string | undefined;
  setItem(key: string, value: string): void;
  deleteItem?(key: string): void;
}

// ============================================================================
// Exact-Origin Validation (NEVER `slice(2)` wildcard subdomain pinning!)
// ============================================================================

export type ExactOriginValidationResult =
  | { readonly ok: true; readonly url: string; readonly origin: string }
  | { readonly ok: false; readonly reason: "invalid_url" | "origin_mismatch"; readonly detail: string };

/**
 * Strictly pins an in-app browser launch URL to an exact origin allowlist.
 * Unlike Executor's broken `hostname.split(".").slice(2)` wildcard pinning (`EXE-D05`),
 * `https://evil.executor.sh` will NEVER match `https://api.executor.sh`.
 */
export function validateExactOriginLaunchUrl(
  candidateUrl: string,
  allowedOrigins: ReadonlyArray<string>,
): ExactOriginValidationResult {
  const checked = validateCandidateRouteUrl(candidateUrl);
  if (!checked.ok) {
    return {
      ok: false,
      reason: "invalid_url",
      detail: checked.detail,
    };
  }

  let parsedCandidate: URL;
  try {
    parsedCandidate = new URL(candidateUrl.trim());
  } catch {
    return {
      ok: false,
      reason: "invalid_url",
      detail: "Malformed launch URL.",
    };
  }

  const normalizedAllowed = new Set<string>();
  for (const allowed of allowedOrigins) {
    const allowedCheck = validateCandidateRouteUrl(allowed);
    if (allowedCheck.ok) {
      normalizedAllowed.add(allowedCheck.normalizedUrl);
    }
  }

  if (!normalizedAllowed.has(checked.normalizedUrl)) {
    return {
      ok: false,
      reason: "origin_mismatch",
      detail: `Origin '${checked.normalizedUrl}' is not in the exact allowed origin set.`,
    };
  }

  return {
    ok: true,
    url: parsedCandidate.toString(),
    origin: checked.normalizedUrl,
  };
}

// ============================================================================
// SSRF Guard for Custom Remote MCP Probes
// ============================================================================

function isLinkLocalOrMetadataHost(host: string): boolean {
  const lower = host.trim().toLowerCase();
  // Cloud metadata & unspecified IPv4 (`169.254.0.0/16`, `0.0.0.0/8`)
  if (lower.startsWith("169.254.") || lower.startsWith("0.")) return true;
  // Bracketed IPv6 unspecified, link-local (`fe80::/10`), ULA (`fc00::/7`), or IPv4-mapped metadata
  if (lower.startsWith("[") && lower.endsWith("]")) {
    const bare = lower.slice(1, -1);
    if (
      bare === "::" ||
      bare.startsWith("fe8") ||
      bare.startsWith("fe9") ||
      bare.startsWith("fea") ||
      bare.startsWith("feb") ||
      bare.startsWith("fc") ||
      bare.startsWith("fd") ||
      bare.includes("169.254.")
    ) {
      return true;
    }
  }
  if (lower === "metadata.google.internal" || lower === "metadata") return true;
  return false;
}

// ============================================================================
// Keychain CRUD for Custom Remote MCP Servers (`openagents.custom_mcp_servers.v1`)
// ============================================================================

function getNativeOABridge(): Pick<
  PlatformBridge,
  "getSecureItem" | "setSecureItem" | "deleteSecureItem"
> | null {
  return getPlatformBridge();
}

const fallbackMcpMemoryStore = new Map<string, string>();

export function createDefaultCustomMcpStorage(): CustomMcpStorage {
  return {
    getItem(key: string): string | undefined {
      const bridge = getNativeOABridge();
      if (bridge) {
        try {
          return bridge.getSecureItem(key);
        } catch {
          // Fall through.
        }
      }
      return fallbackMcpMemoryStore.get(key);
    },
    setItem(key: string, value: string): void {
      const bridge = getNativeOABridge();
      if (bridge) {
        try {
          bridge.setSecureItem(key, value);
          return;
        } catch {
          // Fall through.
        }
      }
      fallbackMcpMemoryStore.set(key, value);
    },
    deleteItem(key: string): void {
      const bridge = getNativeOABridge();
      if (bridge) {
        try {
          bridge.deleteSecureItem(key);
          return;
        } catch {
          // Fall through.
        }
      }
      fallbackMcpMemoryStore.delete(key);
    },
  };
}

export function createInMemoryCustomMcpStorage(): CustomMcpStorage & {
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

function isValidCustomMcpRecord(value: unknown): value is CustomMcpServerRecord {
  if (!value || typeof value !== "object") return false;
  const obj = value as Partial<CustomMcpServerRecord>;
  return (
    typeof obj.id === "string" &&
    obj.id.length > 0 &&
    typeof obj.url === "string" &&
    obj.url.length > 0 &&
    typeof obj.origin === "string" &&
    obj.origin.length > 0 &&
    typeof obj.name === "string" &&
    obj.name.length > 0 &&
    typeof obj.requiresAuth === "boolean" &&
    Array.isArray(obj.tools) &&
    typeof obj.addedAtMs === "number" &&
    typeof obj.updatedAtMs === "number"
  );
}

export function loadCustomMcpServers(
  storage: CustomMcpStorage = createDefaultCustomMcpStorage(),
): ReadonlyArray<CustomMcpServerRecord> {
  try {
    const raw = storage.getItem(CUSTOM_MCP_SERVERS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(isValidCustomMcpRecord)
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  } catch {
    return [];
  }
}

export function saveCustomMcpServer(
  input: {
    readonly id?: string | undefined;
    readonly url: string;
    readonly name: string;
    readonly description?: string | undefined;
    readonly requiresAuth?: boolean | undefined;
    readonly oauthDiscovery?: ExecutorOAuthDiscovery | undefined;
    readonly tools?: ReadonlyArray<CustomMcpToolSummary> | undefined;
  },
  storage: CustomMcpStorage = createDefaultCustomMcpStorage(),
  nowMs: () => number = Date.now,
): CustomMcpServerRecord {
  const checked = validateCandidateRouteUrl(input.url);
  if (!checked.ok) {
    throw new ExecutorClientError({
      code: "invalid_url",
      message: `Cannot save custom MCP server URL: ${checked.detail}`,
    });
  }
  if (isLinkLocalOrMetadataHost(checked.host)) {
    throw new ExecutorClientError({
      code: "ssrf_blocked",
      message: `Blocked link-local or metadata host '${checked.host}'.`,
    });
  }

  const normalizedFullUrl = new URL(input.url.trim()).toString().replace(/\/+$/, "");
  const existing = loadCustomMcpServers(storage);
  const now = nowMs();
  const prev = existing.find((item) => item.url === normalizedFullUrl || (input.id && item.id === input.id));
  const id =
    prev?.id ??
    input.id?.trim() ??
    `mcp_${checked.host.replace(/[^a-z0-9]+/gi, "_")}_${now.toString(36)}`;

  const record: CustomMcpServerRecord = {
    id,
    url: normalizedFullUrl,
    origin: checked.normalizedUrl,
    name: input.name.trim() || checked.host,
    description: input.description?.trim() || undefined,
    requiresAuth: input.requiresAuth === true,
    oauthDiscovery: input.oauthDiscovery,
    tools: input.tools ?? [],
    addedAtMs: prev?.addedAtMs ?? now,
    updatedAtMs: now,
  };

  const next = existing.filter((item) => item.id !== record.id && item.url !== record.url);
  next.unshift(record);
  storage.setItem(CUSTOM_MCP_SERVERS_STORAGE_KEY, JSON.stringify(next));
  return record;
}

export function removeCustomMcpServer(
  idOrUrl: string,
  storage: CustomMcpStorage = createDefaultCustomMcpStorage(),
): boolean {
  const target = idOrUrl.trim().replace(/\/+$/, "");
  if (!target) return false;
  const existing = loadCustomMcpServers(storage);
  const next = existing.filter((item) => item.id !== target && item.url !== target);
  if (next.length === existing.length) return false;
  storage.setItem(CUSTOM_MCP_SERVERS_STORAGE_KEY, JSON.stringify(next));
  return true;
}

// ============================================================================
// Effect-Backed Executor API Client
// ============================================================================

export interface ExecutorClientRequestOptions {
  readonly fetchImpl?: typeof globalThis.fetch | undefined;
  readonly coordinator?: ExecutorAuthCoordinator | undefined;
  readonly nowMs?: (() => number) | undefined;
}

function resolveBearerGrant(
  grant: ExecutorGrantRecord,
  options: ExecutorClientRequestOptions,
): Effect.Effect<ExecutorGrantRecord, ExecutorClientError> {
  if (!options.coordinator) {
    return Effect.succeed(grant);
  }
  return options.coordinator.getValidGrantEffect(grant).pipe(
    Effect.catch((err) =>
      Effect.fail(
        new ExecutorClientError({
          code: "http_error",
          message: err.message,
          status: err.status,
        }),
      ),
    ),
  );
}

function fetchExecutorJson(
  url: string,
  accessToken: string,
  fetchImpl?: typeof globalThis.fetch,
): Effect.Effect<unknown, ExecutorClientError> {
  const checked = validateCandidateRouteUrl(url);
  if (!checked.ok) {
    return Effect.fail(
      new ExecutorClientError({
        code: "invalid_url",
        message: checked.detail,
      }),
    );
  }
  const fetchFn = resolveRuntimeFetch(fetchImpl);
  if (typeof fetchFn !== "function") {
    return Effect.fail(
      new ExecutorClientError({
        code: "fetch_unavailable",
        message: "Runtime fetch implementation is unavailable.",
      }),
    );
  }

  return Effect.tryPromise({
    try: async () => {
      const response = await fetchFn(url, {
        method: "GET",
        redirect: "manual",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
      });
      if (response.status >= 300 && response.status < 400) {
        throw new ExecutorClientError({
          code: "redirect_blocked",
          message: `Blocked HTTP ${response.status} redirect from Executor API.`,
          status: response.status,
        });
      }
      if (!response.ok) {
        throw new ExecutorClientError({
          code: "http_error",
          message: `Executor API returned HTTP ${response.status}.`,
          status: response.status,
        });
      }
      const text = await response.text();
      if (!text.trim()) return {};
      return JSON.parse(text) as unknown;
    },
    catch: (err) => {
      if (err instanceof ExecutorClientError) return err;
      return new ExecutorClientError({
        code: "invalid_response",
        message: err instanceof Error ? err.message : "Failed to decode Executor API response.",
      });
    },
  });
}

function pickInventoryIcon(slug: string, provider?: string): string {
  const key = `${slug} ${provider ?? ""}`.toLowerCase();
  if (key.includes("github")) return "sourcecontrol.github";
  if (key.includes("linear")) return "sourcecontrol.tracker-linear";
  if (key.includes("gitlab")) return "sourcecontrol.gitlab";
  if (key.includes("jira")) return "sourcecontrol.tracker-jira";
  if (key.includes("slack") || key.includes("discord")) return "bubble.left.and.bubble.right";
  if (key.includes("gmail") || key.includes("mail")) return "envelope.badge";
  if (key.includes("calendar")) return "calendar.badge.clock";
  if (key.includes("stripe") || key.includes("finance")) return "chart.bar";
  if (key.includes("notion") || key.includes("docs")) return "doc.richtext";
  return "cable.connector";
}

function parseInventoryApps(
  payload: unknown,
  grant: ExecutorGrantRecord,
): ReadonlyArray<ExecutorInventoryApp> {
  const root = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null;
  const rawList = Array.isArray(payload)
    ? payload
    : Array.isArray(root?.apps)
      ? root.apps
      : Array.isArray(root?.sources)
        ? root.sources
        : Array.isArray(root?.items)
          ? root.items
          : [];

  const apps: ExecutorInventoryApp[] = [];
  for (const entry of rawList) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const id =
      (typeof obj.id === "string" && obj.id.trim()) ||
      (typeof obj.appId === "string" && obj.appId.trim()) ||
      (typeof obj.slug === "string" && obj.slug.trim()) ||
      "";
    if (!id) continue;
    const slug = (typeof obj.slug === "string" && obj.slug.trim()) || id;
    const name =
      (typeof obj.name === "string" && obj.name.trim()) ||
      (typeof obj.title === "string" && obj.title.trim()) ||
      slug;
    const description =
      (typeof obj.description === "string" && obj.description.trim()) ||
      `Executor app in ${grant.orgName ?? grant.orgId}.`;
    const provider = typeof obj.provider === "string" ? obj.provider.trim() : undefined;
    const toolsArr = Array.isArray(obj.tools) ? obj.tools : null;
    const toolCount =
      typeof obj.toolCount === "number" && Number.isFinite(obj.toolCount)
        ? obj.toolCount
        : toolsArr
          ? toolsArr.length
          : 0;
    const hasUi =
      obj.hasUi === true ||
      obj.has_ui === true ||
      obj.uiEnabled === true ||
      typeof obj.uiPath === "string" ||
      obj.ui !== false;
    const connected = obj.connected !== false && obj.enabled !== false;

    apps.push({
      id,
      slug,
      name,
      description,
      iconName: pickInventoryIcon(slug, provider),
      provider,
      hasUi,
      connected,
      toolCount,
      orgId: grant.orgId,
      serverOrigin: grant.serverOrigin,
      grantKey: grant.key,
    });
  }
  return apps;
}

/**
 * Hydrates connected Executor apps via `GET /api/organizations/:org/inventory`.
 * Strictly ZERO N+1 `/ui` fan-out — app UI launch URLs are fetched lazily on tap via `fetchExecutorAppUiUrl`.
 */
export function fetchExecutorInventoryEffect(
  grant: ExecutorGrantRecord,
  options: ExecutorClientRequestOptions = {},
): Effect.Effect<ExecutorInventorySnapshot, ExecutorClientError> {
  return Effect.gen(function* () {
    const activeGrant = yield* resolveBearerGrant(grant, options);
    const originCheck = validateCandidateRouteUrl(activeGrant.serverOrigin);
    if (!originCheck.ok) {
      return yield* Effect.fail(
        new ExecutorClientError({
          code: "invalid_url",
          message: originCheck.detail,
        }),
      );
    }
    const url = `${originCheck.normalizedUrl}/api/organizations/${encodeURIComponent(activeGrant.orgId)}/inventory`;
    const json = yield* fetchExecutorJson(url, activeGrant.accessToken, options.fetchImpl);
    const apps = parseInventoryApps(json, activeGrant);
    return {
      orgId: activeGrant.orgId,
      serverOrigin: originCheck.normalizedUrl,
      fetchedAtMs: (options.nowMs ?? Date.now)(),
      apps,
    };
  });
}

export function fetchExecutorInventory(
  grant: ExecutorGrantRecord,
  options: ExecutorClientRequestOptions = {},
): Promise<ExecutorInventorySnapshot> {
  return Effect.runPromise(fetchExecutorInventoryEffect(grant, options));
}

export interface FetchExecutorAppUiUrlOptions extends ExecutorClientRequestOptions {
  /**
   * Optional explicit additional exact origins permitted for this app's hosted UI
   * (e.g. a verified Tailnet or dedicated app host). Still validated with exact-origin matching —
   * NEVER wildcard `slice(2)` suffix matching!
   */
  readonly allowedOrigins?: ReadonlyArray<string> | undefined;
}

/**
 * Lazily fetches an Executor app's UI URL on tap (`GET /api/organizations/:org/apps/:appId/ui`)
 * and validates the returned URL with exact-origin pinning before opening in `SFSafariViewController` / Custom Tabs.
 */
export function fetchExecutorAppUiUrlEffect(
  grant: ExecutorGrantRecord,
  appId: string,
  options: FetchExecutorAppUiUrlOptions = {},
): Effect.Effect<string, ExecutorClientError> {
  return Effect.gen(function* () {
    const cleanAppId = appId.trim();
    if (!cleanAppId) {
      return yield* Effect.fail(
        new ExecutorClientError({
          code: "invalid_url",
          message: "App ID is required.",
        }),
      );
    }
    const activeGrant = yield* resolveBearerGrant(grant, options);
    const originCheck = validateCandidateRouteUrl(activeGrant.serverOrigin);
    if (!originCheck.ok) {
      return yield* Effect.fail(
        new ExecutorClientError({
          code: "invalid_url",
          message: originCheck.detail,
        }),
      );
    }

    const endpoint = `${originCheck.normalizedUrl}/api/organizations/${encodeURIComponent(activeGrant.orgId)}/apps/${encodeURIComponent(cleanAppId)}/ui`;
    const json = yield* fetchExecutorJson(endpoint, activeGrant.accessToken, options.fetchImpl);
    const obj = json && typeof json === "object" ? (json as Record<string, unknown>) : null;
    const candidateUrl =
      (typeof obj?.url === "string" && obj.url.trim()) ||
      (typeof obj?.uiUrl === "string" && obj.uiUrl.trim()) ||
      (typeof obj?.launchUrl === "string" && obj.launchUrl.trim()) ||
      "";

    if (!candidateUrl) {
      return yield* Effect.fail(
        new ExecutorClientError({
          code: "invalid_response",
          message: "Executor /ui endpoint did not return a launch URL.",
        }),
      );
    }

    const allowedOrigins = [originCheck.normalizedUrl, ...(options.allowedOrigins ?? [])];
    const verified = validateExactOriginLaunchUrl(candidateUrl, allowedOrigins);
    if (!verified.ok) {
      return yield* Effect.fail(
        new ExecutorClientError({
          code: verified.reason === "origin_mismatch" ? "origin_mismatch" : "invalid_url",
          message: verified.detail,
        }),
      );
    }

    return verified.url;
  });
}

export function fetchExecutorAppUiUrl(
  grant: ExecutorGrantRecord,
  appId: string,
  options: FetchExecutorAppUiUrlOptions = {},
): Promise<string> {
  return Effect.runPromise(fetchExecutorAppUiUrlEffect(grant, appId, options));
}

function normalizeRiskLevel(raw: unknown): "low" | "medium" | "high" {
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (s === "high" || s === "critical" || s === "destructive") return "high";
  if (s === "low" || s === "read" || s === "safe") return "low";
  return "medium";
}

function normalizeApprovalStatus(raw: unknown): "pending" | "approved" | "denied" | "expired" {
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (s === "approved" || s === "allowed") return "approved";
  if (s === "denied" || s === "rejected" || s === "declined") return "denied";
  if (s === "expired" || s === "timed_out") return "expired";
  return "pending";
}

function parsePendingApprovals(
  payload: unknown,
  grant: ExecutorGrantRecord,
  serverOrigin: string,
): ReadonlyArray<ExecutorPendingApproval> {
  const root = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null;
  const rawList = Array.isArray(payload)
    ? payload
    : Array.isArray(root?.runs)
      ? root.runs
      : Array.isArray(root?.scheduledRuns)
        ? root.scheduledRuns
        : Array.isArray(root?.approvals)
          ? root.approvals
          : Array.isArray(root?.items)
            ? root.items
            : [];

  const out: ExecutorPendingApproval[] = [];
  for (const entry of rawList) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const approvalObj =
      obj.approval && typeof obj.approval === "object"
        ? (obj.approval as Record<string, unknown>)
        : null;

    const runId =
      (typeof obj.runId === "string" && obj.runId.trim()) ||
      (typeof obj.id === "string" && obj.id.trim()) ||
      "";
    const id =
      (typeof approvalObj?.id === "string" && approvalObj.id.trim()) ||
      (typeof obj.approvalId === "string" && obj.approvalId.trim()) ||
      runId;
    if (!id) continue;

    const appName =
      (typeof obj.appName === "string" && obj.appName.trim()) ||
      (typeof obj.app === "string" && obj.app.trim()) ||
      (typeof approvalObj?.appName === "string" && approvalObj.appName.trim()) ||
      "Executor";
    const toolName =
      (typeof obj.toolName === "string" && obj.toolName.trim()) ||
      (typeof obj.operation === "string" && obj.operation.trim()) ||
      (typeof approvalObj?.toolName === "string" && approvalObj.toolName.trim()) ||
      "scheduled.run";
    const title =
      (typeof obj.title === "string" && obj.title.trim()) ||
      (typeof obj.summary === "string" && obj.summary.trim()) ||
      (typeof approvalObj?.title === "string" && approvalObj.title.trim()) ||
      `${appName} · ${toolName}`;

    const rawArgs =
      (obj.args && typeof obj.args === "object" && !Array.isArray(obj.args) ? obj.args : null) ??
      (obj.input && typeof obj.input === "object" && !Array.isArray(obj.input) ? obj.input : null) ??
      (approvalObj?.args && typeof approvalObj.args === "object" && !Array.isArray(approvalObj.args)
        ? approvalObj.args
        : null) ??
      {};

    const candidateReviewUrl =
      (typeof obj.approvalUrl === "string" && obj.approvalUrl.trim()) ||
      (typeof obj.reviewUrl === "string" && obj.reviewUrl.trim()) ||
      (typeof approvalObj?.url === "string" && approvalObj.url.trim()) ||
      undefined;

    // Only accept exact-origin review URLs to prevent cross-origin phishing redirects.
    let reviewUrl: string | undefined;
    if (candidateReviewUrl) {
      const checked = validateExactOriginLaunchUrl(candidateReviewUrl, [serverOrigin]);
      if (checked.ok) {
        reviewUrl = checked.url;
      }
    }

    const riskLevel = normalizeRiskLevel(obj.riskLevel ?? approvalObj?.riskLevel);
    const status = normalizeApprovalStatus(obj.status ?? approvalObj?.status);

    out.push({
      id,
      runId: runId || id,
      orgId: grant.orgId,
      serverOrigin,
      appName,
      toolName,
      title,
      providerIcon: pickInventoryIcon(appName, typeof obj.provider === "string" ? obj.provider : undefined),
      args: rawArgs as Readonly<Record<string, unknown>>,
      riskLevel,
      status,
      createdAt: typeof obj.createdAt === "string" ? obj.createdAt : undefined,
      expiresAt:
        typeof obj.expiresAt === "string"
          ? obj.expiresAt
          : typeof approvalObj?.expiresAt === "string"
            ? approvalObj.expiresAt
            : undefined,
      reviewUrl,
    });
  }
  return out;
}

/**
 * Fetches pending approvals from `GET /api/organizations/:org/scheduled-runs?pending=true`.
 */
export function fetchExecutorPendingApprovalsEffect(
  grant: ExecutorGrantRecord,
  options: ExecutorClientRequestOptions = {},
): Effect.Effect<ReadonlyArray<ExecutorPendingApproval>, ExecutorClientError> {
  return Effect.gen(function* () {
    const activeGrant = yield* resolveBearerGrant(grant, options);
    const originCheck = validateCandidateRouteUrl(activeGrant.serverOrigin);
    if (!originCheck.ok) {
      return yield* Effect.fail(
        new ExecutorClientError({
          code: "invalid_url",
          message: originCheck.detail,
        }),
      );
    }
    const url = `${originCheck.normalizedUrl}/api/organizations/${encodeURIComponent(activeGrant.orgId)}/scheduled-runs?pending=true`;
    const json = yield* fetchExecutorJson(url, activeGrant.accessToken, options.fetchImpl);
    return parsePendingApprovals(json, activeGrant, originCheck.normalizedUrl);
  });
}

export function fetchExecutorPendingApprovals(
  grant: ExecutorGrantRecord,
  options: ExecutorClientRequestOptions = {},
): Promise<ReadonlyArray<ExecutorPendingApproval>> {
  return Effect.runPromise(fetchExecutorPendingApprovalsEffect(grant, options));
}

// ============================================================================
// Custom Remote MCP Auto-Proxy Probe (`EXE-A15`)
// ============================================================================

export interface ProbeCustomMcpServerOptions {
  readonly fetchImpl?: typeof globalThis.fetch | undefined;
  readonly accessToken?: string | undefined;
}

/**
 * SSRF-safe Remote MCP server probe (`EXE-A15`):
 * 1. Validates URL through `validateCandidateRouteUrl` + blocks cloud metadata / link-local IPs.
 * 2. Sends all probes with `redirect: "manual"` and rejects HTTP 3xx redirects to prevent SSRF bypasses.
 * 3. Discovers RFC 9728 / RFC 8414 OAuth metadata when advertised.
 * 4. Sends MCP JSON-RPC `initialize` (and `tools/list` when unauthenticated or bearer token supplied).
 */
export function probeCustomMcpServerEffect(
  rawUrl: string,
  options: ProbeCustomMcpServerOptions = {},
): Effect.Effect<CustomMcpProbeResult, ExecutorClientError> {
  return Effect.gen(function* () {
    const checked = validateCandidateRouteUrl(rawUrl);
    if (!checked.ok) {
      return yield* Effect.fail(
        new ExecutorClientError({
          code: "invalid_url",
          message: checked.detail,
        }),
      );
    }
    if (isLinkLocalOrMetadataHost(checked.host)) {
      return yield* Effect.fail(
        new ExecutorClientError({
          code: "ssrf_blocked",
          message: `Blocked link-local or cloud metadata host '${checked.host}'.`,
        }),
      );
    }

    const fetchFn = resolveRuntimeFetch(options.fetchImpl);
    if (typeof fetchFn !== "function") {
      return yield* Effect.fail(
        new ExecutorClientError({
          code: "fetch_unavailable",
          message: "Runtime fetch implementation is unavailable.",
        }),
      );
    }

    const normalizedUrl = new URL(rawUrl.trim()).toString().replace(/\/+$/, "");
    const origin = checked.normalizedUrl;

    // Best-effort RFC 9728/8414 discovery (never fails the probe if server is unauthenticated MCP).
    const oauthDiscovery = yield* discoverExecutorOAuthEffect(origin, {
      fetchImpl: options.fetchImpl,
    }).pipe(Effect.option);

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };
    if (options.accessToken && options.accessToken.trim().length > 0) {
      headers.Authorization = `Bearer ${options.accessToken.trim()}`;
    }

    const initResponse = yield* Effect.tryPromise({
      try: async () => {
        const res = await fetchFn(normalizedUrl, {
          method: "POST",
          redirect: "manual",
          headers,
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2025-03-26",
              capabilities: {},
              clientInfo: { name: "OpenAgents Mobile", version: "1.0.0" },
            },
          }),
        });
        if (res.status >= 300 && res.status < 400) {
          throw new ExecutorClientError({
            code: "redirect_blocked",
            message: `Blocked HTTP ${res.status} redirect during MCP server probe.`,
            status: res.status,
          });
        }
        const wwwAuth = res.headers?.get("www-authenticate") ?? "";
        const mcpSessionId = res.headers?.get("mcp-session-id") ?? undefined;
        const text = await res.text();
        let json: unknown = null;
        if (text.trim().length > 0) {
          try {
            json = JSON.parse(text);
          } catch {
            json = null;
          }
        }
        return { status: res.status, ok: res.ok, wwwAuth, mcpSessionId, json };
      },
      catch: (err) => {
        if (err instanceof ExecutorClientError) return err;
        return new ExecutorClientError({
          code: "http_error",
          message: err instanceof Error ? err.message : "MCP probe network failure.",
        });
      },
    });

    const discoveryValue = oauthDiscovery._tag === "Some" ? oauthDiscovery.value : undefined;

    if (initResponse.status === 401 || initResponse.status === 403) {
      return {
        ok: true,
        normalizedUrl,
        origin,
        serverName: checked.host,
        requiresAuth: true,
        oauthDiscovery: discoveryValue,
        tools: [],
      };
    }

    if (!initResponse.ok) {
      return yield* Effect.fail(
        new ExecutorClientError({
          code: "http_error",
          message: `Remote MCP server returned HTTP ${initResponse.status}.`,
          status: initResponse.status,
        }),
      );
    }

    const initObj =
      initResponse.json && typeof initResponse.json === "object"
        ? (initResponse.json as Record<string, unknown>)
        : null;
    const initResult =
      initObj?.result && typeof initObj.result === "object"
        ? (initObj.result as Record<string, unknown>)
        : initObj;
    const serverInfo =
      initResult?.serverInfo && typeof initResult.serverInfo === "object"
        ? (initResult.serverInfo as Record<string, unknown>)
        : null;

    const serverName =
      (typeof serverInfo?.name === "string" && serverInfo.name.trim()) || checked.host;
    const serverVersion =
      typeof serverInfo?.version === "string" ? serverInfo.version.trim() : undefined;
    const protocolVersion =
      typeof initResult?.protocolVersion === "string"
        ? initResult.protocolVersion.trim()
        : undefined;

    // Best-effort `tools/list` probe (also strictly `redirect: "manual"`).
    const tools = yield* Effect.tryPromise({
      try: async (): Promise<ReadonlyArray<CustomMcpToolSummary>> => {
        const toolHeaders: Record<string, string> = { ...headers };
        if (initResponse.mcpSessionId) {
          toolHeaders["Mcp-Session-Id"] = initResponse.mcpSessionId;
        }
        const res = await fetchFn(normalizedUrl, {
          method: "POST",
          redirect: "manual",
          headers: toolHeaders,
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            method: "tools/list",
            params: {},
          }),
        });
        if (!res.ok || (res.status >= 300 && res.status < 400)) return [];
        const payload = (await res.json()) as Record<string, unknown>;
        const resultObj =
          payload.result && typeof payload.result === "object"
            ? (payload.result as Record<string, unknown>)
            : payload;
        const rawTools = Array.isArray(resultObj.tools) ? resultObj.tools : [];
        const parsedTools: CustomMcpToolSummary[] = [];
        for (const t of rawTools) {
          if (!t || typeof t !== "object") continue;
          const item = t as Record<string, unknown>;
          if (typeof item.name === "string" && item.name.trim().length > 0) {
            parsedTools.push({
              name: item.name.trim(),
              description: typeof item.description === "string" ? item.description.trim() : undefined,
            });
          }
        }
        return parsedTools;
      },
      catch: () => [] as ReadonlyArray<CustomMcpToolSummary>,
    }).pipe(Effect.catch(() => Effect.succeed([] as ReadonlyArray<CustomMcpToolSummary>)));

    return {
      ok: true,
      normalizedUrl,
      origin,
      serverName,
      serverVersion,
      protocolVersion,
      requiresAuth: Boolean(discoveryValue),
      oauthDiscovery: discoveryValue,
      tools,
    };
  });
}

export function probeCustomMcpServer(
  rawUrl: string,
  options: ProbeCustomMcpServerOptions = {},
): Promise<CustomMcpProbeResult> {
  return Effect.runPromise(probeCustomMcpServerEffect(rawUrl, options));
}
