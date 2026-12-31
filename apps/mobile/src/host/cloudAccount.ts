import { getPlatformBridge, resolveRuntimeFetch } from "@openagentsinc/app-contracts";

export const CLOUD_ACCOUNT_STORAGE_KEY = "openagents.cloud_account.v1";
export const ONBOARDING_STORAGE_KEY = "openagents.onboarding.v1";

export const OPENAGENTS_ORIGIN = "https://openagents.com";
export const OPENAGENTS_API_BASE = "https://openagents.com/api/v1";
export const OPENAGENTS_MOBILE_AUTH_START_PATH = "/api/auth/workos/oauth/start";
export const OPENAGENTS_MAGIC_START_PATH = "/api/auth/workos/magic/start";
export const OPENAGENTS_MAGIC_VERIFY_PATH = "/api/auth/workos/magic/verify";
export const OPENAGENTS_DEVICE_START_PATH = "/api/auth/device/start";
export const OPENAGENTS_DEVICE_POLL_PATH = "/api/auth/device/poll";
export const OPENAGENTS_AUTH_ME_PATH = "/api/auth/me";
export const OPENAGENTS_BILLING_URL = "https://openagents.com/billing";
export const DEFAULT_MOBILE_REDIRECT_URI = "openagents://auth/callback";

export type OpenAgentsPlanTier = "free" | "plus" | "super" | "ultra";

export type SsoProvider = "apple" | "google" | "github" | "openagents";

export type OnboardingRole =
  | "engineering"
  | "design"
  | "product"
  | "ops_finance"
  | "research"
  | "other";

export interface OpenAgentsCreditsBalance {
  readonly balanceUsdCents: number;
  readonly currency: "USD";
  readonly monthlyIncludedUsdCents?: number;
  readonly updatedAt: string;
}

export interface OpenAgentsUserProfile {
  readonly userId: string;
  readonly email: string;
  readonly displayName: string;
  readonly handle?: string;
  readonly avatarUrl?: string | null;
  readonly planTier: OpenAgentsPlanTier;
  readonly provider?: SsoProvider;
}

export interface CloudAccountSession {
  readonly accessToken: string;
  readonly refreshToken?: string;
  readonly expiresAt?: string;
  readonly profile: OpenAgentsUserProfile;
  readonly credits: OpenAgentsCreditsBalance;
  readonly localOnlyMode: boolean;
  readonly savedAt: string;
}

export interface OnboardingState {
  readonly completed: boolean;
  readonly skippedCloudForLocal: boolean;
  readonly role: OnboardingRole | null;
  readonly updatedAt: string;
}

export interface PlanTierMetadata {
  readonly tier: OpenAgentsPlanTier;
  readonly name: string;
  readonly badgeLabel: string;
  readonly monthlyPriceUsdCents: number;
  readonly starterCreditsUsdCents: number;
  readonly cloudAgentSlots: number;
  readonly summary: string;
}

export const PLAN_TIER_METADATA: Readonly<Record<OpenAgentsPlanTier, PlanTierMetadata>> = {
  free: {
    tier: "free",
    name: "Free",
    badgeLabel: "Free $0 + $5",
    monthlyPriceUsdCents: 0,
    starterCreditsUsdCents: 500,
    cloudAgentSlots: 0,
    summary: "Shared cloud tools + $5.00 starter credits",
  },
  plus: {
    tier: "plus",
    name: "Plus",
    badgeLabel: "Plus $20",
    monthlyPriceUsdCents: 2000,
    starterCreditsUsdCents: 0,
    cloudAgentSlots: 1,
    summary: "1 Cloud Agent (4 GB RAM / 25 GB disk)",
  },
  super: {
    tier: "super",
    name: "Super",
    badgeLabel: "Super $100",
    monthlyPriceUsdCents: 10000,
    starterCreditsUsdCents: 0,
    cloudAgentSlots: 2,
    summary: "2 Cloud Agents (4 GB RAM / 100 GB disk)",
  },
  ultra: {
    tier: "ultra",
    name: "Ultra",
    badgeLabel: "Ultra $200",
    monthlyPriceUsdCents: 20000,
    starterCreditsUsdCents: 0,
    cloudAgentSlots: 4,
    summary: "4 Cloud Agents (8 GB RAM / 100 GB disk)",
  },
};

export interface OnboardingRoleMetadata {
  readonly id: OnboardingRole;
  readonly label: string;
  readonly icon: string;
  readonly starterGreeting: string;
  readonly recommendedConnectors: ReadonlyArray<string>;
}

export const ONBOARDING_ROLE_METADATA: ReadonlyArray<OnboardingRoleMetadata> = [
  {
    id: "engineering",
    label: "Engineering",
    icon: "chevron.left.forwardslash.chevron.right",
    starterGreeting:
      "You work in engineering. What repo, PR, or build is taking up most of your time this week?",
    recommendedConnectors: ["GitHub", "Linear", "Slack", "Gmail"],
  },
  {
    id: "design",
    label: "Design",
    icon: "paintbrush",
    starterGreeting:
      "You work in design. Want help organizing critiques, specs, or design system feedback?",
    recommendedConnectors: ["Slack", "Notion", "Google Drive", "Linear"],
  },
  {
    id: "product",
    label: "Product",
    icon: "square.grid.2x2",
    starterGreeting:
      "You work in product. Which roadmap, launch checklist, or spec should we tackle first?",
    recommendedConnectors: ["Linear", "Notion", "Slack", "Google Calendar"],
  },
  {
    id: "ops_finance",
    label: "Ops & finance",
    icon: "chart.bar",
    starterGreeting:
      "You handle ops and finance. Which recurring workflows or reports should I automate?",
    recommendedConnectors: ["Gmail", "Google Calendar", "Google Drive", "Slack"],
  },
  {
    id: "research",
    label: "Research",
    icon: "flask",
    starterGreeting:
      "You work in research. What papers, experiments, or questions are you exploring today?",
    recommendedConnectors: ["GitHub", "Notion", "Google Drive", "Gmail"],
  },
  {
    id: "other",
    label: "Other",
    icon: "sparkles",
    starterGreeting:
      "Welcome to OpenAgents. What would you like your team of agents to handle first?",
    recommendedConnectors: ["Gmail", "Google Calendar", "Notion", "Slack"],
  },
];

export function getOnboardingRoleMeta(role: OnboardingRole | null | undefined): OnboardingRoleMetadata {
  const hit = ONBOARDING_ROLE_METADATA.find((item) => item.id === role);
  return hit ?? ONBOARDING_ROLE_METADATA[ONBOARDING_ROLE_METADATA.length - 1]!;
}

export function getPlanTierMeta(tier: OpenAgentsPlanTier | string | undefined): PlanTierMetadata {
  if (tier === "plus" || tier === "super" || tier === "ultra" || tier === "free") {
    return PLAN_TIER_METADATA[tier];
  }
  return PLAN_TIER_METADATA.free;
}

/**
 * Formats integer USD cents as a clean v1.0 USD credit display string (e.g. `500` -> `"$5.00"`).
 */
export function formatUsdCents(cents: number): string {
  if (!Number.isFinite(cents)) return "$0.00";
  const rounded = Math.round(cents);
  const negative = rounded < 0;
  const abs = Math.abs(rounded);
  const dollars = Math.floor(abs / 100);
  const remainder = abs % 100;
  const dollarText = dollars.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const centsText = remainder < 10 ? `0${remainder}` : `${remainder}`;
  return `${negative ? "-" : ""}$${dollarText}.${centsText}`;
}

export function usdMicrosToCents(micros: number): number {
  if (!Number.isFinite(micros)) return 0;
  return Math.round(micros / 10_000);
}

/**
 * Enforces strict OpenAgents origin routing.
 * All cloud traffic must route through `https://openagents.com` (or staging/local OpenAgents gateway).
 * Direct third-party vendor origins (e.g. generativelanguage.googleapis.com, Vertex, OpenAI) are rejected.
 */
export function resolveOpenAgentsOrigin(apiOrigin?: string): string {
  const candidate = (apiOrigin ?? OPENAGENTS_ORIGIN).trim().replace(/\/+$/, "");
  if (!candidate) return OPENAGENTS_ORIGIN;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(`Invalid OpenAgents API origin: ${candidate}`);
  }
  const hostname = parsed.hostname.toLowerCase();
  const isOfficialHttps =
    parsed.protocol === "https:" &&
    (hostname === "openagents.com" || hostname === "staging.openagents.com") &&
    parsed.port === "";
  const isLocalGateway =
    parsed.protocol === "http:" && (hostname === "localhost" || hostname === "127.0.0.1");

  if (!isOfficialHttps && !isLocalGateway) {
    throw new Error(
      `Blocked non-OpenAgents cloud origin "${parsed.origin}". Cloud calls must route through https://openagents.com/api/v1.`,
    );
  }
  return parsed.origin;
}

export function buildOpenAgentsApiUrl(path: string, apiOrigin?: string): string {
  const origin = resolveOpenAgentsOrigin(apiOrigin);
  const trimmed = path.trim();
  if (
    trimmed.startsWith("/api/v1/") ||
    trimmed.startsWith("/api/auth/") ||
    trimmed.startsWith("/api/credits/")
  ) {
    return `${origin}${trimmed}`;
  }
  const clean = trimmed.replace(/^\/+/, "");
  return `${origin}/api/v1/${clean}`;
}

function normalizePlanTier(raw: unknown): OpenAgentsPlanTier {
  const lower = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (lower === "plus" || lower === "super" || lower === "ultra" || lower === "free") {
    return lower;
  }
  return "free";
}

function normalizeSsoProvider(raw: unknown): SsoProvider | undefined {
  const lower = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (lower === "apple" || lower === "google" || lower === "github" || lower === "openagents") {
    return lower;
  }
  return undefined;
}

function normalizeOnboardingRole(raw: unknown): OnboardingRole | null {
  if (
    raw === "engineering" ||
    raw === "design" ||
    raw === "product" ||
    raw === "ops_finance" ||
    raw === "research" ||
    raw === "other"
  ) {
    return raw;
  }
  return null;
}

async function fetchJsonWithTimeout<T>(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<{ readonly status: number; readonly data: T | null }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Request timed out")), timeoutMs);
  });
  try {
    const res = await Promise.race([resolveRuntimeFetch()(url, init), timeoutPromise]);
    let data: T | null = null;
    try {
      const text = await res.text();
      if (text.trim().length > 0) {
        data = JSON.parse(text) as T;
      }
    } catch {
      data = null;
    }
    return { status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

export function loadCloudAccount(
  storage?: { readonly getSecureItem: (key: string) => string | undefined } | null,
): CloudAccountSession | null {
  try {
    const raw = (storage ?? getPlatformBridge())?.getSecureItem(CLOUD_ACCOUNT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CloudAccountSession>;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof parsed.accessToken !== "string" ||
      parsed.accessToken.trim().length === 0 ||
      !parsed.profile ||
      typeof parsed.profile.userId !== "string" ||
      typeof parsed.profile.email !== "string"
    ) {
      return null;
    }
    const rawBalance = parsed.credits?.balanceUsdCents;
    const balanceUsdCents =
      typeof rawBalance === "number" && Number.isFinite(rawBalance) ? Math.round(rawBalance) : 0;
    return {
      accessToken: parsed.accessToken.trim(),
      refreshToken:
        typeof parsed.refreshToken === "string" && parsed.refreshToken.trim().length > 0
          ? parsed.refreshToken.trim()
          : undefined,
      expiresAt: typeof parsed.expiresAt === "string" ? parsed.expiresAt : undefined,
      profile: {
        userId: parsed.profile.userId,
        email: parsed.profile.email,
        displayName:
          typeof parsed.profile.displayName === "string" && parsed.profile.displayName.trim().length > 0
            ? parsed.profile.displayName.trim()
            : parsed.profile.email,
        handle: typeof parsed.profile.handle === "string" ? parsed.profile.handle : undefined,
        avatarUrl: typeof parsed.profile.avatarUrl === "string" ? parsed.profile.avatarUrl : null,
        planTier: normalizePlanTier(parsed.profile.planTier),
        provider: normalizeSsoProvider(parsed.profile.provider),
      },
      credits: {
        balanceUsdCents,
        currency: "USD",
        monthlyIncludedUsdCents:
          typeof parsed.credits?.monthlyIncludedUsdCents === "number" &&
          Number.isFinite(parsed.credits.monthlyIncludedUsdCents)
            ? Math.round(parsed.credits.monthlyIncludedUsdCents)
            : undefined,
        updatedAt:
          typeof parsed.credits?.updatedAt === "string"
            ? parsed.credits.updatedAt
            : new Date().toISOString(),
      },
      localOnlyMode: parsed.localOnlyMode === true,
      savedAt: typeof parsed.savedAt === "string" ? parsed.savedAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function saveCloudAccount(session: CloudAccountSession): void {
  try {
    getPlatformBridge()?.setSecureItem(CLOUD_ACCOUNT_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // Ignore storage errors outside native runtime.
  }
}

export function setCloudLocalOnlyMode(localOnlyMode: boolean): CloudAccountSession | null {
  const existing = loadCloudAccount();
  if (!existing) return null;
  const next: CloudAccountSession = {
    ...existing,
    localOnlyMode,
    savedAt: new Date().toISOString(),
  };
  saveCloudAccount(next);
  return next;
}

export function signOutCloudAccount(): void {
  try {
    getPlatformBridge()?.deleteSecureItem(CLOUD_ACCOUNT_STORAGE_KEY);
  } catch {
    // Ignore storage errors outside native runtime.
  }
}

/**
 * Builds the live OpenAgents WorkOS OAuth authorization URL targeting
 * `https://openagents.com/api/auth/workos/oauth/start` (or `/api/auth/login`).
 */
export function buildSsoAuthorizeUrl(
  provider: SsoProvider,
  redirectUri: string = DEFAULT_MOBILE_REDIRECT_URI,
  options?: {
    readonly state?: string;
    readonly codeChallenge?: string;
    readonly apiOrigin?: string;
  },
): string {
  const origin = resolveOpenAgentsOrigin(options?.apiOrigin);
  const cleanRedirect = redirectUri.trim();
  if (!cleanRedirect) {
    throw new Error("Redirect URI is required for mobile SSO.");
  }
  try {
    new URL(cleanRedirect);
  } catch {
    throw new Error(`Invalid redirect URI: ${cleanRedirect}`);
  }
  if (provider === "openagents") {
    return `${origin}/api/auth/login`;
  }
  const workosProvider =
    provider === "google"
      ? "GoogleOAuth"
      : provider === "apple"
        ? "AppleOAuth"
        : "GitHubOAuth";
  const url = new URL(`${origin}${OPENAGENTS_MOBILE_AUTH_START_PATH}`);
  url.searchParams.set("provider", workosProvider);
  url.searchParams.set("next", "/");
  return url.toString();
}

export type ParsedSsoCallback =
  | {
      readonly ok: true;
      readonly code?: string;
      readonly accessToken?: string;
      readonly refreshToken?: string;
      readonly expiresAt?: string;
      readonly state?: string;
      readonly provider?: SsoProvider;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

export function parseSsoCallbackUrl(callbackUrl: string): ParsedSsoCallback {
  const trimmed = callbackUrl.trim();
  if (!trimmed) {
    return { ok: false, error: "Empty SSO callback URL." };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Malformed SSO callback URL." };
  }
  const hashParams = new URLSearchParams(parsed.hash.startsWith("#") ? parsed.hash.slice(1) : "");
  const getParam = (key: string): string | undefined => {
    const val = parsed.searchParams.get(key) ?? hashParams.get(key);
    return val && val.trim().length > 0 ? val.trim() : undefined;
  };

  const errCode = getParam("error");
  if (errCode) {
    const desc = getParam("error_description") ?? errCode;
    return { ok: false, error: desc };
  }

  const code = getParam("code");
  const accessToken = getParam("access_token") ?? getParam("token");
  if (!code && !accessToken) {
    return { ok: false, error: "SSO callback did not include an authorization code or access token." };
  }

  return {
    ok: true,
    code,
    accessToken,
    refreshToken: getParam("refresh_token"),
    expiresAt: getParam("expires_at"),
    state: getParam("state"),
    provider: normalizeSsoProvider(getParam("provider")),
  };
}

interface AccountApiPayload {
  readonly userId?: string;
  readonly id?: string;
  readonly email?: string;
  readonly displayName?: string;
  readonly name?: string;
  readonly handle?: string;
  readonly avatarUrl?: string | null;
  readonly planTier?: string;
  readonly plan?: string;
  readonly provider?: string;
  readonly balanceUsdCents?: number;
  readonly balanceUsdMicros?: number;
  readonly balanceUsd?: number;
  readonly monthlyIncludedUsdCents?: number;
  readonly updatedAt?: string;
  readonly authenticated?: boolean;
  readonly signedIn?: boolean;
  readonly principal?: {
    readonly accountId?: string;
    readonly workosUserId?: string;
    readonly email?: string;
    readonly label?: string;
    readonly authProvider?: string;
  } | null;
  readonly user?: {
    readonly id?: string;
    readonly userId?: string;
    readonly email?: string;
    readonly displayName?: string;
    readonly name?: string;
    readonly label?: string;
    readonly handle?: string;
    readonly avatarUrl?: string | null;
    readonly planTier?: string;
    readonly plan?: string;
    readonly provider?: string;
  };
  readonly credits?: {
    readonly balanceUsdCents?: number;
    readonly balanceUsdMicros?: number;
    readonly balanceUsd?: number;
    readonly monthlyIncludedUsdCents?: number;
    readonly updatedAt?: string;
  } | null;
  readonly error?: string;
  readonly message?: string;
}

function extractBalanceUsdCents(payload: AccountApiPayload): number {
  const c = payload.credits;
  if (typeof c?.balanceUsdCents === "number" && Number.isFinite(c.balanceUsdCents)) {
    return Math.round(c.balanceUsdCents);
  }
  if (typeof payload.balanceUsdCents === "number" && Number.isFinite(payload.balanceUsdCents)) {
    return Math.round(payload.balanceUsdCents);
  }
  if (typeof c?.balanceUsdMicros === "number" && Number.isFinite(c.balanceUsdMicros)) {
    return usdMicrosToCents(c.balanceUsdMicros);
  }
  if (typeof payload.balanceUsdMicros === "number" && Number.isFinite(payload.balanceUsdMicros)) {
    return usdMicrosToCents(payload.balanceUsdMicros);
  }
  if (typeof c?.balanceUsd === "number" && Number.isFinite(c.balanceUsd)) {
    return Math.round(c.balanceUsd * 100);
  }
  if (typeof payload.balanceUsd === "number" && Number.isFinite(payload.balanceUsd)) {
    return Math.round(payload.balanceUsd * 100);
  }
  return 0;
}

/**
 * Fetches the authenticated user's profile, plan tier, and live USD credit balance
 * from `GET https://openagents.com/api/auth/me`.
 */
export async function fetchAccountProfileAndCredits(
  accessToken: string,
  options?: { readonly apiOrigin?: string; readonly timeoutMs?: number },
): Promise<
  | {
      readonly ok: true;
      readonly profile: OpenAgentsUserProfile;
      readonly credits: OpenAgentsCreditsBalance;
    }
  | { readonly ok: false; readonly error: string; readonly status?: number }
> {
  const cleanToken = accessToken.trim();
  if (!cleanToken) {
    return { ok: false, error: "Access token is required." };
  }
  const url = buildOpenAgentsApiUrl(OPENAGENTS_AUTH_ME_PATH, options?.apiOrigin);
  try {
    const { status, data } = await fetchJsonWithTimeout<AccountApiPayload>(
      url,
      {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${cleanToken}`,
          "Cache-Control": "no-store",
        },
      },
      options?.timeoutMs ?? 8000,
    );
    if (status < 200 || status >= 300 || !data) {
      return {
        ok: false,
        status,
        error: data?.message ?? data?.error ?? `Account request failed (HTTP ${status})`,
      };
    }

    if (data.authenticated === false && !data.principal && !data.user) {
      return { ok: false, status: 401, error: "Session expired. Please log in again." };
    }

    const principal = data.principal;
    const userSrc = data.user ?? data;
    const email = (principal?.email ?? userSrc.email ?? data.email ?? "").trim();
    const userId = (
      principal?.accountId ??
      principal?.workosUserId ??
      userSrc.userId ??
      userSrc.id ??
      data.userId ??
      data.id ??
      email
    ).trim();
    if (!userId && !email) {
      return { ok: false, status, error: "Account response missing user identity." };
    }
    const displayName = (
      principal?.label ??
      userSrc.displayName ??
      userSrc.name ??
      (userSrc as { label?: string }).label ??
      data.displayName ??
      data.name ??
      email ??
      userId
    ).trim();
    const planTier = normalizePlanTier(userSrc.planTier ?? userSrc.plan ?? data.planTier ?? data.plan);
    const provider = normalizeSsoProvider(
      principal?.authProvider ?? userSrc.provider ?? data.provider,
    );

    const profile: OpenAgentsUserProfile = {
      userId: userId || email,
      email: email || `${userId}@openagents.com`,
      displayName: displayName || email || userId,
      handle: userSrc.handle ?? data.handle,
      avatarUrl: userSrc.avatarUrl ?? data.avatarUrl ?? null,
      planTier,
      provider,
    };

    const credits: OpenAgentsCreditsBalance = {
      balanceUsdCents: extractBalanceUsdCents(data),
      currency: "USD",
      monthlyIncludedUsdCents:
        typeof data.credits?.monthlyIncludedUsdCents === "number"
          ? Math.round(data.credits.monthlyIncludedUsdCents)
          : typeof data.monthlyIncludedUsdCents === "number"
            ? Math.round(data.monthlyIncludedUsdCents)
            : undefined,
      updatedAt: data.credits?.updatedAt ?? data.updatedAt ?? new Date().toISOString(),
    };

    return { ok: true, profile, credits };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Could not reach OpenAgents account service.",
    };
  }
}

/**
 * Starts native in-app WorkOS 6-digit email Magic Auth (`POST /api/auth/workos/magic/start`).
 */
export async function startMagicEmailAuth(
  email: string,
  options?: { readonly apiOrigin?: string; readonly timeoutMs?: number },
): Promise<
  | { readonly ok: true; readonly expiresInSec: number; readonly pending?: string }
  | { readonly ok: false; readonly error: string }
> {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return { ok: false, error: "Enter a valid email address." };
  }
  const url = buildOpenAgentsApiUrl(OPENAGENTS_MAGIC_START_PATH, options?.apiOrigin);
  try {
    const { status, data } = await fetchJsonWithTimeout<{
      readonly ok?: boolean;
      readonly expires_in?: number;
      readonly pending?: string;
      readonly error?: string;
      readonly detail?: string;
      readonly message?: string;
    }>(
      url,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ email: cleanEmail }),
      },
      options?.timeoutMs ?? 12000,
    );
    if (status < 200 || status >= 300 || !data?.ok) {
      return {
        ok: false,
        error: data?.detail ?? data?.message ?? data?.error ?? `Could not send code (HTTP ${status})`,
      };
    }
    return {
      ok: true,
      expiresInSec: typeof data.expires_in === "number" ? data.expires_in : 600,
      ...(typeof data.pending === "string" && data.pending ? { pending: data.pending } : {}),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Could not reach openagents.com.",
    };
  }
}

/**
 * Verifies a 6-digit WorkOS Magic Auth code (`POST /api/auth/workos/magic/verify`),
 * saves the minted access + refresh tokens in OS Keychain, and returns the live session.
 */
export async function verifyMagicEmailAuth(
  email: string,
  code: string,
  options?: { readonly apiOrigin?: string; readonly timeoutMs?: number },
): Promise<
  | { readonly ok: true; readonly session: CloudAccountSession }
  | { readonly ok: false; readonly error: string }
> {
  const cleanEmail = email.trim().toLowerCase();
  const digits = code.replace(/\D/g, "");
  if (!cleanEmail || digits.length !== 6) {
    return { ok: false, error: "Enter the 6-digit code from your email." };
  }
  const origin = resolveOpenAgentsOrigin(options?.apiOrigin);
  const url = buildOpenAgentsApiUrl(OPENAGENTS_MAGIC_VERIFY_PATH, origin);
  try {
    const { status, data } = await fetchJsonWithTimeout<{
      readonly ok?: boolean;
      readonly account?: string;
      readonly access_token?: string;
      readonly refresh_token?: string;
      readonly expires_in?: number;
      readonly usd_credits_micros?: number;
      readonly user?: {
        readonly id?: string;
        readonly email?: string;
        readonly label?: string;
      };
      readonly error?: string;
      readonly detail?: string;
      readonly message?: string;
    }>(
      url,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ email: cleanEmail, code: digits }),
      },
      options?.timeoutMs ?? 12000,
    );
    if (status < 200 || status >= 300 || !data?.ok || !data.access_token) {
      return {
        ok: false,
        error: data?.detail ?? data?.message ?? data?.error ?? `Verification failed (HTTP ${status})`,
      };
    }

    const expiresAt =
      typeof data.expires_in === "number"
        ? new Date(Date.now() + data.expires_in * 1000).toISOString()
        : undefined;
    const me = await fetchAccountProfileAndCredits(data.access_token, {
      apiOrigin: origin,
      timeoutMs: options?.timeoutMs,
    });
    const fallbackProfile: OpenAgentsUserProfile = {
      userId: data.account ?? data.user?.id ?? cleanEmail,
      email: data.user?.email ?? cleanEmail,
      displayName: data.user?.label ?? cleanEmail,
      planTier: "free",
      provider: "openagents",
    };
    const fallbackCredits: OpenAgentsCreditsBalance = {
      balanceUsdCents:
        typeof data.usd_credits_micros === "number" ? usdMicrosToCents(data.usd_credits_micros) : 0,
      currency: "USD",
      updatedAt: new Date().toISOString(),
    };

    const session: CloudAccountSession = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt,
      profile: me.ok ? me.profile : fallbackProfile,
      credits: me.ok ? me.credits : fallbackCredits,
      localOnlyMode: false,
      savedAt: new Date().toISOString(),
    };
    saveCloudAccount(session);
    return { ok: true, session };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Could not verify code with openagents.com.",
    };
  }
}

export interface BrowserDeviceAuthChallenge {
  readonly deviceCode: string;
  readonly userCode: string;
  readonly verificationUri: string;
  readonly verificationUriComplete: string;
  readonly intervalSec: number;
  readonly expiresInSec: number;
}

/**
 * Starts RFC 8628 browser-approved login (`POST /api/auth/device/start`) so users can
 * log in with Google, GitHub, Passkeys, or email on `openagents.com/activate` and return
 * to the app with zero custom URL scheme failures.
 */
export async function startBrowserDeviceAuth(
  options?: { readonly apiOrigin?: string; readonly timeoutMs?: number },
): Promise<
  | { readonly ok: true; readonly challenge: BrowserDeviceAuthChallenge }
  | { readonly ok: false; readonly error: string }
> {
  const url = buildOpenAgentsApiUrl(OPENAGENTS_DEVICE_START_PATH, options?.apiOrigin);
  try {
    const { status, data } = await fetchJsonWithTimeout<{
      readonly device_code?: string;
      readonly user_code?: string;
      readonly verification_uri?: string;
      readonly verification_uri_complete?: string;
      readonly interval?: number;
      readonly expires_in?: number;
      readonly error?: string;
      readonly detail?: string;
      readonly message?: string;
    }>(
      url,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          client_name: "OpenAgents Mobile",
          requested_scopes: ["mcp:read", "mcp:write"],
        }),
      },
      options?.timeoutMs ?? 10000,
    );
    if (status < 200 || status >= 300 || !data?.device_code || !data.user_code) {
      return {
        ok: false,
        error:
          data?.detail ?? data?.message ?? data?.error ?? `Could not start browser login (HTTP ${status})`,
      };
    }
    const verificationUri = data.verification_uri ?? `${OPENAGENTS_ORIGIN}/activate`;
    const verificationUriComplete =
      data.verification_uri_complete ??
      `${verificationUri}?code=${encodeURIComponent(data.user_code)}`;
    return {
      ok: true,
      challenge: {
        deviceCode: data.device_code,
        userCode: data.user_code,
        verificationUri,
        verificationUriComplete,
        intervalSec: typeof data.interval === "number" && data.interval >= 2 ? data.interval : 3,
        expiresInSec: typeof data.expires_in === "number" ? data.expires_in : 900,
      },
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Could not reach openagents.com.",
    };
  }
}

export type BrowserDevicePollResult =
  | { readonly status: "pending" }
  | { readonly status: "approved"; readonly session: CloudAccountSession }
  | { readonly status: "error"; readonly error: string };

/**
 * Polls `POST /api/auth/device/poll` once for approval of a browser device login.
 */
export async function pollBrowserDeviceAuth(
  deviceCode: string,
  options?: { readonly apiOrigin?: string; readonly timeoutMs?: number },
): Promise<BrowserDevicePollResult> {
  const origin = resolveOpenAgentsOrigin(options?.apiOrigin);
  const url = buildOpenAgentsApiUrl(OPENAGENTS_DEVICE_POLL_PATH, origin);
  try {
    const { status, data } = await fetchJsonWithTimeout<{
      readonly access_token?: string;
      readonly refresh_token?: string;
      readonly expires_in?: number;
      readonly account_id?: string;
      readonly error?: string;
      readonly error_description?: string;
      readonly detail?: string;
      readonly message?: string;
    }>(
      url,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ device_code: deviceCode }),
      },
      options?.timeoutMs ?? 8000,
    );

    if (status === 200 && data?.access_token) {
      const me = await fetchAccountProfileAndCredits(data.access_token, {
        apiOrigin: origin,
        timeoutMs: options?.timeoutMs,
      });
      const fallbackProfile: OpenAgentsUserProfile = {
        userId: data.account_id ?? "openagents_user",
        email: data.account_id ? `${data.account_id}@openagents.com` : "user@openagents.com",
        displayName: "OpenAgents Account",
        planTier: "free",
        provider: "openagents",
      };
      const session: CloudAccountSession = {
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        expiresAt:
          typeof data.expires_in === "number"
            ? new Date(Date.now() + data.expires_in * 1000).toISOString()
            : undefined,
        profile: me.ok ? me.profile : fallbackProfile,
        credits: me.ok
          ? me.credits
          : { balanceUsdCents: 0, currency: "USD", updatedAt: new Date().toISOString() },
        localOnlyMode: false,
        savedAt: new Date().toISOString(),
      };
      saveCloudAccount(session);
      return { status: "approved", session };
    }

    const code = (data?.error ?? "").toLowerCase();
    if (code === "authorization_pending" || code === "slow_down") {
      return { status: "pending" };
    }
    return {
      status: "error",
      error:
        data?.error_description ??
        data?.detail ??
        data?.message ??
        data?.error ??
        `Browser login failed (HTTP ${status})`,
    };
  } catch (err) {
    return {
      status: "error",
      error: err instanceof Error ? err.message : "Network error while checking approval.",
    };
  }
}

interface TokenExchangePayload {
  readonly accessToken?: string;
  readonly access_token?: string;
  readonly refreshToken?: string;
  readonly refresh_token?: string;
  readonly expiresAt?: string;
  readonly expires_at?: string;
  readonly provider?: string;
  readonly error?: string;
  readonly message?: string;
}

/**
 * Exchanges a mobile SSO callback URL (authorization code or token) for an authenticated
 * OpenAgents account session, hydrates profile + USD credits from `/api/v1/account`,
 * and saves the session securely into OS Keychain.
 */
export async function exchangeSsoCallback(
  callbackUrl: string,
  options?: {
    readonly expectedState?: string;
    readonly codeVerifier?: string;
    readonly redirectUri?: string;
    readonly apiOrigin?: string;
    readonly timeoutMs?: number;
  },
): Promise<
  | { readonly ok: true; readonly session: CloudAccountSession }
  | { readonly ok: false; readonly error: string }
> {
  // Enforce strict OpenAgents origin immediately before parsing/network I/O.
  const origin = resolveOpenAgentsOrigin(options?.apiOrigin);
  const parsed = parseSsoCallbackUrl(callbackUrl);
  if (!parsed.ok) {
    return parsed;
  }

  if (options?.expectedState && parsed.state !== options.expectedState) {
    return { ok: false, error: "SSO state verification failed." };
  }

  let accessToken = parsed.accessToken;
  let refreshToken = parsed.refreshToken;
  let expiresAt = parsed.expiresAt;
  let provider = parsed.provider;

  if (!accessToken && parsed.code) {
    const exchangeUrl = buildOpenAgentsApiUrl("/api/auth/workos/exchange", origin);
    try {
      const { status, data } = await fetchJsonWithTimeout<TokenExchangePayload>(
        exchangeUrl,
        {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            code: parsed.code,
            ...(options?.codeVerifier ? { code_verifier: options.codeVerifier } : {}),
          }),
        },
        options?.timeoutMs ?? 8000,
      );
      const token = (data?.accessToken ?? data?.access_token ?? "").trim();
      if (status < 200 || status >= 300 || !token) {
        return {
          ok: false,
          error: data?.message ?? data?.error ?? `Token exchange failed (HTTP ${status})`,
        };
      }
      accessToken = token;
      refreshToken = data?.refreshToken ?? data?.refresh_token ?? refreshToken;
      expiresAt = data?.expiresAt ?? data?.expires_at ?? expiresAt;
      provider = normalizeSsoProvider(data?.provider) ?? provider;
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Could not complete SSO token exchange.",
      };
    }
  }

  if (!accessToken) {
    return { ok: false, error: "Missing access token after SSO callback." };
  }

  const accountResult = await fetchAccountProfileAndCredits(accessToken, {
    apiOrigin: origin,
    timeoutMs: options?.timeoutMs,
  });
  if (!accountResult.ok) {
    return { ok: false, error: accountResult.error };
  }

  const existing = loadCloudAccount();
  const session: CloudAccountSession = {
    accessToken,
    refreshToken,
    expiresAt,
    profile: {
      ...accountResult.profile,
      provider: accountResult.profile.provider ?? provider,
    },
    credits: accountResult.credits,
    localOnlyMode: existing?.localOnlyMode ?? false,
    savedAt: new Date().toISOString(),
  };
  saveCloudAccount(session);
  return { ok: true, session };
}

export async function refreshSavedCloudAccount(
  options?: { readonly apiOrigin?: string; readonly timeoutMs?: number },
): Promise<
  | { readonly ok: true; readonly session: CloudAccountSession }
  | { readonly ok: false; readonly error: string }
> {
  const existing = loadCloudAccount();
  if (!existing) {
    return { ok: false, error: "No OpenAgents account is currently logged in." };
  }
  const fetched = await fetchAccountProfileAndCredits(existing.accessToken, options);
  if (!fetched.ok) {
    return { ok: false, error: fetched.error };
  }
  const updated: CloudAccountSession = {
    ...existing,
    profile: fetched.profile,
    credits: fetched.credits,
    savedAt: new Date().toISOString(),
  };
  saveCloudAccount(updated);
  return { ok: true, session: updated };
}

const DEFAULT_ONBOARDING_STATE: OnboardingState = {
  completed: false,
  skippedCloudForLocal: false,
  role: null,
  updatedAt: "",
};

function persistOnboardingState(state: OnboardingState): OnboardingState {
  try {
    getPlatformBridge()?.setSecureItem(ONBOARDING_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage errors outside native runtime.
  }
  return state;
}

export function loadOnboardingState(): OnboardingState {
  try {
    const raw = getPlatformBridge()?.getSecureItem(ONBOARDING_STORAGE_KEY);
    if (!raw) return DEFAULT_ONBOARDING_STATE;
    const parsed = JSON.parse(raw) as Partial<OnboardingState>;
    if (!parsed || typeof parsed !== "object") return DEFAULT_ONBOARDING_STATE;
    return {
      completed: parsed.completed === true,
      skippedCloudForLocal: parsed.skippedCloudForLocal === true,
      role: normalizeOnboardingRole(parsed.role),
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
    };
  } catch {
    return DEFAULT_ONBOARDING_STATE;
  }
}

export function saveOnboardingRole(role: OnboardingRole): OnboardingState {
  const current = loadOnboardingState();
  return persistOnboardingState({
    ...current,
    role,
    updatedAt: new Date().toISOString(),
  });
}

export function markOnboardingCompleted(role?: OnboardingRole): OnboardingState {
  const current = loadOnboardingState();
  return persistOnboardingState({
    completed: true,
    skippedCloudForLocal: false,
    role: role ?? current.role,
    updatedAt: new Date().toISOString(),
  });
}

/**
 * Skips cloud login completely for strictly local-only mode (paired desktop only).
 */
export function skipCloudForLocalMode(): OnboardingState {
  const current = loadOnboardingState();
  return persistOnboardingState({
    completed: true,
    skippedCloudForLocal: true,
    role: current.role,
    updatedAt: new Date().toISOString(),
  });
}
