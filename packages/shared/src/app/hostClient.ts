import {
  type CandidateRoute,
  getPlatformBridge,
  type PairedHostRecord,
  resolveRuntimeFetch,
  type RouteKind,
} from "@openagentsinc/app-contracts";
import { decodeEd25519PublicKey, pinHostPublicKey } from "./hostSecurity.ts";
import { parseRawSseEvents, type RawSseSessionEvent } from "./transcriptParser.ts";

export type { CandidateRoute, PairedHostRecord, RouteKind };

const LEGACY_HOST_STORAGE_KEY = "openagents.paired_host.v1";
const HOST_CATALOG_STORAGE_KEY = "openagents.host_catalog.v2";

/**
 * Generic loopback fallback probes (OpenAgents Desktop LocalBridge on :49377,
 * then standalone `psi service` daemon on :49375).
 * Real remote/LAN/Tailscale hosts are discovered dynamically via Bonjour `_psionic._tcp`,
 * Keychain multi-host catalog, QR pairing, or manual URL — zero hardcoded personal hostnames.
 */
export const DEFAULT_PROBE_URLS: ReadonlyArray<string> = [
  "http://127.0.0.1:49377",
  "http://127.0.0.1:49375",
];

export interface HostCatalog {
  readonly activeServerId: string | null;
  readonly hosts: ReadonlyArray<PairedHostRecord>;
}

export interface PromptImageAttachment {
  readonly name: string;
  readonly mimeType: string;
  readonly dataBase64: string;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
}

export interface HostHealth {
  readonly id: string;
  readonly version: string;
  readonly pid: number;
  readonly activeSessions: number;
  readonly totalSessions: number;
  readonly uptimeMs: number;
  readonly rttMs: number;
}

export interface RemoteSessionSummary {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly cwd: string;
  readonly agentId?: string | undefined;
  readonly model: string;
  readonly provider?: string | undefined;
  readonly baseUrl?: string | undefined;
  readonly permissionMode?: string | undefined;
  readonly reasoningEffort?: string | undefined;
  readonly turns: number;
  readonly updatedAt: string;
  readonly archived?: boolean | undefined;
  readonly totalInputTokens?: number | undefined;
  readonly totalOutputTokens?: number | undefined;
  readonly contextWindowTokens?: number | undefined;
  readonly availableModels?: ReadonlyArray<string> | undefined;
  readonly hasForegroundTask?: boolean | undefined;
  readonly runningTaskCount?: number | undefined;
}

export interface PsionicZeratulStackStatus {
  readonly s1ZealotReady: boolean;
  readonly s15DragoonReady: boolean;
  readonly s2Loaded: boolean;
  readonly s2Contested: boolean;
}

export interface PsionicSetupStatus {
  readonly configured: boolean;
  readonly activeMode: string;
  readonly pinnedProvider: string | null;
  readonly pinnedModel: string | null;
  readonly cloud?: {
    readonly signedIn: boolean;
    readonly email: string | null;
    readonly balanceUsdMicros: number | null;
  };
  readonly local?: {
    readonly hardwareTier?: string | undefined;
    readonly deviceSummary?: string | undefined;
    readonly installedPackIds?: ReadonlyArray<string> | undefined;
    readonly zeratulStack?: PsionicZeratulStackStatus | undefined;
  };
}

export interface PsionicProviderInfo {
  readonly id: string;
  readonly label: string;
  readonly kind: string;
  readonly recommended?: boolean | undefined;
  readonly configured: boolean;
  readonly defaultModel?: string | undefined;
  readonly models: ReadonlyArray<string>;
}

export interface PsionicPluginDescriptor {
  readonly pluginId: string;
  readonly name: string;
  readonly title: string;
  readonly category: "desktop-ui" | "core" | "installed" | string;
  readonly description: string;
  readonly trustTier: string;
  readonly defaultEnabled: boolean;
  readonly enabled: boolean;
  readonly startupEstimatedTokens: number;
}

export interface PsionicPluginSnapshot {
  readonly bareModelMode: boolean;
  readonly enabledPluginIds: ReadonlyArray<string>;
  readonly plugins: ReadonlyArray<PsionicPluginDescriptor>;
}

export interface PsionicDayToDayState {
  readonly enabled: boolean;
  readonly profile: "frugal" | "balanced" | "max_speed" | string;
  readonly budgetUsd: number;
  readonly escalateS2Threshold?: number | undefined;
  readonly companionsEnabled?: {
    readonly issueCloser: boolean;
    readonly chatForensics: boolean;
    readonly fleetOps: boolean;
  };
}

export interface PsionicSlashCommand {
  readonly id: string;
  readonly label: string;
  readonly usage: string;
  readonly description: string;
  readonly icon: string;
  readonly insertsWithSpace: boolean;
  readonly ownerPluginId: string | null;
  readonly action: string;
}

export interface PsionicSkillSummary {
  readonly name: string;
  readonly displayName?: string | undefined;
  readonly description: string;
  readonly skillPath: string;
  readonly scope: string;
  readonly source: string;
  readonly enabled: boolean;
}

export interface HostHarnessDescriptor {
  readonly id: string;
  readonly name: string;
  readonly installed: boolean;
  readonly ready: boolean;
  readonly version: string | null;
  readonly defaultModel: string | null;
  readonly models: ReadonlyArray<{ readonly id: string; readonly label: string }>;
  readonly supportsEffort: boolean;
  readonly statusDetail: string;
}

export interface PsionicHostCapabilities {
  readonly isPsionicCode: boolean;
  readonly hostKind?: string | undefined;
  readonly agents?: ReadonlyArray<HostHarnessDescriptor> | undefined;
  readonly setup: PsionicSetupStatus | null;
  readonly providers: ReadonlyArray<PsionicProviderInfo>;
  readonly plugins: PsionicPluginSnapshot | null;
  readonly daytoday: PsionicDayToDayState | null;
  readonly commands: ReadonlyArray<PsionicSlashCommand>;
  readonly skills: ReadonlyArray<PsionicSkillSummary>;
  readonly availableModels: ReadonlyArray<string>;
}

/**
 * Filters out automated E2E, benchmark, temp-directory, and archived sessions so
 * throwaway test runs never clutter the user's conversation feed.
 */
export function isVisibleUserSession(session: RemoteSessionSummary): boolean {
  if (session.archived) return false;
  const cwd = (session.cwd ?? "").toLowerCase();
  if (
    cwd.startsWith("/tmp") ||
    cwd.includes("/var/folders/") ||
    cwd.includes("-e2e") ||
    cwd.includes("e2e-") ||
    cwd.includes("throwaway") ||
    cwd.includes("daytoday-bench") ||
    cwd.includes("oa-tbench-")
  ) {
    return false;
  }
  const title = (session.title ?? "").trim().toLowerCase();
  if (
    title === "warm probe" ||
    title === "interrupt test" ||
    title === "sim probe" ||
    title.startsWith("[e2e]") ||
    title.startsWith("e2e:")
  ) {
    return false;
  }
  return true;
}

export interface TailnetStatusResponse {
  readonly ok: boolean;
  readonly hostId: string;
  readonly hostName: string;
  readonly version: string;
  readonly candidateUrls: ReadonlyArray<CandidateRoute>;
  readonly tailnetUrls: ReadonlyArray<string>;
  readonly tailnetAdmitted: boolean;
  readonly refused?: string | undefined;
}

export interface AutoConnectResult {
  readonly ok: boolean;
  readonly host?: PairedHostRecord | undefined;
  readonly health?: HostHealth | undefined;
  readonly discoveredHost?: {
    readonly hostName: string;
    readonly url: string;
    readonly version: string;
    readonly refused?: string | undefined;
  };
  readonly error?: string | undefined;
}

function normalizeUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

export function classifyRouteKind(url: string): RouteKind {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host === "127.0.0.1" || host === "localhost" || host === "::1") return "loopback";
    if (host.startsWith("100.") || host.endsWith(".ts.net")) return "tailscale";
    if (
      host.startsWith("192.168.") ||
      host.startsWith("10.") ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host.endsWith(".local")
    ) {
      return "lan";
    }
    return "public";
  } catch {
    return "public";
  }
}

function routePriority(kind: RouteKind): number {
  switch (kind) {
    case "loopback":
      return 0;
    case "lan":
      return 1;
    case "tailscale":
      return 2;
    case "public":
      return 3;
  }
}

async function fetchJsonWithTimeout<T>(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<{ readonly status: number; readonly data: T | null; readonly rttMs: number }> {
  const start = Date.now();
  const timeoutPromise = new Promise<never>((_, reject) => {
    setTimeout(() => reject(new Error("timeout")), timeoutMs);
  });
  const res = await Promise.race([resolveRuntimeFetch()(url, init), timeoutPromise]);
  const rttMs = Math.max(1, Date.now() - start);
  let data: T | null = null;
  try {
    const text = await res.text();
    if (text.trim().length > 0) {
      data = JSON.parse(text) as T;
    }
  } catch {
    data = null;
  }
  return { status: res.status, data, rttMs };
}

async function fetchTextWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<{ readonly status: number; readonly text: string; readonly rttMs: number }> {
  const start = Date.now();
  const timeoutPromise = new Promise<never>((_, reject) => {
    setTimeout(() => reject(new Error("timeout")), timeoutMs);
  });
  const res = await Promise.race([resolveRuntimeFetch()(url, init), timeoutPromise]);
  const rttMs = Math.max(1, Date.now() - start);
  const text = await res.text();
  return { status: res.status, text, rttMs };
}

export function loadHostCatalog(): HostCatalog {
  try {
    const rawV2 = getPlatformBridge()?.getSecureItem(HOST_CATALOG_STORAGE_KEY);
    if (rawV2) {
      const parsed = JSON.parse(rawV2) as Partial<HostCatalog>;
      if (Array.isArray(parsed.hosts)) {
        const valid = parsed.hosts.filter(
          (h): h is PairedHostRecord =>
            Boolean(h && h.serverId && h.sessionToken && h.activeUrl),
        );
        return {
          activeServerId: parsed.activeServerId ?? valid[0]?.serverId ?? null,
          hosts: valid,
        };
      }
    }
    // Seamless migration from single-host v1 Keychain entry.
    const rawV1 = getPlatformBridge()?.getSecureItem(LEGACY_HOST_STORAGE_KEY);
    if (rawV1) {
      const parsed = JSON.parse(rawV1) as Partial<PairedHostRecord>;
      if (parsed.serverId && parsed.sessionToken && parsed.activeUrl) {
        const migrated: HostCatalog = {
          activeServerId: parsed.serverId,
          hosts: [parsed as PairedHostRecord],
        };
        saveHostCatalog(migrated);
        return migrated;
      }
    }
  } catch {
    // Ignore storage errors outside native runtime.
  }
  return { activeServerId: null, hosts: [] };
}

export function saveHostCatalog(catalog: HostCatalog): void {
  try {
    getPlatformBridge()?.setSecureItem(HOST_CATALOG_STORAGE_KEY, JSON.stringify(catalog));
  } catch {
    // Ignore.
  }
}

export function loadSavedHost(serverId?: string): PairedHostRecord | null {
  const catalog = loadHostCatalog();
  if (catalog.hosts.length === 0) return null;
  const targetId = serverId ?? catalog.activeServerId;
  return catalog.hosts.find((h) => h.serverId === targetId) ?? catalog.hosts[0] ?? null;
}

export function savePairedHost(host: PairedHostRecord): void {
  const catalog = loadHostCatalog();
  const others = catalog.hosts.filter((h) => h.serverId !== host.serverId);
  const next: HostCatalog = {
    activeServerId: host.serverId,
    hosts: [host, ...others],
  };
  saveHostCatalog(next);
}

export function removeHostFromCatalog(serverId: string): HostCatalog {
  const catalog = loadHostCatalog();
  const remaining = catalog.hosts.filter((h) => h.serverId !== serverId);
  const next: HostCatalog = {
    activeServerId:
      catalog.activeServerId === serverId
        ? (remaining[0]?.serverId ?? null)
        : catalog.activeServerId,
    hosts: remaining,
  };
  saveHostCatalog(next);
  if (remaining.length === 0) {
    try {
      getPlatformBridge()?.deleteSecureItem(LEGACY_HOST_STORAGE_KEY);
    } catch {
      // Ignore.
    }
  }
  return next;
}

export function clearSavedHost(): void {
  const active = loadSavedHost();
  if (active) {
    removeHostFromCatalog(active.serverId);
  }
}

/**
 * Parses QR code strings from OpenAgents Desktop (`:49377`), `psi pair` (`:49375`), or manual links:
 * - `openagents://pair?url=https://...&urls=http://...,https://...&code=ABC123&pubkey=...&serverId=...`
 * - `{"url":"http://...","urls":["..."],"code":"ABC123","pubkey":"..."}`
 * - `http://host:49377 ABC123` or plain `http://host:49377`
 */
export function parsePairingQrPayload(raw: string): {
  readonly url: string;
  readonly urls?: ReadonlyArray<string> | undefined;
  readonly code: string;
  readonly hostPublicKey?: string | undefined;
  readonly serverId?: string | undefined;
} | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const dedupeUrls = (primary: string, extras: ReadonlyArray<string>): ReadonlyArray<string> => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const candidate of [primary, ...extras]) {
      const clean = normalizeUrl(candidate);
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      out.push(clean);
    }
    return out;
  };

  if (trimmed.startsWith("{")) {
    try {
      const obj = JSON.parse(trimmed) as {
        url?: string | undefined;
        urls?: ReadonlyArray<string> | undefined;
        host?: string | undefined;
        code?: string | undefined;
        pubkey?: string | undefined;
        hostPublicKey?: string | undefined;
        serverId?: string | undefined;
      };
      const rawExtras = Array.isArray(obj.urls) ? obj.urls.filter((u): u is string => typeof u === "string") : [];
      const url = normalizeUrl(obj.url ?? obj.host ?? rawExtras[0] ?? "");
      if (url) {
        const allUrls = dedupeUrls(url, rawExtras);
        const hostPublicKey = (obj.hostPublicKey ?? obj.pubkey ?? "").trim() || undefined;
        const serverId = (obj.serverId ?? "").trim() || undefined;
        return {
          url,
          ...(allUrls.length > 1 ? { urls: allUrls } : {}),
          code: (obj.code ?? "").trim(),
          ...(hostPublicKey ? { hostPublicKey } : {}),
          ...(serverId ? { serverId } : {}),
        };
      }
    } catch {
      // fall through
    }
  }
  if (/^[a-z]+:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === "openagents:" || parsed.protocol === "psionic:") {
        const urlsParam = (parsed.searchParams.get("urls") ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        const u = normalizeUrl(
          parsed.searchParams.get("url") ?? parsed.searchParams.get("host") ?? urlsParam[0] ?? "",
        );
        const c = (parsed.searchParams.get("code") ?? "").trim();
        const hostPublicKey =
          (parsed.searchParams.get("pubkey") ?? parsed.searchParams.get("hostPublicKey") ?? "").trim() ||
          undefined;
        const serverId = (parsed.searchParams.get("serverId") ?? "").trim() || undefined;
        if (u) {
          const allUrls = dedupeUrls(u, urlsParam);
          return {
            url: u,
            ...(allUrls.length > 1 ? { urls: allUrls } : {}),
            code: c,
            ...(hostPublicKey ? { hostPublicKey } : {}),
            ...(serverId ? { serverId } : {}),
          };
        }
      } else if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        const c = (parsed.searchParams.get("code") ?? "").trim();
        const cleanBase = `${parsed.protocol}//${parsed.host}`;
        return { url: cleanBase, code: c };
      }
    } catch {
      // fall through
    }
  }
  const parts = trimmed.split(/\s+/);
  if (parts.length >= 1) {
    const url = normalizeUrl(parts[0] ?? "");
    if (url) return { url, code: (parts[1] ?? "").trim() };
  }
  return null;
}

export async function probeTailnetStatus(
  baseUrl: string,
  timeoutMs = 2200,
): Promise<(TailnetStatusResponse & { readonly url: string; readonly rttMs: number }) | null> {
  const clean = normalizeUrl(baseUrl);
  if (!clean) return null;
  try {
    const { status, data, rttMs } = await fetchJsonWithTimeout<TailnetStatusResponse>(
      `${clean}/auth/tailnet-status`,
      {
        method: "GET",
        headers: { Accept: "application/json", "Cache-Control": "no-store" },
      },
      timeoutMs,
    );
    if (status === 200 && data && data.ok) {
      return { ...data, url: clean, rttMs };
    }
    return null;
  } catch {
    return null;
  }
}

interface PairRedeemApiResponse {
  readonly ok: boolean;
  readonly serverId?: string | undefined;
  readonly hostName?: string | undefined;
  readonly version?: string | undefined;
  readonly deviceId?: string | undefined;
  readonly sessionToken?: string | undefined;
  readonly expiresAt?: string | undefined;
  readonly hostPublicKey?: string | undefined;
  readonly fingerprint?: string | undefined;
  readonly candidateUrls?: ReadonlyArray<CandidateRoute> | undefined;
  readonly message?: string | undefined;
}

export async function tryTailnetAutoPair(baseUrl: string): Promise<PairedHostRecord | null> {
  const clean = normalizeUrl(baseUrl);
  if (!clean) return null;
  let deviceName = "OpenAgents Mobile";
  try {
    deviceName = getPlatformBridge()?.deviceName() || deviceName;
  } catch {
    // fallback
  }
  try {
    const { status, data } = await fetchJsonWithTimeout<PairRedeemApiResponse>(
      `${clean}/auth/tailnet-pair`,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ deviceName }),
      },
      4000,
    );
    if (status === 200 && data?.ok && data.sessionToken && data.serverId) {
      if (data.hostPublicKey) {
        pinHostPublicKey(data.serverId, data.hostPublicKey);
      }
      const record: PairedHostRecord = {
        serverId: data.serverId,
        hostName: data.hostName ?? "Mac",
        version: data.version ?? "0.7.0",
        activeUrl: clean,
        activeKind: classifyRouteKind(clean),
        sessionToken: data.sessionToken,
        deviceId: data.deviceId ?? "",
        expiresAt: data.expiresAt ?? "",
        candidateUrls: data.candidateUrls ?? [{ kind: classifyRouteKind(clean), url: clean }],
      };
      savePairedHost(record);
      return record;
    }
    return null;
  } catch {
    return null;
  }
}

function sameEd25519PublicKey(a: string, b: string): boolean {
  const bytesA = decodeEd25519PublicKey(a);
  const bytesB = decodeEd25519PublicKey(b);
  if (!bytesA || !bytesB || bytesA.length !== bytesB.length) return false;
  let diff = 0;
  for (let i = 0; i < bytesA.length; i++) {
    diff |= bytesA[i]! ^ bytesB[i]!;
  }
  return diff === 0;
}

export async function redeemPairingCode(
  baseUrlOrUrls: string | ReadonlyArray<string>,
  code: string,
  expectedHostPublicKey?: string,
): Promise<{ readonly ok: true; readonly host: PairedHostRecord } | { readonly ok: false; readonly error: string }> {
  const rawList = Array.isArray(baseUrlOrUrls) ? baseUrlOrUrls : [baseUrlOrUrls];
  const targets: string[] = [];
  const seenTargets = new Set<string>();
  for (const raw of rawList) {
    const clean = normalizeUrl(raw);
    if (!clean || seenTargets.has(clean)) continue;
    seenTargets.add(clean);
    targets.push(clean);
  }
  const cleanCode = code.trim();
  if (targets.length === 0 || !cleanCode) {
    return { ok: false, error: "Host URL and pairing code are required." };
  }
  let deviceName = "OpenAgents Mobile";
  try {
    deviceName = getPlatformBridge()?.deviceName() || deviceName;
  } catch {
    // fallback
  }

  let lastError = `Could not reach ${targets[0]}`;
  for (const clean of targets) {
    try {
      const { status, data } = await fetchJsonWithTimeout<PairRedeemApiResponse>(
        `${clean}/api/pair/redeem`,
        {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ code: cleanCode, deviceName }),
        },
        5000,
      );
      if (status === 200 && data?.ok && data.sessionToken && data.serverId) {
        const expectedKey = expectedHostPublicKey?.trim();
        const returnedKey = data.hostPublicKey?.trim();
        if (expectedKey && returnedKey && !sameEd25519PublicKey(expectedKey, returnedKey)) {
          return {
            ok: false,
            error: "Host Ed25519 public key did not match the pairing QR/URI.",
          };
        }
        const keyToPin = expectedKey || returnedKey;
        if (keyToPin) {
          const pinResult = pinHostPublicKey(data.serverId, keyToPin);
          if (!pinResult.ok && pinResult.reason === "pin_conflict") {
            return {
              ok: false,
              error: "Host identity key changed for this server ID. Disconnect or re-trust before pairing.",
            };
          }
        }
        const mergedRoutes: CandidateRoute[] = [];
        const seenRoutes = new Set<string>();
        const addRoute = (url: string, kind?: RouteKind) => {
          const norm = normalizeUrl(url);
          if (!norm || seenRoutes.has(norm)) return;
          seenRoutes.add(norm);
          mergedRoutes.push({ kind: kind ?? classifyRouteKind(norm), url: norm });
        };
        addRoute(clean);
        for (const r of data.candidateUrls ?? []) {
          addRoute(r.url, r.kind);
        }
        for (const t of targets) {
          addRoute(t);
        }
        const record: PairedHostRecord = {
          serverId: data.serverId,
          hostName: data.hostName ?? "Mac",
          version: data.version ?? "0.7.0",
          activeUrl: clean,
          activeKind: classifyRouteKind(clean),
          sessionToken: data.sessionToken,
          deviceId: data.deviceId ?? "",
          expiresAt: data.expiresAt ?? "",
          candidateUrls: mergedRoutes,
        };
        savePairedHost(record);
        return { ok: true, host: record };
      }
      // Definitive auth/code error from a reachable bridge — stop immediately.
      if (status >= 400 && status < 500) {
        return { ok: false, error: data?.message ?? `Pairing failed (HTTP ${status})` };
      }
      lastError = data?.message ?? `Pairing failed (HTTP ${status})`;
    } catch {
      lastError = `Could not reach ${clean}`;
    }
  }
  return { ok: false, error: lastError };
}

export async function fetchHostHealth(
  host: PairedHostRecord,
  overrideUrl?: string,
): Promise<HostHealth | null> {
  const target = normalizeUrl(overrideUrl ?? host.activeUrl);
  try {
    const { status, data, rttMs } = await fetchJsonWithTimeout<Omit<HostHealth, "rttMs">>(
      `${target}/api/health`,
      {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${host.sessionToken}`,
        },
      },
      5500,
    );
    if (status === 200 && data && data.id) {
      return { ...data, rttMs };
    }
    return null;
  } catch {
    return null;
  }
}

export async function fetchHostSessions(
  host: PairedHostRecord,
  limit = 10,
): Promise<ReadonlyArray<RemoteSessionSummary>> {
  try {
    const { status, data } = await fetchJsonWithTimeout<{
      readonly sessions?: ReadonlyArray<RemoteSessionSummary> | undefined;
    }>(
      `${normalizeUrl(host.activeUrl)}/api/session?limit=${limit}`,
      {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${host.sessionToken}`,
        },
      },
      4000,
    );
    if (status === 200 && Array.isArray(data?.sessions)) {
      const sorted = data.sessions.filter(isVisibleUserSession).sort((a, b) => {
        const ta = Date.parse(a.updatedAt ?? "") || 0;
        const tb = Date.parse(b.updatedAt ?? "") || 0;
        return tb - ta;
      });
      return sorted.slice(0, limit);
    }
    return [];
  } catch {
    return [];
  }
}

export async function fetchSessionLogEvents(
  host: PairedHostRecord,
  sessionId: string,
  afterSeq = 0,
): Promise<{
  readonly ok: boolean;
  readonly events: ReadonlyArray<RawSseSessionEvent>;
  readonly error?: string | undefined;
}> {
  const query = afterSeq > 0 ? `?after=${afterSeq}` : "";
  const url = `${normalizeUrl(host.activeUrl)}/api/session/${encodeURIComponent(sessionId)}/log${query}`;
  try {
    const { status, text } = await fetchTextWithTimeout(
      url,
      {
        method: "GET",
        headers: {
          Accept: "text/event-stream",
          Authorization: `Bearer ${host.sessionToken}`,
          "Cache-Control": "no-store",
        },
      },
      10000,
    );
    if (status !== 200) {
      return { ok: false, events: [], error: `Session log returned HTTP ${status}` };
    }
    return { ok: true, events: parseRawSseEvents(text) };
  } catch (err) {
    return {
      ok: false,
      events: [],
      error: err instanceof Error ? err.message : "Failed to load session transcript",
    };
  }
}

export async function sendSessionPrompt(
  host: PairedHostRecord,
  sessionId: string,
  prompt: string,
  delivery: "prompt" | "steer" = "prompt",
  images?: ReadonlyArray<PromptImageAttachment>,
  opts?: {
    readonly agentId?: string | undefined;
    readonly model?: string | undefined;
    readonly effort?: string | undefined;
  },
): Promise<{
  readonly ok: boolean;
  readonly turnNumber?: number | undefined;
  readonly startSeq?: number | undefined;
  readonly error?: string | undefined;
}> {
  const url = `${normalizeUrl(host.activeUrl)}/api/session/${encodeURIComponent(sessionId)}/prompt`;
  try {
    const { status, data } = await fetchJsonWithTimeout<{
      readonly accepted?: boolean | undefined;
      readonly turnNumber?: number | undefined;
      readonly startSeq?: number | undefined;
      readonly message?: string | undefined;
      readonly error?: string | undefined;
    }>(
      url,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${host.sessionToken}`,
        },
        body: JSON.stringify({
          prompt,
          delivery,
          ...(opts?.agentId ? { agentId: opts.agentId } : {}),
          ...(opts?.model ? { model: opts.model } : {}),
          ...(opts?.effort ? { effort: opts.effort } : {}),
          ...(images && images.length > 0
            ? {
                images: images.map((img) => ({
                  name: img.name,
                  mimeType: img.mimeType,
                  dataBase64: img.dataBase64,
                })),
              }
            : {}),
        }),
      },
      15000,
    );
    if (status >= 200 && status < 300) {
      return { ok: true, turnNumber: data?.turnNumber, startSeq: data?.startSeq };
    }
    return {
      ok: false,
      error: data?.message ?? data?.error ?? `Prompt rejected (HTTP ${status})`,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Could not send message",
    };
  }
}

export async function abortSessionTurn(
  host: PairedHostRecord,
  sessionId: string,
  stopSession = false,
): Promise<{ readonly ok: boolean; readonly interrupted: boolean }> {
  const url = `${normalizeUrl(host.activeUrl)}/api/session/${encodeURIComponent(sessionId)}/abort`;
  try {
    const { status, data } = await fetchJsonWithTimeout<{
      readonly interrupted?: boolean | undefined;
    }>(
      url,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${host.sessionToken}`,
        },
        body: JSON.stringify({
          reason: "Stopped from OpenAgents Mobile",
          stopSession,
        }),
      },
      8000,
    );
    return { ok: status >= 200 && status < 300, interrupted: Boolean(data?.interrupted) };
  } catch {
    return { ok: false, interrupted: false };
  }
}

export async function settleSessionApproval(
  host: PairedHostRecord,
  sessionId: string,
  approvalId: string,
  decision: "allow" | "allow-session" | "deny",
): Promise<boolean> {
  const url = `${normalizeUrl(host.activeUrl)}/api/session/${encodeURIComponent(sessionId)}/approval/${encodeURIComponent(approvalId)}`;
  try {
    const { status } = await fetchJsonWithTimeout<unknown>(
      url,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${host.sessionToken}`,
        },
        body: JSON.stringify({ decision }),
      },
      6000,
    );
    return status >= 200 && status < 300;
  } catch {
    return false;
  }
}

export async function deleteHostSession(
  host: PairedHostRecord,
  sessionId: string,
): Promise<boolean> {
  const base = normalizeUrl(host.activeUrl);
  const encoded = encodeURIComponent(sessionId);
  try {
    // Archive in catalog AND remove from live daemon host so it stays gone.
    await fetchJsonWithTimeout<unknown>(
      `${base}/api/session/${encoded}/archive`,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${host.sessionToken}`,
        },
        body: JSON.stringify({ archived: true }),
      },
      5000,
    ).catch(() => null);

    const { status } = await fetchJsonWithTimeout<unknown>(
      `${base}/api/session/${encoded}`,
      {
        method: "DELETE",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${host.sessionToken}`,
        },
      },
      6000,
    );
    return status >= 200 && status < 300;
  } catch {
    return false;
  }
}

export async function createHostSession(
  host: PairedHostRecord,
  opts?: {
    readonly title?: string | undefined;
    readonly cwd?: string | undefined;
    readonly agentId?: string | undefined;
    readonly model?: string | undefined;
    readonly permissionMode?: string | undefined;
    readonly reasoningEffort?: string | undefined;
    readonly executionStrategy?: "kv-append" | "zeratul-crafted" | undefined;
  },
): Promise<
  | { readonly ok: true; readonly session: RemoteSessionSummary }
  | { readonly ok: false; readonly error: string }
> {
  const url = `${normalizeUrl(host.activeUrl)}/api/session`;
  try {
    const { status, data } = await fetchJsonWithTimeout<
      Partial<RemoteSessionSummary> & {
        readonly session?: RemoteSessionSummary | undefined;
        readonly message?: string | undefined;
        readonly error?: string | undefined;
      }
    >(
      url,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${host.sessionToken}`,
        },
        body: JSON.stringify({
          ...(opts?.title ? { title: opts.title } : {}),
          ...(opts?.cwd ? { cwd: opts.cwd } : {}),
          ...(opts?.agentId ? { agentId: opts.agentId } : {}),
          ...(opts?.model ? { model: opts.model } : {}),
          permissionMode: opts?.permissionMode ?? "bypassPermissions",
          ...(opts?.reasoningEffort ? { reasoningEffort: opts.reasoningEffort } : {}),
          ...(opts?.executionStrategy ? { executionStrategy: opts.executionStrategy } : {}),
        }),
      },
      35000,
    );
    if (status >= 200 && status < 300 && data) {
      if (data.session && data.session.id) {
        return { ok: true, session: data.session };
      }
      if (data.id) {
        return {
          ok: true,
          session: {
            id: data.id,
            title: data.title ?? opts?.title ?? "New Chat",
            status: data.status ?? "idle",
            cwd: data.cwd ?? opts?.cwd ?? "~",
            ...(data.agentId ?? opts?.agentId ? { agentId: data.agentId ?? opts?.agentId } : {}),
            model: data.model ?? opts?.model ?? "psionic/zeratul",
            provider: data.provider,
            baseUrl: data.baseUrl,
            permissionMode: data.permissionMode ?? opts?.permissionMode ?? "bypassPermissions",
            reasoningEffort: data.reasoningEffort ?? opts?.reasoningEffort ?? "auto",
            turns: typeof data.turns === "number" ? data.turns : 0,
            updatedAt: data.updatedAt ?? new Date().toISOString(),
            totalInputTokens: data.totalInputTokens,
            totalOutputTokens: data.totalOutputTokens,
            contextWindowTokens: data.contextWindowTokens,
            availableModels: data.availableModels,
          },
        };
      }
    }
    return {
      ok: false,
      error: data?.message ?? data?.error ?? `Could not create chat (HTTP ${status})`,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Could not create chat",
    };
  }
}

export async function configureHostSession(
  host: PairedHostRecord,
  sessionId: string,
  patch: {
    readonly agentId?: string | undefined;
    readonly model?: string | undefined;
    readonly permissionMode?: string | undefined;
    readonly reasoningEffort?: string | undefined;
    readonly executionStrategy?: "kv-append" | "zeratul-crafted" | undefined;
    readonly title?: string | undefined;
  },
): Promise<
  | { readonly ok: true; readonly session: RemoteSessionSummary }
  | { readonly ok: false; readonly error: string }
> {
  const url = `${normalizeUrl(host.activeUrl)}/api/session/${encodeURIComponent(sessionId)}/config`;
  try {
    const { status, data } = await fetchJsonWithTimeout<
      Partial<RemoteSessionSummary> & {
        readonly session?: RemoteSessionSummary | undefined;
        readonly message?: string | undefined;
        readonly error?: string | undefined;
      }
    >(
      url,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${host.sessionToken}`,
        },
        body: JSON.stringify(patch),
      },
      12000,
    );
    if (status >= 200 && status < 300 && data) {
      if (data.session?.id) return { ok: true, session: data.session };
      if (data.id) {
        return {
          ok: true,
          session: {
            id: data.id,
            title: data.title ?? "Chat",
            status: data.status ?? "idle",
            cwd: data.cwd ?? "~",
            ...(data.agentId ?? patch.agentId ? { agentId: data.agentId ?? patch.agentId } : {}),
            model: data.model ?? patch.model ?? "psionic/zeratul",
            provider: data.provider,
            baseUrl: data.baseUrl,
            permissionMode: data.permissionMode ?? patch.permissionMode,
            reasoningEffort: data.reasoningEffort ?? patch.reasoningEffort,
            turns: typeof data.turns === "number" ? data.turns : 0,
            updatedAt: data.updatedAt ?? new Date().toISOString(),
            totalInputTokens: data.totalInputTokens,
            totalOutputTokens: data.totalOutputTokens,
            contextWindowTokens: data.contextWindowTokens,
            availableModels: data.availableModels,
          },
        };
      }
    }
    return {
      ok: false,
      error: data?.message ?? data?.error ?? `Could not update session config (HTTP ${status})`,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Could not update session config",
    };
  }
}

export async function executeHostSessionCommand(
  host: PairedHostRecord,
  sessionId: string,
  command: string,
  args?: Record<string, unknown>,
): Promise<{ readonly ok: boolean; readonly output: string; readonly session?: RemoteSessionSummary }> {
  const url = `${normalizeUrl(host.activeUrl)}/api/session/${encodeURIComponent(sessionId)}/command`;
  try {
    const { status, data } = await fetchJsonWithTimeout<{
      readonly ok?: boolean | undefined;
      readonly output?: string | undefined;
      readonly message?: string | undefined;
      readonly session?: RemoteSessionSummary | undefined;
    }>(
      url,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${host.sessionToken}`,
        },
        body: JSON.stringify({ command, ...(args ? { args } : {}) }),
      },
      25000,
    );
    if (status >= 200 && status < 300 && data) {
      return {
        ok: data.ok !== false,
        output: data.output ?? data.message ?? "Done.",
        ...(data.session !== undefined ? { session: data.session } : {}),
      };
    }
    return { ok: false, output: data?.message ?? `Command failed (HTTP ${status})` };
  } catch (err) {
    return { ok: false, output: err instanceof Error ? err.message : "Command failed" };
  }
}

export async function rewindHostSession(
  host: PairedHostRecord,
  sessionId: string,
  turns = 1,
  mode: "conversation" | "code" | "both" = "conversation",
): Promise<{ readonly ok: boolean; readonly message: string; readonly session?: RemoteSessionSummary }> {
  const url = `${normalizeUrl(host.activeUrl)}/api/session/${encodeURIComponent(sessionId)}/rewind`;
  try {
    const { status, data } = await fetchJsonWithTimeout<{
      readonly ok?: boolean | undefined;
      readonly message?: string | undefined;
      readonly session?: RemoteSessionSummary | undefined;
    }>(
      url,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${host.sessionToken}`,
        },
        body: JSON.stringify({ turns, mode }),
      },
      12000,
    );
    if (status >= 200 && status < 300 && data) {
      return {
        ok: data.ok !== false,
        message: data.message ?? "Rewound turn.",
        ...(data.session !== undefined ? { session: data.session } : {}),
      };
    }
    return { ok: false, message: data?.message ?? `Rewind failed (HTTP ${status})` };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "Rewind failed" };
  }
}

function buildAvailableModelsList(
  setup: PsionicSetupStatus | null,
  providers: ReadonlyArray<PsionicProviderInfo>,
  sessionModels?: ReadonlyArray<string>,
  agents?: ReadonlyArray<HostHarnessDescriptor>,
  capModels?: ReadonlyArray<{ readonly id?: string | undefined }>,
): ReadonlyArray<string> {
  const set = new Set<string>();
  const readyAgents = (agents ?? []).filter((a) => a.ready);
  for (const agent of readyAgents) {
    if (agent.defaultModel) set.add(agent.defaultModel);
  }
  for (const agent of readyAgents) {
    for (const m of agent.models ?? []) {
      if (m.id) set.add(m.id);
    }
  }
  for (const m of capModels ?? []) {
    if (typeof m?.id === "string" && m.id.trim().length > 0) {
      set.add(m.id.trim());
    }
  }
  if (setup?.pinnedModel) set.add(setup.pinnedModel);
  for (const p of providers) {
    if (p.defaultModel) set.add(p.defaultModel);
    for (const m of p.models ?? []) {
      if (m) set.add(m);
    }
  }
  if (setup?.local?.hardwareTier === "pq4a-ready") {
    set.add("local/pq4a");
  }
  for (const pack of setup?.local?.installedPackIds ?? []) {
    if (pack === "muse-glimmer-1.5") set.add("local/muse-glimmer-1.5");
  }
  for (const m of sessionModels ?? []) {
    if (m) set.add(m);
  }
  if (set.size === 0) {
    set.add("psionic/zeratul");
    set.add("local/pq4a");
  }
  return Array.from(set);
}

interface DesktopCapabilitiesPayload {
  readonly ok?: boolean | undefined;
  readonly hostKind?: string | undefined;
  readonly defaultModel?: string | undefined;
  readonly models?: ReadonlyArray<{
    readonly id?: string | undefined;
    readonly label?: string | undefined;
    readonly provider?: string | undefined;
  }> | undefined;
  readonly agents?: ReadonlyArray<HostHarnessDescriptor> | undefined;
}

function normalizeHostHarnessDescriptors(
  raw: ReadonlyArray<HostHarnessDescriptor> | undefined,
): ReadonlyArray<HostHarnessDescriptor> {
  if (!Array.isArray(raw)) return [];
  const out: HostHarnessDescriptor[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry.id !== "string" || entry.id.trim().length === 0) continue;
    const id = entry.id.trim();
    const rawModels: ReadonlyArray<{ readonly id?: string; readonly label?: string }> =
      Array.isArray(entry.models) ? entry.models : [];
    const models = rawModels
      .filter(
        (m): m is { readonly id: string; readonly label?: string } =>
          Boolean(m && typeof m.id === "string" && m.id.trim().length > 0),
      )
      .map((m) => ({
        id: m.id.trim(),
        label: typeof m.label === "string" && m.label.trim() ? m.label.trim() : m.id.trim(),
      }));
    out.push({
      id,
      name: typeof entry.name === "string" && entry.name.trim() ? entry.name.trim() : id,
      installed: Boolean(entry.installed),
      ready: Boolean(entry.ready),
      version: typeof entry.version === "string" ? entry.version : null,
      defaultModel:
        typeof entry.defaultModel === "string" && entry.defaultModel.trim()
          ? entry.defaultModel.trim()
          : null,
      models,
      supportsEffort: Boolean(entry.supportsEffort),
      statusDetail: typeof entry.statusDetail === "string" ? entry.statusDetail : "",
    });
  }
  return out;
}

export async function fetchPsionicHostCapabilities(
  host: PairedHostRecord,
): Promise<PsionicHostCapabilities> {
  const base = normalizeUrl(host.activeUrl);
  const headers = {
    Accept: "application/json",
    Authorization: `Bearer ${host.sessionToken}`,
  };

  const [capRes, setupRes, providersRes, pluginsRes, daytodayRes, commandsRes, skillsRes] =
    await Promise.all([
      fetchJsonWithTimeout<DesktopCapabilitiesPayload>(
        `${base}/api/capabilities`,
        { headers },
        4000,
      ).catch(() => ({ status: 0, data: null })),
      fetchJsonWithTimeout<PsionicSetupStatus>(`${base}/api/setup/status`, { headers }, 4000).catch(
        () => ({ status: 0, data: null }),
      ),
      fetchJsonWithTimeout<{ readonly providers?: ReadonlyArray<PsionicProviderInfo> }>(
        `${base}/api/auth/providers`,
        { headers },
        4000,
      ).catch(() => ({ status: 0, data: null })),
      fetchJsonWithTimeout<PsionicPluginSnapshot>(`${base}/api/plugins`, { headers }, 4000).catch(
        () => ({ status: 0, data: null }),
      ),
      fetchJsonWithTimeout<PsionicDayToDayState>(
        `${base}/api/plugins/daytoday`,
        { headers },
        4000,
      ).catch(() => ({ status: 0, data: null })),
      fetchJsonWithTimeout<{ readonly commands?: ReadonlyArray<PsionicSlashCommand> }>(
        `${base}/api/commands`,
        { headers },
        4000,
      ).catch(() => ({ status: 0, data: null })),
      fetchJsonWithTimeout<{ readonly skills?: ReadonlyArray<PsionicSkillSummary> }>(
        `${base}/api/skills/list`,
        { headers },
        4500,
      ).catch(() => ({ status: 0, data: null })),
    ]);

  const capData = capRes.status === 200 ? capRes.data : null;
  const hostKind =
    typeof capData?.hostKind === "string" && capData.hostKind.trim().length > 0
      ? capData.hostKind.trim()
      : undefined;
  const agents = normalizeHostHarnessDescriptors(capData?.agents);

  const setup = setupRes.status === 200 ? setupRes.data : null;
  const providers =
    providersRes.status === 200 && Array.isArray(providersRes.data?.providers)
      ? providersRes.data.providers
      : [];
  const plugins = pluginsRes.status === 200 ? pluginsRes.data : null;
  const daytoday = daytodayRes.status === 200 ? daytodayRes.data : null;
  const commands =
    commandsRes.status === 200 && Array.isArray(commandsRes.data?.commands)
      ? commandsRes.data.commands
      : [];
  const skills =
    skillsRes.status === 200 && Array.isArray(skillsRes.data?.skills) ? skillsRes.data.skills : [];

  const isPsionicCode = Boolean(setup || plugins || daytoday || providers.length > 0);
  return {
    isPsionicCode,
    ...(hostKind ? { hostKind } : {}),
    ...(agents.length > 0 ? { agents } : {}),
    setup,
    providers,
    plugins,
    daytoday,
    commands,
    skills,
    availableModels: buildAvailableModelsList(
      setup,
      providers,
      undefined,
      agents,
      capData?.models,
    ),
  };
}

export async function togglePsionicPlugin(
  host: PairedHostRecord,
  pluginId: string,
  enabled: boolean,
): Promise<PsionicPluginSnapshot | null> {
  const url = `${normalizeUrl(host.activeUrl)}/api/plugins/toggle`;
  try {
    const { status, data } = await fetchJsonWithTimeout<PsionicPluginSnapshot>(
      url,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${host.sessionToken}`,
        },
        body: JSON.stringify({ pluginId, enabled }),
      },
      6000,
    );
    return status === 200 && data ? data : null;
  } catch {
    return null;
  }
}

export async function bulkPsionicPlugins(
  host: PairedHostRecord,
  action: "disable-all" | "reset-defaults",
): Promise<PsionicPluginSnapshot | null> {
  const url = `${normalizeUrl(host.activeUrl)}/api/plugins/${action}`;
  try {
    const { status, data } = await fetchJsonWithTimeout<PsionicPluginSnapshot>(
      url,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${host.sessionToken}`,
        },
        body: "{}",
      },
      6000,
    );
    return status === 200 && data ? data : null;
  } catch {
    return null;
  }
}

export async function updatePsionicDayToDay(
  host: PairedHostRecord,
  patch: {
    readonly enabled?: boolean | undefined;
    readonly profile?: "frugal" | "balanced" | "max_speed" | undefined;
    readonly budgetUsd?: number | undefined;
    readonly enableCompanions?: boolean | undefined;
  },
): Promise<{ readonly daytoday: PsionicDayToDayState; readonly snapshot?: PsionicPluginSnapshot } | null> {
  const url = `${normalizeUrl(host.activeUrl)}/api/plugins/daytoday`;
  try {
    const { status, data } = await fetchJsonWithTimeout<
      PsionicDayToDayState & { readonly snapshot?: PsionicPluginSnapshot }
    >(
      url,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${host.sessionToken}`,
        },
        body: JSON.stringify(patch),
      },
      6000,
    );
    if (status === 200 && data) {
      return {
        daytoday: data,
        ...(data.snapshot !== undefined ? { snapshot: data.snapshot } : {}),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export async function setPsionicSkillEnabled(
  host: PairedHostRecord,
  skillName: string,
  enabled: boolean,
  scope: "user" | "project" | "local" = "user",
): Promise<boolean> {
  const url = `${normalizeUrl(host.activeUrl)}/api/skills/config/write`;
  try {
    const { status } = await fetchJsonWithTimeout<unknown>(
      url,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${host.sessionToken}`,
        },
        body: JSON.stringify({
          scope,
          rule: { name: skillName, enabled },
        }),
      },
      6000,
    );
    return status >= 200 && status < 300;
  } catch {
    return false;
  }
}

async function discoverBonjourUrls(): Promise<ReadonlyArray<string>> {
  try {
    const bridge = getPlatformBridge();
    if (!bridge) return [];
    const raw = await Promise.race([
      bridge.discoverLanHosts(900),
      new Promise<string>((resolve) => setTimeout(() => resolve("[]"), 1500)),
    ]);
    const parsed = JSON.parse(raw) as ReadonlyArray<{ readonly url?: string }>;
    if (!Array.isArray(parsed)) return [];
    return parsed.map((h) => normalizeUrl(h.url ?? "")).filter((u) => u.length > 0);
  } catch {
    return [];
  }
}

const TAILSCALE_CGNAT_IPV4_RE = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/;

/**
 * Expands any raw Tailscale CGNAT IP URL (`http://100.x.y.z:49375`) via reverse DNS PTR
 * lookup (`100.100.100.100` MagicDNS) into its ATS/NSC-permitted `http://<node>.<tailnet>.ts.net:49375`
 * hostname! This guarantees 5G+ cellular Tailscale connections succeed under strict iOS ATS
 * (`NSExceptionDomains -> ts.net`, zero `NSAllowsArbitraryLoads`) and Android `network_security_config`.
 */
export async function expandTailscaleMagicDnsUrls(
  urls: ReadonlyArray<string>,
): Promise<ReadonlyArray<string>> {
  const expanded: string[] = [];
  const seen = new Set<string>();
  const add = (u: string) => {
    const norm = normalizeUrl(u);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      expanded.push(norm);
    }
  };

  await Promise.all(
    urls.map(async (raw) => {
      const norm = normalizeUrl(raw);
      if (!norm) return;
      try {
        const parsed = new URL(norm);
        if (TAILSCALE_CGNAT_IPV4_RE.test(parsed.hostname)) {
          const bridge = getPlatformBridge();
          const ptrHost = bridge
            ? await Promise.race([
                bridge.resolveReverseDns(parsed.hostname),
                new Promise<string>((resolve) => setTimeout(() => resolve(""), 1500)),
              ]).catch(() => "")
            : "";
          const cleanHost = ptrHost.trim().replace(/\.+$/, "").toLowerCase();
          if (cleanHost.endsWith(".ts.net")) {
            const portSuffix = parsed.port ? `:${parsed.port}` : "";
            add(`${parsed.protocol}//${cleanHost}${portSuffix}`);
          }
        }
      } catch {
        // ignore invalid URLs
      }
      add(norm);
    }),
  );

  // Prefer MagicDNS `*.ts.net` ahead of raw `100.x.y.z` so ATS-compliant routes win first.
  return expanded.sort((a, b) => {
    const aMagic = a.includes(".ts.net") ? 0 : 1;
    const bMagic = b.includes(".ts.net") ? 0 : 1;
    if (aMagic !== bMagic) return aMagic - bMagic;
    return routePriority(classifyRouteKind(a)) - routePriority(classifyRouteKind(b));
  });
}

function mergeCandidateUrlsWithMagicDns(
  existing: ReadonlyArray<CandidateRoute>,
  extraUrls: ReadonlyArray<string>,
): ReadonlyArray<CandidateRoute> {
  const map = new Map<string, CandidateRoute>();
  for (const c of existing) {
    const norm = normalizeUrl(c.url);
    if (norm) map.set(norm, { kind: c.kind, url: norm });
  }
  for (const raw of extraUrls) {
    const norm = normalizeUrl(raw);
    if (norm && !map.has(norm)) {
      map.set(norm, { kind: classifyRouteKind(norm), url: norm });
    }
  }
  return Array.from(map.values());
}

/**
 * Races saved routes, Bonjour `_psionic._tcp` LAN discovery, Tailscale MagicDNS (`*.ts.net`) & IP,
 * and loopback — auto-pairing with zero code over same-owner Tailscale whenever admitted.
 */
function isStandalonePsionicPortUrl(url: string): boolean {
  return /:49375(\/|$)/.test(url);
}

function isDesktopBridgePortUrl(url: string): boolean {
  return /:49377(\/|$)/.test(url);
}

/**
 * Derives OpenAgents Desktop LocalBridge (`:49377`) sibling URLs for any `:49375`
 * standalone `psi service` URL and orders Desktop (`:49377`) candidates ahead of `:49375`.
 */
export function prioritizeDesktopBridgeUrls(
  urls: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const desktopUrls: string[] = [];
  const otherUrls: string[] = [];
  const standaloneUrls: string[] = [];
  const seen = new Set<string>();

  const pushUnique = (target: string[], raw: string) => {
    const clean = normalizeUrl(raw);
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    target.push(clean);
  };

  for (const raw of urls) {
    const clean = normalizeUrl(raw);
    if (!clean) continue;
    if (isStandalonePsionicPortUrl(clean)) {
      pushUnique(desktopUrls, clean.replace(/:49375(?=\/|$)/, ":49377"));
      pushUnique(standaloneUrls, clean);
    } else if (isDesktopBridgePortUrl(clean)) {
      pushUnique(desktopUrls, clean);
    } else {
      pushUnique(otherUrls, clean);
    }
  }

  return [...desktopUrls, ...otherUrls, ...standaloneUrls];
}

export async function autoConnectHost(
  customUrl?: string,
  preferredServerId?: string,
): Promise<AutoConnectResult> {
  const catalogHosts = loadHostCatalog().hosts;
  const saved = loadSavedHost(preferredServerId);

  // 0. If the currently saved host is a standalone `:49375` daemon (not explicitly requested by serverId),
  //    prefer upgrading to OpenAgents Desktop (`:49377`) whenever it is reachable and admitted on the same machine/tailnet.
  if (saved && !customUrl && !preferredServerId && isStandalonePsionicPortUrl(saved.activeUrl)) {
    const existingDesktop = catalogHosts.find((h) => isDesktopBridgePortUrl(h.activeUrl));
    if (existingDesktop) {
      const desktopHealth = await fetchHostHealth(existingDesktop);
      if (desktopHealth) {
        const updatedDesktop: PairedHostRecord = {
          ...existingDesktop,
          version: desktopHealth.version,
        };
        savePairedHost(updatedDesktop);
        return { ok: true, host: updatedDesktop, health: desktopHealth };
      }
    }
    const siblingDesktopUrls = await expandTailscaleMagicDnsUrls(
      prioritizeDesktopBridgeUrls([
        saved.activeUrl,
        ...saved.candidateUrls.map((c) => c.url),
        ...DEFAULT_PROBE_URLS,
      ]).filter(isDesktopBridgePortUrl),
    );
    const desktopStatuses = (
      await Promise.all(siblingDesktopUrls.map((u) => probeTailnetStatus(u, 1500)))
    ).filter((s): s is NonNullable<typeof s> => s !== null);
    const admittedDesktop = desktopStatuses.find((s) => s.tailnetAdmitted);
    if (admittedDesktop) {
      const pairedDesktop = await tryTailnetAutoPair(admittedDesktop.url);
      if (pairedDesktop) {
        const enrichedDesktop: PairedHostRecord = {
          ...pairedDesktop,
          candidateUrls: mergeCandidateUrlsWithMagicDns(pairedDesktop.candidateUrls, [
            admittedDesktop.url,
            ...siblingDesktopUrls.filter((c) => c.includes(".ts.net")),
          ]),
        };
        savePairedHost(enrichedDesktop);
        const health = await fetchHostHealth(enrichedDesktop);
        return { ok: true, host: enrichedDesktop, health: health ?? undefined };
      }
    }
  }

  // 1. Fast-path reconnect using saved Keychain credentials (expanding raw 100.x Tailscale IPs to *.ts.net!).
  if (saved && !customUrl) {
    const rawSavedUrls = Array.from(
      new Set([saved.activeUrl, ...saved.candidateUrls.map((c) => c.url), ...DEFAULT_PROBE_URLS]),
    )
      .map(normalizeUrl)
      .filter(Boolean);
    const savedUrls = await expandTailscaleMagicDnsUrls(rawSavedUrls);

    const probes = await Promise.all(
      savedUrls.map(async (url) => {
        const health = await fetchHostHealth(saved, url);
        return health ? { url, health } : null;
      }),
    );
    const winner = probes.find((p) => p !== null);
    if (winner) {
      const updated: PairedHostRecord = {
        ...saved,
        activeUrl: winner.url,
        activeKind: classifyRouteKind(winner.url),
        version: winner.health.version,
        candidateUrls: mergeCandidateUrlsWithMagicDns(saved.candidateUrls, savedUrls),
      };
      savePairedHost(updated);
      return { ok: true, host: updated, health: winner.health };
    }
  }

  // 2. Discover candidate URLs (Custom + Saved Catalog Tailscale/LAN routes + Bonjour LAN + Defaults)
  //    and expand raw 100.x Tailscale IPs to ATS-permitted `*.ts.net` MagicDNS hostnames!
  const bonjourUrls = customUrl ? [] : await discoverBonjourUrls();
  const catalogCandidateUrls = customUrl
    ? []
    : catalogHosts.flatMap((h) => [h.activeUrl, ...h.candidateUrls.map((c) => c.url)]);
  const candidates = prioritizeDesktopBridgeUrls(
    await expandTailscaleMagicDnsUrls([
      ...(customUrl ? [normalizeUrl(customUrl)] : []),
      ...catalogCandidateUrls,
      ...bonjourUrls,
      ...DEFAULT_PROBE_URLS,
    ]),
  );

  const statuses = (await Promise.all(candidates.map((u) => probeTailnetStatus(u, 5000)))).filter(
    (s): s is NonNullable<typeof s> => s !== null,
  );

  // 3. Direct Tailscale admission hit → auto-pair immediately!
  const admitted = statuses.find((s) => s.tailnetAdmitted);
  if (admitted) {
    const paired = await tryTailnetAutoPair(admitted.url);
    if (paired) {
      const enriched: PairedHostRecord = {
        ...paired,
        candidateUrls: mergeCandidateUrlsWithMagicDns(paired.candidateUrls, [
          admitted.url,
          ...candidates.filter((c) => c.includes(".ts.net")),
        ]),
      };
      savePairedHost(enriched);
      const health = await fetchHostHealth(enriched);
      return { ok: true, host: enriched, health: health ?? undefined };
    }
  }

  // 4. Two-step LAN/loopback → Tailscale pivot (expanding learned `tailnetUrls` to MagicDNS `*.ts.net` too!).
  const learnedTailscale = await expandTailscaleMagicDnsUrls(
    statuses.flatMap((s) => s.tailnetUrls.map(normalizeUrl)),
  );
  const pivotUrls = learnedTailscale.filter((u) => u.length > 0 && !candidates.includes(u));

  for (const tsUrl of pivotUrls) {
    const paired = await tryTailnetAutoPair(tsUrl);
    if (paired) {
      const enriched: PairedHostRecord = {
        ...paired,
        candidateUrls: mergeCandidateUrlsWithMagicDns(paired.candidateUrls, learnedTailscale),
      };
      savePairedHost(enriched);
      const health = await fetchHostHealth(enriched);
      return { ok: true, host: enriched, health: health ?? undefined };
    }
  }

  // 5. Also retry auto-pair on any discovered tailscale URL directly in case status race was close.
  for (const tsUrl of learnedTailscale) {
    const paired = await tryTailnetAutoPair(tsUrl);
    if (paired) {
      const enriched: PairedHostRecord = {
        ...paired,
        candidateUrls: mergeCandidateUrlsWithMagicDns(paired.candidateUrls, learnedTailscale),
      };
      savePairedHost(enriched);
      const health = await fetchHostHealth(enriched);
      return { ok: true, host: enriched, health: health ?? undefined };
    }
  }

  // 6. Reachable host found on LAN/loopback, but not on Tailscale → prompt for 6-char pairing code.
  if (statuses.length > 0) {
    const first = statuses[0]!;
    return {
      ok: false,
      discoveredHost: {
        hostName: first.hostName,
        url: first.url,
        version: first.version,
        refused: first.refused,
      },
      error: `Found ${first.hostName} on LAN, but Tailscale auto-pair was not admitted (${first.refused ?? "enter code"}).`,
    };
  }

  return {
    ok: false,
    error: "No reachable OpenAgents host found on Tailscale, LAN, or loopback (:49375).",
  };
}

export interface TBenchWorkbenchTaskItem {
  readonly slug: string;
  readonly suite: string;
  readonly domain: string;
  readonly group: string;
  readonly headline: string;
  readonly estimatedMinutes: string;
  readonly warmStatus: "warm" | "warming" | "cold" | "error";
}

export interface TBenchWorkbenchCatalogSnapshot {
  readonly runtimeReady: boolean;
  readonly warmCount: number;
  readonly totalCount: number;
  readonly tasks: ReadonlyArray<TBenchWorkbenchTaskItem>;
}

/** Fetches the live Terminal-Bench workbench task catalog from the paired Psionic Code daemon. */
export async function fetchTBenchWorkbenchTasks(
  host: PairedHostRecord,
): Promise<TBenchWorkbenchCatalogSnapshot | null> {
  try {
    const { status, data } = await fetchJsonWithTimeout<TBenchWorkbenchCatalogSnapshot>(
      `${normalizeUrl(host.activeUrl)}/api/tbench/workbench/tasks`,
      {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${host.sessionToken}`,
        },
      },
      6000,
    );
    if (status === 200 && data && Array.isArray(data.tasks)) {
      return data;
    }
    return null;
  } catch {
    return null;
  }
}

/** Triggers background pre-warming of Terminal-Bench container images on the paired host. */
export async function startTBenchPrewarm(
  host: PairedHostRecord,
  preset: "starter6" | "smoke4" | "all15" = "starter6",
): Promise<boolean> {
  try {
    const { status } = await fetchJsonWithTimeout<Record<string, unknown>>(
      `${normalizeUrl(host.activeUrl)}/api/tbench/workbench/prewarm`,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${host.sessionToken}`,
        },
        body: JSON.stringify({ preset }),
      },
      6000,
    );
    return status >= 200 && status < 300;
  } catch {
    return false;
  }
}
