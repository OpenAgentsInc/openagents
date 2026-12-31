import { resolveRuntimeFetch } from "@openagentsinc/app-contracts";
import * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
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

// ============================================================================
// Typed Effect Errors
// ============================================================================

export class SseStreamError extends Data.TaggedError("SseStreamError")<{
  readonly code: number;
  readonly message: string;
}> {}

export class SseFallbackFetchError extends Data.TaggedError("SseFallbackFetchError")<{
  readonly status?: number | undefined;
  readonly message: string;
}> {}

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
    if (
      typeof proxy.hasHybridClass === "function" &&
      !proxy.hasHybridClass("oahostlink.OAHostLink")
    ) {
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
 * Effect `4.2.0` compressed HTTP fetch for session log catch-up / fallback with structured
 * 10-second timeout cancellation (zero manual `setTimeout` timers).
 */
export function fetchSessionLogWithCompressionEffect(
  host: PairedHostRecord,
  sessionId: string,
  afterSeq = 0,
  fetchImpl?: typeof globalThis.fetch,
): Effect.Effect<ReadonlyArray<RawSseSessionEvent>, SseFallbackFetchError> {
  const fetchFn = resolveRuntimeFetch(fetchImpl);
  const safeAfter = Number.isFinite(afterSeq) && afterSeq > 0 ? Math.floor(afterSeq) : 0;
  const query = safeAfter > 0 ? `?after=${safeAfter}` : "";
  const url = `${normalizeHostBaseUrl(host.activeUrl)}/api/session/${encodeURIComponent(sessionId)}/log${query}`;

  const request = Effect.tryPromise({
    try: async (signal): Promise<ReadonlyArray<RawSseSessionEvent>> => {
      const res = await fetchFn(url, {
        method: "GET",
        headers: {
          ...DEFAULT_COMPRESSED_HEADERS,
          Accept: "text/event-stream",
          Authorization: `Bearer ${host.sessionToken}`,
          "Cache-Control": "no-store",
        },
        signal,
      });
      if (res.status !== 200) {
        throw new SseFallbackFetchError({
          status: res.status,
          message: `Session log returned HTTP ${res.status}`,
        });
      }
      const text = await res.text();
      return parseRawSseEvents(text);
    },
    catch: (err) =>
      err instanceof SseFallbackFetchError
        ? err
        : new SseFallbackFetchError({
            message: err instanceof Error ? err.message : "Failed to load session transcript",
          }),
  });

  return request.pipe(
    Effect.timeoutOption(Duration.seconds(10)),
    Effect.flatMap((maybeEvents) =>
      Option.isSome(maybeEvents)
        ? Effect.succeed(maybeEvents.value)
        : Effect.fail(new SseFallbackFetchError({ message: "Session log request timed out" })),
    ),
  );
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
  return Effect.runPromise(
    fetchSessionLogWithCompressionEffect(host, sessionId, afterSeq, fetchImpl).pipe(
      Effect.map((events): FallbackFetchResult => ({ ok: true, events })),
      Effect.catch((err) =>
        Effect.succeed<FallbackFetchResult>({ ok: false, events: [], error: err.message }),
      ),
    ),
  );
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
          Boolean(
            item && typeof item === "object" && typeof (item as { type?: unknown }).type === "string",
          ),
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
 * Effect `4.2.0` `Schedule` for native SSE exponential reconnect backoff with optional jitter.
 */
export function makeSseReconnectSchedule(options?: {
  readonly baseBackoffMs?: number | undefined;
  readonly maxBackoffMs?: number | undefined;
  readonly maxConsecutiveFailures?: number | undefined;
  readonly jitterRatio?: number | undefined;
}): Schedule.Schedule<Duration.Duration> {
  const baseMs = Math.max(10, Math.floor(options?.baseBackoffMs ?? DEFAULT_SSE_BASE_BACKOFF_MS));
  const maxMs = Math.max(baseMs, Math.floor(options?.maxBackoffMs ?? DEFAULT_SSE_MAX_BACKOFF_MS));
  const maxRetries = Math.max(
    0,
    Math.floor(options?.maxConsecutiveFailures ?? DEFAULT_SSE_MAX_CONSECUTIVE_FAILURES) - 1,
  );
  const jitter = Math.max(0, Math.min(1, options?.jitterRatio ?? 0.2));

  const backoff = Schedule.exponential(Duration.millis(baseMs)).pipe(
    Schedule.modifyDelay(({ attempt }) => {
      const rawDelay = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt - 1));
      const jitterSpan = rawDelay * jitter;
      const delayMs =
        jitterSpan > 0
          ? Math.max(10, Math.round(rawDelay + (Math.random() * 2 - 1) * jitterSpan))
          : rawDelay;
      return Effect.succeed(Duration.millis(delayMs));
    }),
  );
  return Schedule.max([backoff, Schedule.recurs(maxRetries)]);
}

/**
 * Scope-managed Effect `4.2.0` `Stream` over native `OAHostLink` SSE frames.
 * Registers with `NativeBridgeMultiplexer` via `Effect.acquireRelease` so closing
 * or interrupting the stream always unregisters listeners and closes the native socket.
 */
export function createNativeSseEventStream(options: {
  readonly bridge: NativeOAHostLink;
  readonly streamId: string;
  readonly getHost: () => PairedHostRecord;
  readonly sessionId: string;
  readonly getLastSeq: () => number;
  readonly getLastEventId: () => string | undefined;
  readonly onEventId?: (eventId: string) => void;
}): Stream.Stream<ReadonlyArray<RawSseSessionEvent>, SseStreamError> {
  return Stream.callback<ReadonlyArray<RawSseSessionEvent>, SseStreamError>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const mux = getBridgeMux(options.bridge);
        mux.registerStream(options.streamId, {
          onFrame: (_eventType, data, eventId) => {
            if (eventId && eventId.trim().length > 0) {
              options.onEventId?.(eventId.trim());
            }
            const parsed = parseSseDataPayload(data);
            if (parsed.length > 0) {
              Queue.offerUnsafe(queue, parsed);
            }
          },
          onError: (code, message) => {
            Queue.failCauseUnsafe(queue, Cause.fail(new SseStreamError({ code, message })));
          },
        });

        const host = options.getHost();
        const lastSeq = options.getLastSeq();
        const url = buildSessionSseUrl(host.activeUrl, options.sessionId, lastSeq);
        const resumeId =
          options.getLastEventId() ?? (lastSeq > 0 ? String(lastSeq) : undefined);

        try {
          options.bridge.openSseStream(options.streamId, url, host.sessionToken, resumeId);
        } catch (err) {
          Queue.failCauseUnsafe(
            queue,
            Cause.fail(
              new SseStreamError({
                code: -1,
                message: err instanceof Error ? err.message : String(err),
              }),
            ),
          );
        }
        return mux;
      }),
      (mux) =>
        Effect.sync(() => {
          mux.unregisterStream(options.streamId);
          try {
            options.bridge.closeSseStream(options.streamId);
          } catch {
            // Stream may already be closed natively.
          }
        }),
    ),
  );
}

/**
 * Effect `4.2.0` `Stream` polling HTTP fallback catch-up on a `Schedule.spaced` cadence.
 */
export function createFallbackPollingStream(options: {
  readonly getHost: () => PairedHostRecord;
  readonly sessionId: string;
  readonly getLastSeq: () => number;
  readonly fallbackFetch: (
    host: PairedHostRecord,
    sessionId: string,
    afterSeq: number,
  ) => Promise<FallbackFetchResult>;
  readonly pollIntervalMs?: number | undefined;
  readonly onError?: (error: { readonly code: number; readonly message: string }) => void;
}): Stream.Stream<ReadonlyArray<RawSseSessionEvent>> {
  const intervalMs = Math.max(
    50,
    Math.floor(options.pollIntervalMs ?? DEFAULT_FALLBACK_POLL_INTERVAL_MS),
  );
  const fetchOnce = Effect.tryPromise({
    try: () => options.fallbackFetch(options.getHost(), options.sessionId, options.getLastSeq()),
    catch: (err) =>
      new SseFallbackFetchError({
        message: err instanceof Error ? err.message : "Fallback HTTP fetch failed",
      }),
  }).pipe(
    Effect.map((result) => {
      if (!result.ok && result.error) {
        options.onError?.({ code: -1, message: result.error });
        return [] as ReadonlyArray<RawSseSessionEvent>;
      }
      return result.events;
    }),
    Effect.catch((err) =>
      Effect.sync(() => {
        options.onError?.({ code: -1, message: err.message });
        return [] as ReadonlyArray<RawSseSessionEvent>;
      }),
    ),
  );

  return Stream.fromEffectSchedule(fetchOnce, Schedule.spaced(Duration.millis(intervalMs)));
}

/**
 * Composes `createNativeSseEventStream` + `Stream.retry(makeSseReconnectSchedule)` +
 * `Stream.catchTag("SseStreamError", () => createFallbackPollingStream(...))` into a single
 * resilient Effect `4.2.0` `Stream` for headless consumers.
 */
export function createSessionEventStream(options: {
  readonly host: PairedHostRecord;
  readonly sessionId: string;
  readonly initialSeq?: number | undefined;
  readonly nativeBridge?: NativeOAHostLink | null | undefined;
  readonly fallbackFetch?: (
    host: PairedHostRecord,
    sessionId: string,
    afterSeq: number,
  ) => Promise<FallbackFetchResult>;
  readonly maxConsecutiveFailures?: number | undefined;
  readonly baseBackoffMs?: number | undefined;
  readonly maxBackoffMs?: number | undefined;
  readonly fallbackPollIntervalMs?: number | undefined;
  readonly jitterRatio?: number | undefined;
  readonly onError?: (error: { readonly code: number; readonly message: string }) => void;
}): Stream.Stream<ReadonlyArray<RawSseSessionEvent>> {
  const bridge =
    options.nativeBridge === undefined ? getNativeHostLink() : options.nativeBridge;
  const fallbackFetch = options.fallbackFetch ?? fetchSessionLogWithCompression;
  let lastSeq =
    typeof options.initialSeq === "number" && Number.isFinite(options.initialSeq) && options.initialSeq > 0
      ? Math.floor(options.initialSeq)
      : 0;
  let lastEventId: string | undefined;
  const seenSeqs = new Set<number>();

  const dedupe = (events: ReadonlyArray<RawSseSessionEvent>): ReadonlyArray<RawSseSessionEvent> => {
    const fresh: RawSseSessionEvent[] = [];
    for (const ev of events) {
      if (typeof ev.seq === "number" && Number.isFinite(ev.seq)) {
        if (seenSeqs.has(ev.seq)) continue;
        seenSeqs.add(ev.seq);
        if (ev.seq > lastSeq) lastSeq = ev.seq;
      }
      fresh.push(ev);
    }
    return fresh;
  };

  const fallback = createFallbackPollingStream({
    getHost: () => options.host,
    sessionId: options.sessionId,
    getLastSeq: () => lastSeq,
    fallbackFetch,
    pollIntervalMs: options.fallbackPollIntervalMs,
    onError: options.onError,
  }).pipe(Stream.map(dedupe));

  if (!bridge || typeof bridge.openSseStream !== "function") {
    return fallback;
  }

  const streamId = `sse_stream_${options.sessionId}_${++nextStreamOrdinal}`;
  return createNativeSseEventStream({
    bridge,
    streamId,
    getHost: () => options.host,
    sessionId: options.sessionId,
    getLastSeq: () => lastSeq,
    getLastEventId: () => lastEventId,
    onEventId: (id) => {
      lastEventId = id;
    },
  }).pipe(
    Stream.retry(
      makeSseReconnectSchedule({
        baseBackoffMs: options.baseBackoffMs,
        maxBackoffMs: options.maxBackoffMs,
        maxConsecutiveFailures: options.maxConsecutiveFailures,
        jitterRatio: options.jitterRatio,
      }),
    ),
    Stream.catchTag("SseStreamError", (err) => {
      options.onError?.({ code: err.code, message: err.message });
      return fallback;
    }),
    Stream.map(dedupe),
  );
}

/**
 * Native SSE session streaming controller backed by Effect `4.2.0` `Fiber` timers,
 * `Effect.sleep`, and `Scope`-safe teardown.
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
  private reconnectFiber: Fiber.Fiber<void, never> | null = null;
  private fallbackFiber: Fiber.Fiber<void, never> | null = null;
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
      typeof options.initialSeq === "number" &&
      Number.isFinite(options.initialSeq) &&
      options.initialSeq > 0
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
    this.baseBackoffMs = Math.max(
      10,
      Math.floor(options.baseBackoffMs ?? DEFAULT_SSE_BASE_BACKOFF_MS),
    );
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
   * Permanently closes the controller, interrupts all Effect fibers, and releases native stream resources.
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
    if (this.reconnectFiber !== null) {
      const fiber = this.reconnectFiber;
      this.reconnectFiber = null;
      Effect.runFork(Fiber.interrupt(fiber));
    }
  }

  private clearFallbackTimer(): void {
    if (this.fallbackFiber !== null) {
      const fiber = this.fallbackFiber;
      this.fallbackFiber = null;
      Effect.runFork(Fiber.interrupt(fiber));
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

    const fiber = Effect.runFork(
      Effect.sleep(Duration.millis(delayMs)).pipe(
        Effect.andThen(
          Effect.sync(() => {
            if (this.reconnectFiber === fiber) {
              this.reconnectFiber = null;
            }
            if (this.closed) return;
            this.openNativeStream();
          }),
        ),
      ),
    );
    this.reconnectFiber = fiber;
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
        const fiber = Effect.runFork(
          Effect.sleep(Duration.millis(this.fallbackPollIntervalMs)).pipe(
            Effect.andThen(
              Effect.sync(() => {
                if (this.fallbackFiber === fiber) {
                  this.fallbackFiber = null;
                }
                void this.runFallbackTick();
              }),
            ),
          ),
        );
        this.fallbackFiber = fiber;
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
 * Effect `4.2.0` structured-concurrency foreground wake route racer (`Effect.scoped` +
 * `Effect.acquireRelease` AbortController + `Effect.forkScoped` + `Deferred` + `Effect.timeoutOption`).
 */
export function raceRoutesOnForegroundWakeEffect(
  host: PairedHostRecord,
  backgroundDurationMs: number,
  probeFn: RouteProbeFn = defaultRouteProbe,
  options?: ForegroundWakeRaceOptions,
): Effect.Effect<RouteRaceOutcome> {
  return Effect.gen(function* () {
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

    const winners: HealthyCandidate[] = [];

    yield* Effect.scoped(
      Effect.gen(function* () {
        const abortController = yield* Effect.acquireRelease(
          Effect.sync(() => new AbortController()),
          (controller) => Effect.sync(() => controller.abort()),
        );
        const firstWinnerSignal = yield* Deferred.make<void>();
        const allDoneSignal = yield* Deferred.make<void>();
        let remaining = candidates.length;

        for (const url of candidates) {
          yield* Effect.forkScoped(
            Effect.gen(function* () {
              const startedAt = Date.now();
              const raw = yield* Effect.tryPromise({
                try: () => probeFn(url, host, abortController.signal),
                catch: () => new SseStreamError({ code: -1, message: "Route probe failed" }),
              }).pipe(Effect.catch(() => Effect.succeed(null)));

              const measuredRtt = Math.max(1, Date.now() - startedAt);
              const candidate = normalizeProbeOutcome(url, raw, measuredRtt);
              if (candidate) {
                winners.push(candidate);
                yield* Deferred.succeed(firstWinnerSignal, undefined);
              }
            }).pipe(
              Effect.ensuring(
                Effect.suspend(() => {
                  remaining -= 1;
                  if (remaining <= 0) {
                    return Deferred.succeed(allDoneSignal, undefined);
                  }
                  return Effect.void;
                }),
              ),
            ),
          );
        }

        // Wait either until all probes finish, or until the first winner opens the 150ms fast window,
        // bounded overall by the hard timeout. Scope exit automatically aborts all losing probes.
        const waitForWinnerWindow = Deferred.await(firstWinnerSignal).pipe(
          Effect.andThen(
            fastWindowMs > 0
              ? Effect.race(
                  Deferred.await(allDoneSignal),
                  Effect.sleep(Duration.millis(fastWindowMs)),
                )
              : Effect.void,
          ),
        );

        yield* Effect.race(Deferred.await(allDoneSignal), waitForWinnerWindow).pipe(
          Effect.timeoutOption(Duration.millis(hardTimeoutMs)),
        );
      }),
    );

    if (winners.length === 0) {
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

    winners.sort((a, b) => {
      if (a.rttMs !== b.rttMs) return a.rttMs - b.rttMs;
      const prioDiff = routePriorityLocal(a.kind) - routePriorityLocal(b.kind);
      if (prioDiff !== 0) return prioDiff;
      if (a.url === normalizedActive && b.url !== normalizedActive) return -1;
      if (b.url === normalizedActive && a.url !== normalizedActive) return 1;
      return 0;
    });
    const selected = winners[0]!;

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
  });
}

/**
 * Races all candidate host routes (saved active + candidate LAN/Tailscale routes) in parallel
 * on foreground wake (`backgroundDurationMs > 3000 ms`) or network path change.
 *
 * Uses a `150 ms` fast-winner collection window once the first healthy route responds and a
 * `2200 ms` hard timeout, switching immediately to the healthiest lowest-RTT route.
 */
export function raceRoutesOnForegroundWake(
  host: PairedHostRecord,
  backgroundDurationMs: number,
  probeFn: RouteProbeFn = defaultRouteProbe,
  options?: ForegroundWakeRaceOptions,
): Promise<RouteRaceOutcome> {
  return Effect.runPromise(
    raceRoutesOnForegroundWakeEffect(host, backgroundDurationMs, probeFn, options),
  );
}
