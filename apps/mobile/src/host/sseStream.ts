import { resolveRuntimeFetch } from "@openagentsinc/app-contracts";
import type { HostHealth, PairedHostRecord, RouteKind } from "./hostClient.ts";
import { normalizeHostBaseUrl } from "./shared.ts";
import { parseRawSseEvents, type RawSseSessionEvent } from "./transcriptParser.ts";

/**
 * Default HTTP compression headers for session log & diff HTTP fetches.
 */
export const DEFAULT_COMPRESSED_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "Accept-Encoding": "zstd, gzip",
});

export const FOREGROUND_WAKE_THRESHOLD_MS = 3_000;
export const FOREGROUND_WAKE_FAST_WINNER_MS = 150;
export const FOREGROUND_WAKE_HARD_TIMEOUT_MS = 2_200;

export const DEFAULT_SSE_MAX_CONSECUTIVE_FAILURES = 3;
export const DEFAULT_SSE_BASE_BACKOFF_MS = 400;
export const DEFAULT_SSE_MAX_BACKOFF_MS = 10_000;
export const DEFAULT_FALLBACK_POLL_INTERVAL_MS = 1_500;

/**
 * Static contract implemented by the native `OAHostLink` Nitro HybridObject (`app-oahostlink`).
 */
export interface NativeOAHostLink {
  openSseStream(streamId: string, url: string, authToken: string, lastEventId?: string): void;
  closeSseStream(streamId: string): void;
  setSseFrameListener(
    callback:
      | ((streamId: string, eventType: string, data: string, eventId: string) => void)
      | undefined,
  ): void;
  setSseErrorListener(
    callback: ((streamId: string, code: number, message: string) => void) | undefined,
  ): void;
  setNetworkChangeListener(callback: ((status: string) => void) | undefined): void;
  getLastBackgroundDurationMs(): number;
}

interface NitroModulesProxyLike {
  hasHybridClass?(name: string): boolean;
  getHybridClass?<T>(name: string): T;
}

let explicitNativeHostLink: NativeOAHostLink | null | undefined = undefined;

/**
 * Explicitly injects or clears the native `OAHostLink` bridge (for wiring or testing).
 * Pass `undefined` to restore automatic `NitroModulesProxy` discovery.
 */
export function setNativeHostLink(bridge: NativeOAHostLink | null | undefined): void {
  explicitNativeHostLink = bridge;
}

/**
 * Resolves the native `OAHostLink` Nitro HybridObject if linked in this runtime, or `null`
 * when running outside native iOS/Android (e.g., Node/Vitest or builds without `app-oahostlink`).
 */
export function getNativeHostLink(): NativeOAHostLink | null {
  if (explicitNativeHostLink !== undefined) {
    return explicitNativeHostLink;
  }
  try {
    const proxy = (globalThis as { NitroModulesProxy?: NitroModulesProxyLike }).NitroModulesProxy;
    if (!proxy || typeof proxy.getHybridClass !== "function") {
      return null;
    }
    if (typeof proxy.hasHybridClass === "function" && !proxy.hasHybridClass("oahostlink.OAHostLink")) {
      return null;
    }
    const cls = proxy.getHybridClass<Partial<NativeOAHostLink>>("oahostlink.OAHostLink");
    if (
      cls &&
      typeof cls.openSseStream === "function" &&
      typeof cls.closeSseStream === "function" &&
      typeof cls.setSseFrameListener === "function" &&
      typeof cls.setSseErrorListener === "function"
    ) {
      return cls as NativeOAHostLink;
    }
    return null;
  } catch {
    return null;
  }
}

interface StreamCallbacks {
  readonly onFrame: (eventType: string, data: string, eventId: string) => void;
  readonly onError: (code: number, message: string) => void;
}

class NativeBridgeMultiplexer {
  private readonly bridge: NativeOAHostLink;
  private readonly streams = new Map<string, StreamCallbacks>();
  private readonly networkListeners = new Set<(status: string) => void>();
  private sseInstalled = false;
  private netInstalled = false;

  constructor(bridge: NativeOAHostLink) {
    this.bridge = bridge;
  }

  registerStream(streamId: string, callbacks: StreamCallbacks): void {
    this.streams.set(streamId, callbacks);
    if (!this.sseInstalled) {
      this.sseInstalled = true;
      this.bridge.setSseFrameListener((sid, eventType, data, eventId) => {
        this.streams.get(sid)?.onFrame(eventType, data, eventId);
      });
      this.bridge.setSseErrorListener((sid, code, message) => {
        this.streams.get(sid)?.onError(code, message);
      });
    }
  }

  unregisterStream(streamId: string): void {
    this.streams.delete(streamId);
    if (this.streams.size === 0 && this.sseInstalled) {
      this.sseInstalled = false;
      try {
        this.bridge.setSseFrameListener(undefined);
        this.bridge.setSseErrorListener(undefined);
      } catch {
        // Ignore teardown errors when native runtime is shutting down.
      }
    }
  }

  addNetworkListener(listener: (status: string) => void): () => void {
    this.networkListeners.add(listener);
    if (!this.netInstalled) {
      this.netInstalled = true;
      try {
        this.bridge.setNetworkChangeListener((status) => {
          for (const fn of this.networkListeners) {
            try {
              fn(status);
            } catch {
              // Isolate individual subscriber errors.
            }
          }
        });
      } catch {
        this.netInstalled = false;
      }
    }

    return () => {
      this.networkListeners.delete(listener);
      if (this.networkListeners.size === 0 && this.netInstalled) {
        this.netInstalled = false;
        try {
          this.bridge.setNetworkChangeListener(undefined);
        } catch {
          // Ignore teardown errors.
        }
      }
    };
  }
}

const bridgeMuxRegistry = new WeakMap<NativeOAHostLink, NativeBridgeMultiplexer>();

function getBridgeMux(bridge: NativeOAHostLink): NativeBridgeMultiplexer {
  let mux = bridgeMuxRegistry.get(bridge);
  if (!mux) {
    mux = new NativeBridgeMultiplexer(bridge);
    bridgeMuxRegistry.set(bridge, mux);
  }
  return mux;
}

/**
 * Subscribes to native Wi-Fi ↔ cellular ↔ offline path transitions via `OAHostLink`.
 */
export function subscribeNetworkChanges(
  listener: (status: string) => void,
  bridge?: NativeOAHostLink | null,
): () => void {
  const active = bridge === undefined ? getNativeHostLink() : bridge;
  if (!active || typeof active.setNetworkChangeListener !== "function") {
    return () => {};
  }
  return getBridgeMux(active).addNetworkListener(listener);
}

/**
 * Reads the duration (in ms) of the most recent background → foreground transition from native `OAHostLink`.
 */
export function getLastBackgroundDurationMs(bridge?: NativeOAHostLink | null): number {
  const active = bridge === undefined ? getNativeHostLink() : bridge;
  if (!active || typeof active.getLastBackgroundDurationMs !== "function") {
    return 0;
  }
  try {
    const ms = active.getLastBackgroundDurationMs();
    return Number.isFinite(ms) && ms > 0 ? ms : 0;
  } catch {
    return 0;
  }
}

function classifyRouteKindLocal(url: string): RouteKind {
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

function routePriorityLocal(kind: RouteKind): number {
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

/**
 * Builds the streaming session log SSE URL (`?after=<seq>&follow=true`).
 */
export function buildSessionSseUrl(baseUrl: string, sessionId: string, afterSeq: number): string {
  const cleanBase = normalizeHostBaseUrl(baseUrl);
  const safeAfter = Number.isFinite(afterSeq) && afterSeq > 0 ? Math.floor(afterSeq) : 0;
  return `${cleanBase}/api/session/${encodeURIComponent(sessionId)}/log?after=${safeAfter}&follow=true`;
}

export interface FallbackFetchResult {
  readonly ok: boolean;
  readonly events: ReadonlyArray<RawSseSessionEvent>;
  readonly error?: string;
}

/**
 * Compressed HTTP fetch for session log catch-up / fallback when native SSE is unavailable.
 */
export async function fetchSessionLogWithCompression(
  host: PairedHostRecord,
  sessionId: string,
  afterSeq = 0,
  fetchImpl?: typeof globalThis.fetch,
): Promise<FallbackFetchResult> {
  const fetchFn = resolveRuntimeFetch(fetchImpl);
  const safeAfter = Number.isFinite(afterSeq) && afterSeq > 0 ? Math.floor(afterSeq) : 0;
  const query = safeAfter > 0 ? `?after=${safeAfter}` : "";
  const url = `${normalizeHostBaseUrl(host.activeUrl)}/api/session/${encodeURIComponent(sessionId)}/log${query}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetchFn(url, {
      method: "GET",
      headers: {
        ...DEFAULT_COMPRESSED_HEADERS,
        Accept: "text/event-stream",
        Authorization: `Bearer ${host.sessionToken}`,
        "Cache-Control": "no-store",
      },
      signal: controller.signal,
    });
    if (res.status !== 200) {
      return { ok: false, events: [], error: `Session log returned HTTP ${res.status}` };
    }
    const text = await res.text();
    return { ok: true, events: parseRawSseEvents(text) };
  } catch (err) {
    return {
      ok: false,
      events: [],
      error: err instanceof Error ? err.message : "Failed to load session transcript",
    };
  } finally {
    clearTimeout(timeout);
  }
}

export type SseTransportMode = "idle" | "sse" | "reconnecting" | "fallback" | "closed";

export interface SessionSseControllerOptions {
  readonly host: PairedHostRecord;
  readonly sessionId: string;
  readonly initialSeq?: number;
  readonly onEvents: (events: ReadonlyArray<RawSseSessionEvent>) => void;
  readonly onModeChange?: (mode: SseTransportMode, detail?: string) => void;
  readonly onError?: (error: { readonly code: number; readonly message: string }) => void;
  /** Optional explicit native bridge. Omit to auto-detect `OAHostLink`; pass `null` to force HTTP fallback. */
  readonly nativeBridge?: NativeOAHostLink | null;
  /** Optional HTTP fallback fetcher invoked only when native SSE is unavailable or fails 3x consecutively. */
  readonly fallbackFetch?: (
    host: PairedHostRecord,
    sessionId: string,
    afterSeq: number,
  ) => Promise<FallbackFetchResult>;
  readonly maxConsecutiveFailures?: number;
  readonly baseBackoffMs?: number;
  readonly maxBackoffMs?: number;
  readonly fallbackPollIntervalMs?: number;
  /** Jitter ratio in [0, 1] applied to reconnect backoff (default: 0.2; set 0 for deterministic tests). */
  readonly jitterRatio?: number;
}

let nextStreamOrdinal = 0;

function parseSseDataPayload(raw: string): ReadonlyArray<RawSseSessionEvent> {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (item): item is RawSseSessionEvent =>
          Boolean(item && typeof item === "object" && typeof (item as { type?: unknown }).type === "string"),
      );
    }
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof (parsed as { type?: unknown }).type === "string"
    ) {
      return [parsed as RawSseSessionEvent];
    }
    return [];
  } catch {
    // Handle multi-line NDJSON data payloads if a proxy coalesces lines.
    const out: RawSseSessionEvent[] = [];
    for (const line of trimmed.split("\n")) {
      const cleaned = line.trim();
      if (!cleaned) continue;
      try {
        const obj = JSON.parse(cleaned) as unknown;
        if (
          obj &&
          typeof obj === "object" &&
          typeof (obj as { type?: unknown }).type === "string"
        ) {
          out.push(obj as RawSseSessionEvent);
        }
      } catch {
        // Ignore malformed non-JSON frame fragments.
      }
    }
    return out;
  }
}

/**
 * Native SSE session streaming controller that eliminates 320ms HTTP polling.
 *
 * - Opens `OAHostLink.openSseStream` on `${baseUrl}/api/session/${id}/log?after=${lastSeq}&follow=true`.
 * - Incrementally parses JSON `data` frames and deduplicates by numeric `seq`.
 * - Reconnects automatically with `?after=${lastSeq}` + exponential backoff on drops or network switches.
 * - Degrades gracefully to HTTP fetch fallback ONLY when native SSE is unavailable or fails 3x consecutively.
 */
export class SessionSseController {
  private host: PairedHostRecord;
  private readonly sessionId: string;
  private readonly streamId: string;
  private readonly initialSeq: number;
  private readonly onEvents: (events: ReadonlyArray<RawSseSessionEvent>) => void;
  private readonly onModeChange?: (mode: SseTransportMode, detail?: string) => void;
  private readonly onError?: (error: { readonly code: number; readonly message: string }) => void;
  private readonly nativeBridgeOption: NativeOAHostLink | null | undefined;
  private readonly fallbackFetch: (
    host: PairedHostRecord,
    sessionId: string,
    afterSeq: number,
  ) => Promise<FallbackFetchResult>;
  private readonly maxConsecutiveFailures: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly fallbackPollIntervalMs: number;
  private readonly jitterRatio: number;

  private activeBridge: NativeOAHostLink | null = null;
  private unsubNetwork: (() => void) | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private fallbackInFlight = false;

  private mode: SseTransportMode = "idle";
  private started = false;
  private closed = false;
  private lastSeq: number;
  private lastEventId: string | undefined;
  private consecutiveFailures = 0;
  private readonly seenSeqs = new Set<number>();

  constructor(options: SessionSseControllerOptions) {
    this.host = options.host;
    this.sessionId = options.sessionId;
    this.streamId = `sse_${options.sessionId}_${++nextStreamOrdinal}`;
    this.initialSeq =
      typeof options.initialSeq === "number" && Number.isFinite(options.initialSeq) && options.initialSeq > 0
        ? Math.floor(options.initialSeq)
        : 0;
    this.lastSeq = this.initialSeq;
    this.onEvents = options.onEvents;
    this.onModeChange = options.onModeChange;
    this.onError = options.onError;
    this.nativeBridgeOption = options.nativeBridge;
    this.fallbackFetch = options.fallbackFetch ?? fetchSessionLogWithCompression;
    this.maxConsecutiveFailures = Math.max(
      1,
      Math.floor(options.maxConsecutiveFailures ?? DEFAULT_SSE_MAX_CONSECUTIVE_FAILURES),
    );
    this.baseBackoffMs = Math.max(10, Math.floor(options.baseBackoffMs ?? DEFAULT_SSE_BASE_BACKOFF_MS));
    this.maxBackoffMs = Math.max(
      this.baseBackoffMs,
      Math.floor(options.maxBackoffMs ?? DEFAULT_SSE_MAX_BACKOFF_MS),
    );
    this.fallbackPollIntervalMs = Math.max(
      50,
      Math.floor(options.fallbackPollIntervalMs ?? DEFAULT_FALLBACK_POLL_INTERVAL_MS),
    );
    this.jitterRatio = Math.max(0, Math.min(1, options.jitterRatio ?? 0.2));
  }

  getStreamId(): string {
    return this.streamId;
  }

  getMode(): SseTransportMode {
    return this.mode;
  }

  getLastSeq(): number {
    return this.lastSeq;
  }

  getConsecutiveFailures(): number {
    return this.consecutiveFailures;
  }

  isNativeSseActive(): boolean {
    return this.mode === "sse";
  }

  /**
   * Starts streaming. Uses native SSE when available; degrades immediately to HTTP fallback otherwise.
   */
  start(): void {
    if (this.closed || this.started) return;
    this.started = true;

    const bridge =
      this.nativeBridgeOption === undefined ? getNativeHostLink() : this.nativeBridgeOption;

    if (!bridge || typeof bridge.openSseStream !== "function") {
      this.enterFallbackMode("Native OAHostLink SSE unavailable");
      return;
    }

    this.activeBridge = bridge;
    const mux = getBridgeMux(bridge);
    mux.registerStream(this.streamId, {
      onFrame: (eventType, data, eventId) => this.handleNativeFrame(eventType, data, eventId),
      onError: (code, message) => this.handleNativeError(code, message),
    });
    this.unsubNetwork = mux.addNetworkListener((status) => this.handleNetworkChange(status));

    this.openNativeStream();
  }

  /**
   * Updates the active host record (e.g. after a foreground wake route-race picks a faster route)
   * and immediately reconnects SSE against the new route with `?after=${lastSeq}`.
   */
  updateHost(nextHost: PairedHostRecord): void {
    const urlChanged =
      normalizeHostBaseUrl(nextHost.activeUrl) !== normalizeHostBaseUrl(this.host.activeUrl) ||
      nextHost.sessionToken !== this.host.sessionToken;
    this.host = nextHost;
    if (!urlChanged || !this.started || this.closed) return;

    if (this.activeBridge) {
      this.consecutiveFailures = 0;
      this.clearFallbackTimer();
      this.clearReconnectTimer();
      this.openNativeStream();
    } else if (this.mode === "fallback") {
      void this.runFallbackTick();
    }
  }

  /**
   * Immediately closes any stale socket and reconnects SSE with `?after=${lastSeq}&follow=true`.
   */
  reconnectNow(): void {
    if (!this.started || this.closed) return;
    if (this.activeBridge) {
      this.consecutiveFailures = 0;
      this.clearFallbackTimer();
      this.clearReconnectTimer();
      this.openNativeStream();
    } else if (this.mode === "fallback") {
      void this.runFallbackTick();
    }
  }

  /**
   * Permanently closes the controller, cancels all timers, and releases native stream resources.
   */
  stop(): void {
    if (this.closed) return;
    this.closed = true;
    this.clearReconnectTimer();
    this.clearFallbackTimer();

    if (this.unsubNetwork) {
      this.unsubNetwork();
      this.unsubNetwork = null;
    }

    if (this.activeBridge) {
      const bridge = this.activeBridge;
      this.activeBridge = null;
      getBridgeMux(bridge).unregisterStream(this.streamId);
      try {
        bridge.closeSseStream(this.streamId);
      } catch {
        // Stream may already be closed natively.
      }
    }

    this.setMode("closed");
  }

  close(): void {
    this.stop();
  }

  private setMode(next: SseTransportMode, detail?: string): void {
    if (this.mode === next && detail === undefined) return;
    this.mode = next;
    this.onModeChange?.(next, detail);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearFallbackTimer(): void {
    if (this.fallbackTimer !== null) {
      clearTimeout(this.fallbackTimer);
      this.fallbackTimer = null;
    }
  }

  private openNativeStream(): void {
    if (this.closed || !this.activeBridge) return;
    this.clearReconnectTimer();
    this.clearFallbackTimer();

    const url = buildSessionSseUrl(this.host.activeUrl, this.sessionId, this.lastSeq);
    const resumeId = this.lastEventId ?? (this.lastSeq > 0 ? String(this.lastSeq) : undefined);

    this.setMode("sse");
    try {
      this.activeBridge.openSseStream(this.streamId, url, this.host.sessionToken, resumeId);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.handleNativeError(-1, message);
    }
  }

  private handleNativeFrame(_eventType: string, data: string, eventId: string): void {
    if (this.closed) return;
    this.consecutiveFailures = 0;
    if (this.mode !== "sse") {
      this.clearFallbackTimer();
      this.setMode("sse");
    }
    if (eventId && eventId.trim().length > 0) {
      this.lastEventId = eventId.trim();
    }

    const parsed = parseSseDataPayload(data);
    if (parsed.length === 0) return;

    const fresh = this.dedupeAndAdvanceSeq(parsed);
    if (fresh.length > 0) {
      this.onEvents(fresh);
    }
  }

  private handleNativeError(code: number, message: string): void {
    if (this.closed) return;
    this.onError?.({ code, message });
    this.consecutiveFailures += 1;

    if (this.consecutiveFailures >= this.maxConsecutiveFailures) {
      this.closeNativeStreamSocket();
      this.enterFallbackMode(
        `Native SSE failed ${this.consecutiveFailures}x consecutively (${message})`,
      );
      return;
    }

    this.setMode("reconnecting", message);
    this.scheduleReconnect();
  }

  private handleNetworkChange(status: string): void {
    if (this.closed || !this.activeBridge) return;
    const normalized = status.trim().toLowerCase();
    if (normalized === "offline") {
      this.clearReconnectTimer();
      this.closeNativeStreamSocket();
      this.setMode("reconnecting", "Network offline");
      return;
    }

    // Immediate recovery on Wi-Fi <-> cellular handoff using `?after=${lastSeq}`.
    this.consecutiveFailures = 0;
    this.clearReconnectTimer();
    this.clearFallbackTimer();
    this.closeNativeStreamSocket();
    this.openNativeStream();
  }

  private closeNativeStreamSocket(): void {
    if (!this.activeBridge) return;
    try {
      this.activeBridge.closeSseStream(this.streamId);
    } catch {
      // Ignore already-closed stream errors.
    }
  }

  private scheduleReconnect(): void {
    if (this.closed) return;
    this.clearReconnectTimer();
    const attempt = Math.max(1, this.consecutiveFailures);
    const rawDelay = Math.min(this.maxBackoffMs, this.baseBackoffMs * 2 ** (attempt - 1));
    const jitterSpan = rawDelay * this.jitterRatio;
    const delayMs =
      jitterSpan > 0
        ? Math.max(10, Math.round(rawDelay + (Math.random() * 2 - 1) * jitterSpan))
        : rawDelay;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.closed) return;
      this.openNativeStream();
    }, delayMs);
  }

  private enterFallbackMode(reason: string): void {
    if (this.closed) return;
    this.clearReconnectTimer();
    this.setMode("fallback", reason);
    void this.runFallbackTick();
  }

  private async runFallbackTick(): Promise<void> {
    if (this.closed || this.mode !== "fallback" || this.fallbackInFlight) return;
    this.clearFallbackTimer();
    this.fallbackInFlight = true;
    try {
      const result = await this.fallbackFetch(this.host, this.sessionId, this.lastSeq);
      if (this.closed || this.mode !== "fallback") return;
      if (result.ok && result.events.length > 0) {
        const fresh = this.dedupeAndAdvanceSeq(result.events);
        if (fresh.length > 0) {
          this.onEvents(fresh);
        }
      } else if (!result.ok && result.error) {
        this.onError?.({ code: -1, message: result.error });
      }
    } catch (err) {
      if (!this.closed) {
        this.onError?.({
          code: -1,
          message: err instanceof Error ? err.message : "Fallback HTTP fetch failed",
        });
      }
    } finally {
      this.fallbackInFlight = false;
      if (!this.closed && this.mode === "fallback") {
        this.fallbackTimer = setTimeout(() => {
          this.fallbackTimer = null;
          void this.runFallbackTick();
        }, this.fallbackPollIntervalMs);
      }
    }
  }

  private dedupeAndAdvanceSeq(
    events: ReadonlyArray<RawSseSessionEvent>,
  ): ReadonlyArray<RawSseSessionEvent> {
    const fresh: RawSseSessionEvent[] = [];
    for (const ev of events) {
      if (typeof ev.seq === "number" && Number.isFinite(ev.seq)) {
        if (this.seenSeqs.has(ev.seq) || (this.initialSeq > 0 && ev.seq <= this.initialSeq)) {
          continue;
        }
        this.seenSeqs.add(ev.seq);
        if (ev.seq > this.lastSeq) {
          this.lastSeq = ev.seq;
        }
      }
      fresh.push(ev);
    }
    return fresh;
  }
}

export interface RouteProbeResult {
  readonly ok: boolean;
  readonly rttMs?: number;
  readonly version?: string;
  readonly health?: HostHealth;
}

export type RouteProbeFn = (
  url: string,
  host: PairedHostRecord,
  signal: AbortSignal,
) => Promise<RouteProbeResult | HostHealth | null>;

export interface ForegroundWakeRaceOptions {
  /** Force a route race regardless of `backgroundDurationMs` (e.g. Wi-Fi ↔ cellular transition). */
  readonly networkPathChanged?: boolean;
  /** Minimum background duration in ms before racing routes (default: `3000`). */
  readonly backgroundThresholdMs?: number;
  /** Fast-winner collection window in ms after the first healthy route responds (default: `150`). */
  readonly fastWinnerWindowMs?: number;
  /** Hard timeout in ms for all parallel probes (default: `2200`). */
  readonly hardTimeoutMs?: number;
  /** Optional additional candidate URLs (e.g. freshly discovered LAN/Tailscale routes). */
  readonly extraCandidateUrls?: ReadonlyArray<string>;
}

export interface RouteRaceOutcome {
  readonly raced: boolean;
  readonly switched: boolean;
  readonly host: PairedHostRecord;
  readonly winnerUrl: string;
  readonly winnerKind: RouteKind;
  readonly rttMs: number | null;
  readonly candidatesTried: ReadonlyArray<string>;
}

async function defaultRouteProbe(
  url: string,
  host: PairedHostRecord,
  signal: AbortSignal,
): Promise<RouteProbeResult | null> {
  const startedAt = Date.now();
  try {
    const res = await resolveRuntimeFetch()(`${normalizeHostBaseUrl(url)}/api/health`, {
      method: "GET",
      headers: {
        ...DEFAULT_COMPRESSED_HEADERS,
        Accept: "application/json",
        Authorization: `Bearer ${host.sessionToken}`,
        "Cache-Control": "no-store",
      },
      signal,
    });
    if (res.status !== 200) return null;
    const data = (await res.json()) as Partial<HostHealth> | null;
    if (!data || typeof data.id !== "string" || data.id.length === 0) {
      return null;
    }
    const rttMs = Math.max(1, Date.now() - startedAt);
    return {
      ok: true,
      rttMs,
      version: typeof data.version === "string" ? data.version : undefined,
      health: {
        id: data.id,
        version: data.version ?? host.version,
        pid: typeof data.pid === "number" ? data.pid : 0,
        activeSessions: typeof data.activeSessions === "number" ? data.activeSessions : 0,
        totalSessions: typeof data.totalSessions === "number" ? data.totalSessions : 0,
        uptimeMs: typeof data.uptimeMs === "number" ? data.uptimeMs : 0,
        rttMs,
      },
    };
  } catch {
    return null;
  }
}

interface HealthyCandidate {
  readonly url: string;
  readonly kind: RouteKind;
  readonly rttMs: number;
  readonly version?: string;
}

function normalizeProbeOutcome(
  url: string,
  raw: RouteProbeResult | HostHealth | null,
  measuredRttMs: number,
): HealthyCandidate | null {
  if (!raw || typeof raw !== "object") return null;
  if ("ok" in raw) {
    if (!raw.ok) return null;
    const rtt =
      typeof raw.rttMs === "number" && Number.isFinite(raw.rttMs) && raw.rttMs >= 0
        ? raw.rttMs
        : measuredRttMs;
    return {
      url,
      kind: classifyRouteKindLocal(url),
      rttMs: rtt,
      version: raw.version ?? raw.health?.version,
    };
  }
  if (typeof raw.id === "string" && raw.id.length > 0) {
    const rtt =
      typeof raw.rttMs === "number" && Number.isFinite(raw.rttMs) && raw.rttMs >= 0
        ? raw.rttMs
        : measuredRttMs;
    return {
      url,
      kind: classifyRouteKindLocal(url),
      rttMs: rtt,
      version: raw.version,
    };
  }
  return null;
}

/**
 * Races all candidate host routes (saved active + candidate LAN/Tailscale routes) in parallel
 * on foreground wake (`backgroundDurationMs > 3000 ms`) or network path change.
 *
 * Uses a `150 ms` fast-winner collection window once the first healthy route responds and a
 * `2200 ms` hard timeout, switching immediately to the healthiest lowest-RTT route.
 */
export async function raceRoutesOnForegroundWake(
  host: PairedHostRecord,
  backgroundDurationMs: number,
  probeFn: RouteProbeFn = defaultRouteProbe,
  options?: ForegroundWakeRaceOptions,
): Promise<RouteRaceOutcome> {
  const thresholdMs = options?.backgroundThresholdMs ?? FOREGROUND_WAKE_THRESHOLD_MS;
  const shouldRace = Boolean(options?.networkPathChanged) || backgroundDurationMs > thresholdMs;

  if (!shouldRace) {
    return {
      raced: false,
      switched: false,
      host,
      winnerUrl: host.activeUrl,
      winnerKind: host.activeKind,
      rttMs: null,
      candidatesTried: [],
    };
  }

  const normalizedActive = normalizeHostBaseUrl(host.activeUrl);
  const candidates = Array.from(
    new Set(
      [
        host.activeUrl,
        ...host.candidateUrls.map((c) => c.url),
        ...(options?.extraCandidateUrls ?? []),
      ]
        .map(normalizeHostBaseUrl)
        .filter((u) => u.length > 0),
    ),
  );

  if (candidates.length === 0) {
    return {
      raced: false,
      switched: false,
      host,
      winnerUrl: host.activeUrl,
      winnerKind: host.activeKind,
      rttMs: null,
      candidatesTried: [],
    };
  }

  const fastWindowMs = Math.max(0, options?.fastWinnerWindowMs ?? FOREGROUND_WAKE_FAST_WINNER_MS);
  const hardTimeoutMs = Math.max(50, options?.hardTimeoutMs ?? FOREGROUND_WAKE_HARD_TIMEOUT_MS);

  const abortController = new AbortController();
  const winners: HealthyCandidate[] = [];

  const selected = await new Promise<HealthyCandidate | null>((resolve) => {
    let settled = false;
    let remaining = candidates.length;
    let fastTimer: ReturnType<typeof setTimeout> | null = null;
    let hardTimer: ReturnType<typeof setTimeout> | null = null;

    const finalize = () => {
      if (settled) return;
      settled = true;
      if (fastTimer !== null) {
        clearTimeout(fastTimer);
        fastTimer = null;
      }
      if (hardTimer !== null) {
        clearTimeout(hardTimer);
        hardTimer = null;
      }
      abortController.abort();

      if (winners.length === 0) {
        resolve(null);
        return;
      }

      winners.sort((a, b) => {
        if (a.rttMs !== b.rttMs) return a.rttMs - b.rttMs;
        const prioDiff = routePriorityLocal(a.kind) - routePriorityLocal(b.kind);
        if (prioDiff !== 0) return prioDiff;
        if (a.url === normalizedActive && b.url !== normalizedActive) return -1;
        if (b.url === normalizedActive && a.url !== normalizedActive) return 1;
        return 0;
      });
      resolve(winners[0]!);
    };

    hardTimer = setTimeout(finalize, hardTimeoutMs);

    for (const url of candidates) {
      const startedAt = Date.now();
      Promise.resolve()
        .then(() => probeFn(url, host, abortController.signal))
        .then((raw) => {
          if (settled) return;
          const measuredRtt = Math.max(1, Date.now() - startedAt);
          const candidate = normalizeProbeOutcome(url, raw, measuredRtt);
          if (candidate) {
            winners.push(candidate);
            if (winners.length === 1 && remaining > 1) {
              if (fastWindowMs === 0) {
                finalize();
                return;
              }
              fastTimer = setTimeout(finalize, fastWindowMs);
            }
          }
        })
        .catch(() => {
          // Treat probe rejection as unhealthy candidate.
        })
        .finally(() => {
          remaining -= 1;
          if (!settled && remaining <= 0) {
            finalize();
          }
        });
    }
  });

  if (!selected) {
    return {
      raced: true,
      switched: false,
      host,
      winnerUrl: host.activeUrl,
      winnerKind: host.activeKind,
      rttMs: null,
      candidatesTried: candidates,
    };
  }

  const switched = selected.url !== normalizedActive;
  const updatedHost: PairedHostRecord = {
    ...host,
    activeUrl: selected.url,
    activeKind: selected.kind,
    version: selected.version ?? host.version,
  };

  return {
    raced: true,
    switched,
    host: updatedHost,
    winnerUrl: selected.url,
    winnerKind: selected.kind,
    rttMs: selected.rttMs,
    candidatesTried: candidates,
  };
}
