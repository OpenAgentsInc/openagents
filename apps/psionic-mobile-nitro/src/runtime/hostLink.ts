import type {
  CandidateRouteKind,
  CandidateRouteUrl,
  DoctorCheckProbe,
  HostDoctorReport,
  HostReachability,
  PairedHostSummary,
  PendingPairPreview,
} from "@openagentsinc/shared/mobile-bridge.ts";
import { PsiHostLink, PsiPlatform } from "psi-platform";

export type {
  CandidateRouteKind,
  CandidateRouteUrl,
  DoctorCheckProbe,
  HostDoctorReport,
  HostReachability,
  PairedHostSummary,
};

export interface DiscoveredHostRecord {
  readonly serverId: string;
  readonly hostName: string;
  readonly version: string;
  readonly host: string;
  readonly port: number;
  readonly url: string;
  readonly routeKind: CandidateRouteKind;
  readonly tailnetUrls: ReadonlyArray<string>;
  readonly tailnetAdmitted: boolean;
}

export interface PairPreviewResult extends PendingPairPreview {}

export interface HostRuntimeState {
  readonly hostId: string;
  readonly displayName?: string | undefined;
  readonly activeUrl?: string | undefined;
  readonly activeRouteKind?: CandidateRouteKind | undefined;
  readonly rttMs?: number | undefined;
  readonly reachability: HostReachability;
  readonly lastSeenAt?: string | undefined;
  readonly lastError?: string | undefined;
}

export interface PushE2eeStatus {
  readonly publicKeySpkiBase64Url: string;
  readonly keyFingerprint: string;
  readonly optInRelayOrigin?: string | undefined;
  readonly sealedNotifyUrl?: string | undefined;
  readonly cachedDeviceTokenPresent: boolean;
  readonly cachedEnv?: string | undefined;
}

export interface PushPayloadV2 {
  readonly v: number;
  readonly kind: string;
  readonly hostId: string;
  readonly hostName: string;
  readonly sessionId: string;
  readonly approvalId?: string | undefined;
  readonly approvalKind?: string | undefined;
  readonly collapseId?: string | undefined;
  readonly title?: string | undefined;
  readonly summary?: string | undefined;
  readonly toolName?: string | undefined;
  readonly commandPreview?: string | undefined;
  readonly diffPreview?: string | undefined;
  readonly truncated: boolean;
  readonly createdAtMs: number;
}

export interface AuthenticatedRequestOptions {
  readonly query?: Record<string, string> | undefined;
  readonly body?: unknown;
  readonly timeoutMs?: number | undefined;
}

export interface AuthenticatedRequestResponse<T> {
  readonly status: number;
  readonly body: T;
  readonly routeUrl?: string | undefined;
  readonly headers?: Record<string, string> | undefined;
}

export interface TailnetPairResult {
  readonly host?: PairedHostSummary | undefined;
  readonly refused?: string | undefined;
}

export const FOREGROUND_WAKE_RACE_DELAY_MS = 150;

let sharedPlatform: PsiPlatform | undefined;
let sharedHostLink: PsiHostLink | undefined;

export function getPsiPlatform(): PsiPlatform {
  if (sharedPlatform === undefined) {
    sharedPlatform = new PsiPlatform();
  }
  return sharedPlatform;
}

export function getPsiHostLink(): PsiHostLink {
  if (sharedHostLink === undefined) {
    sharedHostLink = new PsiHostLink();
  }
  return sharedHostLink;
}

function parseJsonStrict<T>(raw: string, context: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch (err) {
    throw new Error(
      `PsiHostLink.${context} returned invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

function inferRouteKind(url: string, tailnetAdmitted: boolean): CandidateRouteKind {
  if (tailnetAdmitted) return "tailscale";
  const lower = url.toLowerCase();
  if (lower.includes(".ts.net") || /^https?:\/\/100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(lower)) {
    return "tailscale";
  }
  if (
    /^https?:\/\/(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.0\.0\.1|localhost|\[::1\])/.test(lower) ||
    lower.includes(".local")
  ) {
    return "lan";
  }
  if (lower.startsWith("https://")) {
    return "blind_tunnel";
  }
  return "custom";
}

function normalizeReachability(raw: unknown): HostReachability {
  switch (raw) {
    case "connected":
    case "reconnecting":
    case "offline":
    case "auth_expired":
      return raw;
    default:
      return "offline";
  }
}

function normalizeRouteKind(raw: unknown): CandidateRouteKind | undefined {
  switch (raw) {
    case "lan":
    case "tailscale":
    case "blind_tunnel":
    case "custom":
      return raw;
    default:
      return undefined;
  }
}

function normalizeDiscoveredHost(raw: Record<string, unknown>): DiscoveredHostRecord | null {
  const serverId = typeof raw["serverId"] === "string" ? raw["serverId"].trim() : "";
  const url = typeof raw["url"] === "string" ? raw["url"].trim() : "";
  if (serverId.length === 0 || url.length === 0) return null;

  const hostName =
    typeof raw["hostName"] === "string" && raw["hostName"].trim().length > 0
      ? raw["hostName"].trim()
      : "Psionic Host";
  const version =
    typeof raw["version"] === "string" && raw["version"].trim().length > 0
      ? raw["version"].trim()
      : "0.7.0";
  const host = typeof raw["host"] === "string" ? raw["host"] : "";
  const port = typeof raw["port"] === "number" && Number.isFinite(raw["port"]) ? raw["port"] : 0;
  const tailnetUrls = Array.isArray(raw["tailnetUrls"])
    ? raw["tailnetUrls"].filter((u): u is string => typeof u === "string" && u.length > 0)
    : [];
  const tailnetAdmitted = raw["tailnetAdmitted"] === true;
  const explicitKind = normalizeRouteKind(raw["routeKind"] ?? raw["kind"]);
  const routeKind = explicitKind ?? inferRouteKind(url, tailnetAdmitted);

  return {
    serverId,
    hostName,
    version,
    host,
    port,
    url,
    routeKind,
    tailnetUrls,
    tailnetAdmitted,
  };
}

function normalizeHostRuntimeState(raw: Record<string, unknown>): HostRuntimeState | null {
  const hostId = typeof raw["hostId"] === "string" ? raw["hostId"].trim() : "";
  if (hostId.length === 0) return null;
  return {
    hostId,
    displayName: typeof raw["displayName"] === "string" ? raw["displayName"] : undefined,
    activeUrl: typeof raw["activeUrl"] === "string" ? raw["activeUrl"] : undefined,
    activeRouteKind: normalizeRouteKind(raw["activeRouteKind"]),
    rttMs: typeof raw["rttMs"] === "number" && Number.isFinite(raw["rttMs"]) ? raw["rttMs"] : undefined,
    reachability: normalizeReachability(raw["reachability"]),
    lastSeenAt: typeof raw["lastSeenAt"] === "string" ? raw["lastSeenAt"] : undefined,
    lastError: typeof raw["lastError"] === "string" ? raw["lastError"] : undefined,
  };
}

type SseFrameListener = (frame: Record<string, unknown>) => void;

export interface WakeRaceHooks {
  readonly onRaced?: ((states: HostRuntimeState[], backgroundDurationMs: number) => void) | undefined;
  readonly onOutboxFlush?: (() => void | Promise<void>) | undefined;
  readonly onAppHiddenChange?: ((hidden: boolean) => void) | undefined;
}

export class HostLinkClient {
  private readonly sseListeners = new Map<string, SseFrameListener>();
  private sseNativeInstalled = false;
  private wakeRaceTimer: ReturnType<typeof setTimeout> | undefined;
  private wakeRaceOutboxFlusher: (() => void | Promise<void>) | undefined;
  private readonly platformProvider: () => PsiPlatform;
  private readonly hostLinkProvider: () => PsiHostLink;

  constructor(
    hostLinkProvider: () => PsiHostLink = getPsiHostLink,
    platformProvider: () => PsiPlatform = getPsiPlatform,
  ) {
    this.hostLinkProvider = hostLinkProvider;
    this.platformProvider = platformProvider;
  }

  private get native(): PsiHostLink {
    return this.hostLinkProvider();
  }

  private get platform(): PsiPlatform {
    return this.platformProvider();
  }

  /** Registers a default outbox flusher triggered automatically on foreground wake races. */
  setWakeRaceOutboxFlusher(flusher: (() => void | Promise<void>) | undefined): void {
    this.wakeRaceOutboxFlusher = flusher;
  }

  listPairedHosts(): PairedHostSummary[] {
    const raw = this.native.listPairedHostsJson();
    if (!raw || raw.trim().length === 0) return [];
    const parsed = parseJsonStrict<unknown>(raw, "listPairedHostsJson");
    if (!Array.isArray(parsed)) return [];
    return parsed as PairedHostSummary[];
  }

  async discoverLanAndTailnet(timeoutMs: number = 1800): Promise<DiscoveredHostRecord[]> {
    const clamped = Math.max(250, Math.min(8_000, Math.floor(timeoutMs)));
    const raw = await this.native.discoverLanAndTailnetJson(clamped);
    if (!raw || raw.trim().length === 0) return [];
    const parsed = parseJsonStrict<unknown>(raw, "discoverLanAndTailnetJson");
    if (!Array.isArray(parsed)) return [];
    const results: DiscoveredHostRecord[] = [];
    for (const item of parsed) {
      if (item && typeof item === "object") {
        const normalized = normalizeDiscoveredHost(item as Record<string, unknown>);
        if (normalized) results.push(normalized);
      }
    }
    return results;
  }

  async previewPairInput(rawInput: string): Promise<PairPreviewResult> {
    const trimmed = rawInput.trim();
    if (trimmed.length === 0) {
      throw new Error("Enter a psionic:// pair link, pairing code, or host URL.");
    }
    const raw = await this.native.previewPairInputJson(trimmed);
    return parseJsonStrict<PairPreviewResult>(raw, "previewPairInputJson");
  }

  async redeemPair(rawInput: string, deviceName?: string): Promise<PairedHostSummary> {
    const trimmed = rawInput.trim();
    if (trimmed.length === 0) {
      throw new Error("Pairing input cannot be empty.");
    }
    const effectiveDevice = deviceName ?? this.safeDefaultDeviceName();
    const raw = await this.native.redeemPairJson(trimmed, effectiveDevice);
    return parseJsonStrict<PairedHostSummary>(raw, "redeemPairJson");
  }

  async tryTailnetPair(baseUrl: string, deviceName?: string): Promise<TailnetPairResult> {
    const cleanUrl = baseUrl.trim();
    if (cleanUrl.length === 0) {
      return { refused: "invalid_url" };
    }
    const effectiveDevice = deviceName ?? this.safeDefaultDeviceName();
    const raw = await this.native.tryTailnetPairJson(cleanUrl, effectiveDevice);
    const parsed = parseJsonStrict<Record<string, unknown>>(raw, "tryTailnetPairJson");
    const host =
      parsed["host"] && typeof parsed["host"] === "object"
        ? (parsed["host"] as PairedHostSummary)
        : undefined;
    const refused = typeof parsed["refused"] === "string" ? parsed["refused"] : undefined;
    return {
      ...(host !== undefined ? { host } : {}),
      ...(refused !== undefined ? { refused } : {}),
    };
  }

  removePairedHost(hostId: string): void {
    this.native.removePairedHost(hostId);
  }

  async raceHosts(targetHostId?: string): Promise<HostRuntimeState[]> {
    const raw = await this.native.raceHostsJson(targetHostId);
    if (!raw || raw.trim().length === 0) return [];
    const parsed = parseJsonStrict<unknown>(raw, "raceHostsJson");
    if (!Array.isArray(parsed)) return [];
    const out: HostRuntimeState[] = [];
    for (const item of parsed) {
      if (item && typeof item === "object") {
        const normalized = normalizeHostRuntimeState(item as Record<string, unknown>);
        if (normalized) out.push(normalized);
      }
    }
    return out;
  }

  async diagnoseHost(hostId: string): Promise<HostDoctorReport> {
    const raw = await this.native.diagnoseHostJson(hostId);
    return parseJsonStrict<HostDoctorReport>(raw, "diagnoseHostJson");
  }

  async authenticatedRequest<T>(
    hostId: string,
    method: string,
    path: string,
    opts?: AuthenticatedRequestOptions,
  ): Promise<AuthenticatedRequestResponse<T>> {
    const queryJson = opts?.query ? JSON.stringify(opts.query) : undefined;
    const bodyJson =
      opts?.body === undefined
        ? undefined
        : typeof opts.body === "string"
          ? opts.body
          : JSON.stringify(opts.body);

    const raw = await this.native.authenticatedRequestJson(
      hostId,
      method.toUpperCase(),
      path,
      queryJson,
      bodyJson,
      opts?.timeoutMs,
    );
    const envelope = parseJsonStrict<{
      readonly status: number;
      readonly headers?: Record<string, string> | undefined;
      readonly body: unknown;
      readonly routeUrl?: string | undefined;
    }>(raw, "authenticatedRequestJson");

    let parsedBody: T;
    if (typeof envelope.body === "string") {
      try {
        parsedBody = JSON.parse(envelope.body) as T;
      } catch {
        parsedBody = envelope.body as unknown as T;
      }
    } else {
      parsedBody = envelope.body as T;
    }

    return {
      status: envelope.status,
      body: parsedBody,
      ...(envelope.routeUrl !== undefined ? { routeUrl: envelope.routeUrl } : {}),
      ...(envelope.headers !== undefined ? { headers: envelope.headers } : {}),
    };
  }

  async subscribeSse(
    streamId: string,
    hostId: string,
    path: string,
    onFrame: SseFrameListener,
    query?: Record<string, string>,
  ): Promise<() => void> {
    this.sseListeners.set(streamId, onFrame);
    this.ensureSseBridgeListener();

    const queryJson = query ? JSON.stringify(query) : undefined;
    try {
      await this.native.openSseStream(streamId, hostId, path, queryJson);
    } catch (err) {
      this.sseListeners.delete(streamId);
      this.maybeClearSseBridgeListener();
      throw err;
    }

    let closed = false;
    return () => {
      if (closed) return;
      closed = true;
      this.sseListeners.delete(streamId);
      try {
        this.native.closeSseStream(streamId);
      } catch {
        // Stream may already be closed natively
      }
      this.maybeClearSseBridgeListener();
    };
  }

  getPushStatus(): PushE2eeStatus {
    const raw = this.native.getPushStatusJson();
    const parsed = parseJsonStrict<Record<string, unknown>>(raw, "getPushStatusJson");
    return {
      publicKeySpkiBase64Url:
        typeof parsed["publicKeySpkiBase64Url"] === "string"
          ? parsed["publicKeySpkiBase64Url"]
          : "",
      keyFingerprint:
        typeof parsed["keyFingerprint"] === "string" ? parsed["keyFingerprint"] : "",
      optInRelayOrigin:
        typeof parsed["optInRelayOrigin"] === "string" && parsed["optInRelayOrigin"].length > 0
          ? parsed["optInRelayOrigin"]
          : undefined,
      sealedNotifyUrl:
        typeof parsed["sealedNotifyUrl"] === "string" && parsed["sealedNotifyUrl"].length > 0
          ? parsed["sealedNotifyUrl"]
          : undefined,
      cachedDeviceTokenPresent: parsed["cachedDeviceTokenPresent"] === true,
      cachedEnv: typeof parsed["cachedEnv"] === "string" ? parsed["cachedEnv"] : undefined,
    };
  }

  setPushOptInRelay(relayOrigin?: string, sealedNotifyUrl?: string): void {
    this.native.setPushOptInRelay(relayOrigin, sealedNotifyUrl);
  }

  async rotatePushDeviceToken(tokenHex: string, env: string): Promise<void> {
    await this.native.rotatePushDeviceToken(tokenHex, env);
  }

  decryptPushEnvelope(envelopeJson: string): PushPayloadV2 | null {
    const decrypted = this.native.decryptPushEnvelopeJson(envelopeJson);
    if (!decrypted || decrypted.trim().length === 0) return null;
    try {
      return parseJsonStrict<PushPayloadV2>(decrypted, "decryptPushEnvelopeJson");
    } catch {
      return null;
    }
  }

  /**
   * Installs the `150 ms` foreground wake-race hook over `PsiPlatform.setAppStateListener`.
   *
   * When returning to `active` from `background` (`getLastBackgroundDurationMs() !== undefined`),
   * schedules a `150 ms` timer that races all paired host routes and flushes the durable outbox.
   */
  installForegroundWakeRace(
    onRaced?: (states: HostRuntimeState[], backgroundDurationMs: number) => void,
    hooks?: Omit<WakeRaceHooks, "onRaced">,
  ): () => void {
    const platform = this.platform;
    let lastState = platform.getAppState();

    const clearTimer = () => {
      if (this.wakeRaceTimer !== undefined) {
        clearTimeout(this.wakeRaceTimer);
        this.wakeRaceTimer = undefined;
      }
    };

    platform.setAppStateListener((nextState) => {
      const prevState = lastState;
      lastState = nextState;

      if (nextState === "background") {
        clearTimer();
        hooks?.onAppHiddenChange?.(true);
        return;
      }

      if (nextState === "active") {
        hooks?.onAppHiddenChange?.(false);
        const bgDurationMs = platform.getLastBackgroundDurationMs();
        const returnedFromBackground = bgDurationMs !== undefined || prevState === "background";
        if (!returnedFromBackground) {
          return;
        }
        const effectiveBgMs = bgDurationMs ?? 0;
        clearTimer();
        this.wakeRaceTimer = setTimeout(() => {
          this.wakeRaceTimer = undefined;
          void this.executeWakeRace(effectiveBgMs, onRaced, hooks?.onOutboxFlush);
        }, FOREGROUND_WAKE_RACE_DELAY_MS);
      }
    });

    return () => {
      clearTimer();
      try {
        platform.setAppStateListener(undefined);
      } catch {
        // Ignore teardown errors when native host is shutting down
      }
    };
  }

  private async executeWakeRace(
    bgDurationMs: number,
    onRaced?: (states: HostRuntimeState[], backgroundDurationMs: number) => void,
    explicitFlusher?: () => void | Promise<void>,
  ): Promise<void> {
    try {
      const states = await this.raceHosts();
      onRaced?.(states, bgDurationMs);
    } catch {
      // Non-fatal: still attempt outbox flush so retry scheduling stays alive
    }
    const flusher = explicitFlusher ?? this.wakeRaceOutboxFlusher;
    if (flusher) {
      try {
        await flusher();
      } catch {
        // Outbox retains items durably and will retry on equal-jitter backoff
      }
    }
  }

  private ensureSseBridgeListener(): void {
    if (this.sseNativeInstalled) return;
    this.sseNativeInstalled = true;
    this.native.setSseFrameListener((frameJson) => {
      let frame: Record<string, unknown>;
      try {
        const parsed = JSON.parse(frameJson) as unknown;
        if (!parsed || typeof parsed !== "object") return;
        frame = parsed as Record<string, unknown>;
      } catch {
        return;
      }
      const streamId = typeof frame["streamId"] === "string" ? frame["streamId"] : "";
      if (streamId.length === 0) return;
      const listener = this.sseListeners.get(streamId);
      if (listener) {
        listener(frame);
      }
    });
  }

  private maybeClearSseBridgeListener(): void {
    if (this.sseListeners.size === 0 && this.sseNativeInstalled) {
      this.sseNativeInstalled = false;
      try {
        this.native.setSseFrameListener(undefined);
      } catch {
        // Ignore teardown errors
      }
    }
  }

  private safeDefaultDeviceName(): string | undefined {
    try {
      const build = this.platform.getAppBuild();
      return build.deviceName || undefined;
    } catch {
      return undefined;
    }
  }
}

export const hostLink = new HostLinkClient();
