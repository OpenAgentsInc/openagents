import crypto from "node:crypto";
import fs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import os from "node:os";
import type {
  AgyStreamEvent,
  LocalBridgeInfo,
  PairedDeviceSummary,
  RemoteTunnelState,
} from "@openagentsinc/app-contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import {
  InvalidJsonBodyError,
  PayloadTooLargeError,
  RequestAbortedError,
  resolveAllowedCorsOrigin,
  sanitizeBridgeErrorMessage,
  sendJson,
} from "./bridge/httpHelpers.ts";
import {
  discoverCandidateRoutes,
  discoverTailscaleDnsName,
  generatePairingCode,
  type LoadedBridgeIdentity,
  loadOrCreateIdentity,
  timingSafeEqualString,
  toBase64Url,
  writeJson0600,
} from "./bridge/networkAndCrypto.ts";
import {
  type BridgeRouteContext,
  handleAcpAndWorkspaceRoutes,
  handleMobileSessionRoutes,
  handlePublicBridgeRoutes,
  handleRoutinesMemoryPersonasRoutes,
} from "./bridge/routes.ts";
import {
  appendBridgeSessionEvent,
  loadPersistedBridgeSessions,
  mirrorAgyEventToBridgeSession,
  resolveUnifiedBridgeSession,
  savePersistedBridgeSessions,
  toBridgeSessionSummary,
} from "./bridge/sessionStore.ts";
import {
  type BridgeSessionRecord,
  DEFAULT_LOCAL_BRIDGE_PORT,
  HOST_PROOF_PREFIX,
  type LocalBridgeHandlers,
  type LocalBridgeServerOptions,
  MAX_BODY_BYTES,
  PAIRING_TTL_MS,
  type PairedDeviceToken,
} from "./bridge/types.ts";
import type { DesktopSessionDb } from "./sessionDb.ts";

export { sanitizeBridgeErrorMessage } from "./bridge/httpHelpers.ts";
export {
  DEFAULT_LOCAL_BRIDGE_PORT,
  type LocalBridgeHandlers,
  type LocalBridgeServerOptions,
} from "./bridge/types.ts";

/**
 * Local HTTP + SSE bridge supervised by Electron main.
 *
 * - Exposes ACP, `workspaceGit`, routines/memory/personas sync, and `/api/session/*` routes.
 * - Implements Ed25519 host-proof preflight on `GET /api/health` (and `/health`, `/api/info`).
 * - Supervises SSE heartbeats & Tailscale refreshes inside an Effect `Scope` (`Schedule.forever`).
 */
export class DesktopLocalBridgeServer {
  readonly #handlers: LocalBridgeHandlers;
  readonly #appVersion: string;
  readonly #hostName: string;
  readonly #bindHost: string;
  readonly #preferredPort: number;
  readonly #pairedDevicesFilePath?: string;
  readonly #sessionsFilePath?: string;
  readonly #sessionDb?: DesktopSessionDb;
  readonly #defaultCwd: string;
  readonly #onBroadcastEvent?: (ev: AgyStreamEvent) => void;
  readonly #maxBodyBytes: number;
  readonly #onServerError?: (err: Error) => void;
  readonly #identity: LoadedBridgeIdentity;
  readonly #loopbackToken: string;
  readonly #startedAtMs: number;
  readonly #pairedTokens = new Map<string, PairedDeviceToken>();
  readonly #sseClients = new Set<ServerResponse>();
  readonly #sessionSseClients = new Map<string, Set<ServerResponse>>();
  readonly #sessions = new Map<string, BridgeSessionRecord>();
  readonly #runToSession = new Map<string, { readonly sessionId: string; readonly turnNumber: number }>();
  readonly #idempotencyCache = new Map<
    string,
    Promise<{ readonly status: number; readonly body: Record<string, unknown>; readonly expiresAtMs: number }>
  >();
  readonly #runtime = ManagedRuntime.make(Layer.empty);

  #server: http.Server | null = null;
  #bgScope: Scope.Closeable | null = null;
  #port = 0;
  #pairingCode: string;
  #pairingExpiresAtMs: number;
  #activeRuns = new Set<string>();
  #totalTurns = 0;
  #tailscaleDnsName: string | null = null;
  #remoteTunnelState: RemoteTunnelState = {
    enabled: false,
    status: "disabled",
    publicUrl: null,
    routeLabel: null,
  };

  constructor(options: LocalBridgeServerOptions) {
    this.#handlers = options.handlers;
    this.#appVersion = options.appVersion ?? "1.0.0";
    this.#hostName = options.hostName ?? os.hostname();
    this.#bindHost = options.bindHost ?? "0.0.0.0";
    this.#preferredPort = options.preferredPort ?? DEFAULT_LOCAL_BRIDGE_PORT;
    this.#pairedDevicesFilePath = options.pairedDevicesFilePath;
    this.#sessionsFilePath = options.sessionsFilePath;
    this.#sessionDb = options.sessionDb;
    this.#defaultCwd = options.defaultCwd ?? os.homedir();
    this.#onBroadcastEvent = options.onBroadcastEvent;
    this.#maxBodyBytes =
      typeof options.maxBodyBytes === "number" &&
      Number.isFinite(options.maxBodyBytes) &&
      options.maxBodyBytes >= 1
        ? Math.floor(options.maxBodyBytes)
        : MAX_BODY_BYTES;
    this.#onServerError = options.onServerError;
    this.#identity = loadOrCreateIdentity(options.identityFilePath);
    this.#loopbackToken = `oa_local_${crypto.randomBytes(24).toString("hex")}`;
    this.#startedAtMs = Date.now();
    this.#pairingCode = generatePairingCode();
    this.#pairingExpiresAtMs = Date.now() + PAIRING_TTL_MS;

    this.#loadPairedTokens();
    loadPersistedBridgeSessions({
      sessions: this.#sessions,
      sessionDb: this.#sessionDb,
      sessionsFilePath: this.#sessionsFilePath,
    });
  }

  #loadPairedTokens(): void {
    if (!this.#pairedDevicesFilePath || !fs.existsSync(this.#pairedDevicesFilePath)) return;
    try {
      const parsed = JSON.parse(
        fs.readFileSync(this.#pairedDevicesFilePath, "utf8"),
      ) as PairedDeviceToken[];
      if (!Array.isArray(parsed)) return;
      const now = Date.now();
      for (const entry of parsed) {
        if (
          entry?.token &&
          entry.deviceId &&
          typeof entry.expiresAtMs === "number" &&
          entry.expiresAtMs > now
        ) {
          this.#pairedTokens.set(entry.token, entry);
        }
      }
    } catch {
      // Ignore corrupt persisted file.
    }
  }

  #savePairedTokens(): void {
    if (!this.#pairedDevicesFilePath) return;
    writeJson0600(this.#pairedDevicesFilePath, Array.from(this.#pairedTokens.values()));
  }

  #saveSessions(): void {
    savePersistedBridgeSessions({
      sessions: this.#sessions,
      sessionDb: this.#sessionDb,
      sessionsFilePath: this.#sessionsFilePath,
    });
  }

  listPairedDevices(): readonly PairedDeviceSummary[] {
    const now = Date.now();
    const out: PairedDeviceSummary[] = [];
    for (const [tok, entry] of this.#pairedTokens.entries()) {
      if (entry.expiresAtMs <= now) {
        this.#pairedTokens.delete(tok);
        continue;
      }
      out.push({
        deviceId: entry.deviceId,
        deviceName: entry.deviceName,
        expiresAtMs: entry.expiresAtMs,
      });
    }
    return out;
  }

  revokePairedDevice(deviceId: string): boolean {
    let removed = false;
    for (const [tok, entry] of this.#pairedTokens.entries()) {
      if (entry.deviceId === deviceId) {
        this.#pairedTokens.delete(tok);
        removed = true;
      }
    }
    if (removed) this.#savePairedTokens();
    return removed;
  }

  setRemoteTunnelState(state: RemoteTunnelState): void {
    this.#remoteTunnelState = state;
  }

  /**
   * Registers a main-process / headless turn (e.g., an Autopilot scheduled routine)
   * on the bridge so subsequent `broadcastEvent(ev)` calls mirror into the session's
   * persisted event log and stream live over SSE to paired Mobile clients.
   */
  registerExternalTurn(options: {
    readonly runId: string;
    readonly sessionId: string;
    readonly title: string;
    readonly prompt: string;
    readonly cwd: string;
    readonly agentId: string;
    readonly model: string;
  }): void {
    const nowIso = new Date().toISOString();
    let session = this.#sessions.get(options.sessionId);
    if (!session) {
      const unified = resolveUnifiedBridgeSession({
        sessionId: options.sessionId,
        sessions: this.#sessions,
        sessionDb: this.#sessionDb,
        defaultCwd: this.#defaultCwd,
      });
      if (unified) {
        session = unified;
        this.#sessions.set(options.sessionId, session);
      }
    }
    if (!session) {
      session = {
        id: options.sessionId,
        title: options.title,
        cwd: options.cwd,
        agentId: options.agentId,
        model: options.model,
        status: "running",
        createdAt: nowIso,
        updatedAt: nowIso,
        turnCount: 0,
        permissionMode: "bypassPermissions",
        reasoningEffort: "medium",
        nextSeq: 1,
        events: [],
      };
      this.#sessions.set(options.sessionId, session);
    }

    this.#activeRuns.add(options.runId);
    this.#totalTurns += 1;
    session.status = "running";
    session.activeRunId = options.runId;
    session.turnCount += 1;
    session.agentId = options.agentId;
    if (options.model) session.model = options.model;
    if (options.cwd) session.cwd = options.cwd;
    this.#runToSession.set(options.runId, {
      sessionId: options.sessionId,
      turnNumber: session.turnCount,
    });
    appendBridgeSessionEvent(session, this.#sessionSseClients, {
      type: "turn_start",
      turnNumber: session.turnCount,
      prompt: options.prompt,
    });
    this.#saveSessions();
  }

  async refreshTailscaleRoute(): Promise<string | null> {
    this.#tailscaleDnsName = await discoverTailscaleDnsName();
    return this.#tailscaleDnsName;
  }

  async start(): Promise<LocalBridgeInfo> {
    if (this.#server) return this.getInfo();

    const listenOn = (port: number): Promise<http.Server> =>
      new Promise((resolve, reject) => {
        const srv = http.createServer((req, res) => {
          void this.#handleRequest(req, res).catch((err) => {
            sendJson(res, 500, { ok: false, error: sanitizeBridgeErrorMessage(err) });
          });
        });
        srv.once("error", reject);
        srv.listen(port, this.#bindHost, () => {
          srv.removeListener("error", reject);
          resolve(srv);
        });
      });

    try {
      this.#server = await listenOn(this.#preferredPort);
    } catch {
      this.#server = await listenOn(0);
    }

    this.#server.on("error", (err: Error) => {
      try {
        this.#onServerError?.(err);
      } catch {
        // Ignore error callback failures.
      }
    });
    this.#server.on("connection", (socket) => {
      socket.on("error", () => {});
    });
    this.#server.on("clientError", (err, socket) => {
      if ((err as NodeJS.ErrnoException | null)?.code === "ECONNRESET" || !socket.writable) {
        try {
          socket.destroy();
        } catch {
          // Ignore already-destroyed socket.
        }
        return;
      }
      try {
        socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      } catch {
        try {
          socket.destroy();
        } catch {
          // Ignore already-destroyed socket.
        }
      }
    });

    const addr = this.#server.address();
    this.#port = typeof addr === "object" && addr ? addr.port : this.#preferredPort;

    await this.refreshTailscaleRoute().catch(() => null);

    const scope = Scope.makeUnsafe();
    this.#bgScope = scope;

    const heartbeatLoop = Effect.sleep(Duration.millis(15_000)).pipe(
      Effect.andThen(
        Effect.sync(() => {
          for (const client of this.#sseClients) {
            try {
              client.write(": heartbeat\n\n");
            } catch {
              this.#sseClients.delete(client);
            }
          }
          for (const clients of this.#sessionSseClients.values()) {
            for (const client of clients) {
              try {
                client.write(": heartbeat\n\n");
              } catch {
                clients.delete(client);
              }
            }
          }
        }),
      ),
      Effect.repeat(Schedule.forever),
      Effect.asVoid,
    );

    const tailscaleLoop = Effect.sleep(Duration.millis(60_000)).pipe(
      Effect.andThen(Effect.promise(() => this.refreshTailscaleRoute().catch(() => null))),
      Effect.repeat(Schedule.forever),
      Effect.asVoid,
    );

    await this.#runtime.runPromise(
      Effect.all([Effect.forkScoped(heartbeatLoop), Effect.forkScoped(tailscaleLoop)]).pipe(
        Effect.asVoid,
        Scope.provide(scope),
      ),
    );

    return this.getInfo();
  }

  async stop(): Promise<void> {
    const scope = this.#bgScope;
    this.#bgScope = null;
    if (scope) {
      await this.#runtime.runPromise(Scope.close(scope, Exit.void)).catch(() => undefined);
    }

    for (const client of this.#sseClients) {
      try {
        client.end();
      } catch {
        // Ignore already-closed clients.
      }
    }
    this.#sseClients.clear();
    for (const clients of this.#sessionSseClients.values()) {
      for (const client of clients) {
        try {
          client.end();
        } catch {
          // Ignore already-closed clients.
        }
      }
    }
    this.#sessionSseClients.clear();

    const srv = this.#server;
    this.#server = null;
    if (!srv) return;
    await new Promise<void>((resolve) => {
      srv.close(() => resolve());
    });
  }

  rotatePairingCode(): LocalBridgeInfo {
    this.#pairingCode = generatePairingCode();
    this.#pairingExpiresAtMs = Date.now() + PAIRING_TTL_MS;
    return this.getInfo();
  }

  broadcastEvent(ev: AgyStreamEvent): void {
    if (ev.type === "done") {
      this.#activeRuns.delete(ev.runId);
    }
    mirrorAgyEventToBridgeSession(ev, {
      runToSession: this.#runToSession,
      sessions: this.#sessions,
      appendEvent: (session, partial) =>
        appendBridgeSessionEvent(session, this.#sessionSseClients, partial),
      saveSessions: () => this.#saveSessions(),
    });
    this.#onBroadcastEvent?.(ev);

    const frame = `data: ${JSON.stringify(ev)}\n\n`;
    for (const client of this.#sseClients) {
      try {
        client.write(frame);
      } catch {
        this.#sseClients.delete(client);
      }
    }
  }

  getInfo(): LocalBridgeInfo {
    const tunnelPublicUrl =
      this.#remoteTunnelState.status === "connected" ? this.#remoteTunnelState.publicUrl : null;
    const routes = discoverCandidateRoutes(
      this.#port || this.#preferredPort,
      this.#tailscaleDnsName,
      tunnelPublicUrl,
    );

    const nonLoopbackUrls = routes.candidateUrls
      .filter((r) => r.kind !== "loopback")
      .map((r) => r.url);
    const pairTargetUrl =
      routes.tailscaleUrl ?? routes.lanUrl ?? routes.tunnelUrl ?? routes.loopbackUrl;
    const extraUrlsParam =
      nonLoopbackUrls.length > 1
        ? `&urls=${encodeURIComponent(nonLoopbackUrls.join(","))}`
        : "";
    const pairingUri =
      `openagents://pair?url=${encodeURIComponent(pairTargetUrl)}` +
      extraUrlsParam +
      `&code=${encodeURIComponent(this.#pairingCode)}` +
      `&pubkey=${encodeURIComponent(this.#identity.publicKeyBase64Url)}` +
      `&serverId=${encodeURIComponent(this.#identity.serverId)}`;

    return {
      running: this.#server !== null,
      serverId: this.#identity.serverId,
      hostName: this.#hostName,
      version: this.#appVersion,
      loopbackUrl: routes.loopbackUrl,
      lanUrl: routes.lanUrl,
      tailscaleUrl: routes.tailscaleUrl,
      tunnelUrl: routes.tunnelUrl,
      remoteTunnel: this.#remoteTunnelState,
      port: this.#port,
      loopbackToken: this.#loopbackToken,
      hostPublicKey: this.#identity.publicKeyBase64Url,
      fingerprint: this.#identity.fingerprint,
      pairingCode: this.#pairingCode,
      pairingCodeExpiresAt: new Date(this.#pairingExpiresAtMs).toISOString(),
      pairingUri,
      candidateUrls: routes.candidateUrls,
      pairedDeviceCount: this.#pairedTokens.size,
    };
  }

  #signHostProof(challenge: string): string {
    const tsSec = Math.floor(Date.now() / 1000);
    const message = Buffer.from(
      `${HOST_PROOF_PREFIX}:${this.#identity.serverId}:${tsSec}:${challenge}`,
      "utf8",
    );
    const sig = crypto.sign(null, message, this.#identity.privateKey);
    return `${tsSec}.${challenge}.${toBase64Url(sig)}`;
  }

  #isAuthorized(req: IncomingMessage): boolean {
    const raw = req.headers.authorization;
    if (typeof raw !== "string") return false;
    const match = /^Bearer\s+(\S+)$/i.exec(raw.trim());
    if (!match || !match[1]) return false;
    const token = match[1];
    if (timingSafeEqualString(token, this.#loopbackToken)) return true;

    const now = Date.now();
    for (const [storedToken, entry] of this.#pairedTokens.entries()) {
      if (entry.expiresAtMs <= now) {
        this.#pairedTokens.delete(storedToken);
        continue;
      }
      if (timingSafeEqualString(token, storedToken)) {
        return true;
      }
    }
    return false;
  }

  #makeRouteContext(): BridgeRouteContext {
    return {
      handlers: this.#handlers,
      sessionDb: this.#sessionDb,
      hostName: this.#hostName,
      appVersion: this.#appVersion,
      defaultCwd: this.#defaultCwd,
      maxBodyBytes: this.#maxBodyBytes,
      activeRuns: this.#activeRuns,
      incrementTotalTurns: () => {
        this.#totalTurns += 1;
      },
      sessions: this.#sessions,
      runToSession: this.#runToSession,
      idempotencyCache: this.#idempotencyCache,
      sseClients: this.#sseClients,
      sessionSseClients: this.#sessionSseClients,
      appendSessionEvent: (session, partial) =>
        appendBridgeSessionEvent(session, this.#sessionSseClients, partial),
      saveSessions: () => this.#saveSessions(),
      broadcastEvent: (ev) => this.broadcastEvent(ev),
      toSessionSummary: toBridgeSessionSummary,
    };
  }

  async #handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    req.on("error", () => {});
    res.on("error", () => {});

    try {
      const allowedOrigin = resolveAllowedCorsOrigin(
        typeof req.headers.origin === "string" ? req.headers.origin : undefined,
      );
      if (allowedOrigin) {
        res.setHeader("Access-Control-Allow-Origin", allowedOrigin);
        res.setHeader("Vary", "Origin");
        res.setHeader(
          "Access-Control-Allow-Headers",
          "Authorization, Content-Type, Accept, Cache-Control, X-Psionic-Challenge, X-Idempotency-Key, Last-Event-ID",
        );
        res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
        res.setHeader(
          "Access-Control-Expose-Headers",
          "X-Psionic-Server-Id, X-Psionic-Host-Key, X-Psionic-Host-Proof",
        );
      }

      if (req.method === "OPTIONS") {
        res.writeHead(allowedOrigin ? 204 : 403);
        res.end();
        return;
      }

      let url: URL;
      try {
        url = new URL(req.url ?? "/", "http://127.0.0.1");
      } catch {
        sendJson(res, 400, { ok: false, error: "Malformed request URL" });
        return;
      }
      const pathname = url.pathname;

      const publicHandled = await handlePublicBridgeRoutes(req, res, pathname, {
        serverId: this.#identity.serverId,
        hostName: this.#hostName,
        appVersion: this.#appVersion,
        startedAtMs: this.#startedAtMs,
        activeRunCount: this.#activeRuns.size,
        totalSessionCount: Math.max(this.#totalTurns, this.#sessions.size),
        hostPublicKey: this.#identity.publicKeyBase64Url,
        fingerprint: this.#identity.fingerprint,
        maxBodyBytes: this.#maxBodyBytes,
        pairingCode: this.#pairingCode,
        pairingExpiresAtMs: this.#pairingExpiresAtMs,
        signHostProof: (challenge) => this.#signHostProof(challenge),
        addPairedToken: (entry) => {
          this.#pairedTokens.set(entry.token, entry);
          this.#savePairedTokens();
        },
        getInfo: () => this.getInfo(),
      });
      if (publicHandled) return;

      if (!this.#isAuthorized(req)) {
        sendJson(res, 401, { ok: false, error: "Unauthorized" });
        return;
      }

      const routeCtx = this.#makeRouteContext();
      if (await handleAcpAndWorkspaceRoutes(req, res, url, routeCtx)) return;
      if (await handleRoutinesMemoryPersonasRoutes(req, res, url, routeCtx)) return;
      if (await handleMobileSessionRoutes(req, res, url, routeCtx)) return;

      sendJson(res, 404, { ok: false, error: "Not found" });
    } catch (err) {
      if (err instanceof RequestAbortedError) return;
      if (err instanceof PayloadTooLargeError) {
        sendJson(
          res,
          413,
          { ok: false, error: err.message, message: err.message },
          { Connection: "close" },
        );
        return;
      }
      if (err instanceof InvalidJsonBodyError) {
        sendJson(res, 400, { ok: false, error: err.message, message: err.message });
        return;
      }
      if (err instanceof URIError) {
        sendJson(res, 400, { ok: false, error: "Malformed request URI" });
        return;
      }
      sendJson(res, 500, { ok: false, error: sanitizeBridgeErrorMessage(err) });
    }
  }
}
