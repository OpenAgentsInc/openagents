import crypto from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type {
  AgentPersonaRecord,
  AgyStreamEvent,
  AgyTurnRequest,
  BridgeHealthPayload,
  LocalBridgeInfo,
  MemoryRecord,
} from "@openagentsinc/app-contracts";
import { isAntigravityAgentId } from "@openagentsinc/shared/agyModels";
import type { DesktopSessionDb } from "../sessionDb.ts";
import {
  computeSyncCursor,
  normalizeEffort,
  normalizeMemoryRecord,
  normalizePersonaRecord,
  parseSyncQuery,
  readJsonBody,
  sanitizeBridgeErrorMessage,
  sendJson,
} from "./httpHelpers.ts";
import { timingSafeEqualString } from "./networkAndCrypto.ts";
import {
  inferAgentIdFromModel,
  listUnifiedBridgeSessions,
  resolveUnifiedBridgeSession,
} from "./sessionStore.ts";
import {
  type BridgeSessionEventRecord,
  type BridgeSessionRecord,
  type LocalBridgeHandlers,
  type PairedDeviceToken,
  SESSION_TTL_MS,
} from "./types.ts";

export interface PublicBridgeRouteContext {
  readonly serverId: string;
  readonly hostName: string;
  readonly appVersion: string;
  readonly startedAtMs: number;
  readonly activeRunCount: number;
  readonly totalSessionCount: number;
  readonly hostPublicKey: string;
  readonly fingerprint: string;
  readonly maxBodyBytes: number;
  readonly pairingCode: string;
  readonly pairingExpiresAtMs: number;
  readonly signHostProof: (challenge: string) => string;
  readonly addPairedToken: (token: PairedDeviceToken) => void;
  readonly getInfo: () => LocalBridgeInfo;
}

function isLoopbackOrTailscaleAddress(rawAddr: string | undefined): boolean {
  if (!rawAddr) return false;
  const addr = rawAddr.trim().toLowerCase().replace(/^::ffff:/, "");
  if (addr === "127.0.0.1" || addr === "::1" || addr === "localhost") return true;
  // Tailscale CGNAT range: 100.64.0.0/10 (100.64.0.0 - 100.127.255.255)
  const parts = addr.split(".");
  if (parts.length === 4) {
    const a = Number.parseInt(parts[0] ?? "", 10);
    const b = Number.parseInt(parts[1] ?? "", 10);
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

/**
 * Handles unauthenticated preflight (`GET /health`, `/api/health`, `/api/info`),
 * loopback/Tailscale discovery & auto-pair (`/auth/tailnet-status`, `/auth/tailnet-pair`),
 * and pairing code redemption (`POST /api/pair/redeem`).
 */
export async function handlePublicBridgeRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  ctx: PublicBridgeRouteContext,
): Promise<boolean> {
  if (
    req.method === "GET" &&
    (pathname === "/health" || pathname === "/api/health" || pathname === "/api/info")
  ) {
    const challengeHeader = req.headers["x-psionic-challenge"];
    const challenge =
      typeof challengeHeader === "string" && challengeHeader.trim().length > 0
        ? challengeHeader.trim().slice(0, 128)
        : crypto.randomBytes(12).toString("hex");
    const proof = ctx.signHostProof(challenge);

    const payload: BridgeHealthPayload = {
      id: ctx.serverId,
      hostName: ctx.hostName,
      version: ctx.appVersion,
      pid: process.pid,
      uptimeMs: Date.now() - ctx.startedAtMs,
      activeSessions: ctx.activeRunCount,
      totalSessions: ctx.totalSessionCount,
      hostPublicKey: ctx.hostPublicKey,
      fingerprint: ctx.fingerprint,
      capabilities: ["acp", "workspace-git", "sessions"],
    };
    sendJson(res, 200, payload, {
      "X-Psionic-Server-Id": ctx.serverId,
      "X-Psionic-Host-Key": ctx.hostPublicKey,
      "X-Psionic-Host-Proof": proof,
    });
    return true;
  }

  if (req.method === "GET" && pathname === "/auth/tailnet-status") {
    const info = ctx.getInfo();
    const admitted = isLoopbackOrTailscaleAddress(req.socket?.remoteAddress);
    const tailnetUrls = info.candidateUrls
      .filter((c) => c.kind === "tailscale")
      .map((c) => c.url);
    sendJson(res, 200, {
      ok: true,
      hostId: info.serverId,
      hostName: info.hostName,
      version: info.version,
      candidateUrls: info.candidateUrls,
      tailnetUrls,
      tailnetAdmitted: admitted,
      ...(admitted ? {} : { refused: "Pairing code required outside loopback/Tailscale." }),
    });
    return true;
  }

  if (req.method === "POST" && pathname === "/auth/tailnet-pair") {
    if (!isLoopbackOrTailscaleAddress(req.socket?.remoteAddress)) {
      sendJson(res, 403, {
        ok: false,
        message: "Tailnet auto-pair is restricted to loopback or Tailscale connections.",
      });
      return true;
    }
    const body = (await readJsonBody(req, ctx.maxBodyBytes)) as {
      deviceName?: string;
    };
    const deviceId = `dev_${crypto.randomBytes(8).toString("hex")}`;
    const sessionToken = `oa_pair_${crypto.randomBytes(24).toString("hex")}`;
    const expiresAtMs = Date.now() + SESSION_TTL_MS;
    const deviceName =
      typeof body?.deviceName === "string" && body.deviceName.trim()
        ? body.deviceName.trim().slice(0, 80)
        : "OpenAgents Mobile";

    ctx.addPairedToken({
      deviceId,
      deviceName,
      token: sessionToken,
      expiresAtMs,
    });

    const info = ctx.getInfo();
    sendJson(res, 200, {
      ok: true,
      serverId: info.serverId,
      hostName: info.hostName,
      version: info.version,
      deviceId,
      sessionToken,
      expiresAt: new Date(expiresAtMs).toISOString(),
      hostPublicKey: info.hostPublicKey,
      fingerprint: info.fingerprint,
      candidateUrls: info.candidateUrls,
    });
    return true;
  }

  if (req.method === "POST" && pathname === "/api/pair/redeem") {
    const body = (await readJsonBody(req, ctx.maxBodyBytes)) as {
      code?: string;
      deviceName?: string;
    };
    const submitted = typeof body.code === "string" ? body.code.trim().toUpperCase() : "";
    if (!submitted) {
      sendJson(res, 400, { ok: false, message: "Pairing code is required." });
      return true;
    }
    if (Date.now() > ctx.pairingExpiresAtMs) {
      sendJson(res, 401, {
        ok: false,
        message: "Pairing code expired. Rotate code on Desktop.",
      });
      return true;
    }
    if (!timingSafeEqualString(submitted, ctx.pairingCode)) {
      sendJson(res, 401, { ok: false, message: "Invalid pairing code." });
      return true;
    }

    const deviceId = `dev_${crypto.randomBytes(8).toString("hex")}`;
    const sessionToken = `oa_pair_${crypto.randomBytes(24).toString("hex")}`;
    const expiresAtMs = Date.now() + SESSION_TTL_MS;
    const deviceName =
      typeof body.deviceName === "string" && body.deviceName.trim()
        ? body.deviceName.trim().slice(0, 80)
        : "OpenAgents Mobile";

    ctx.addPairedToken({
      deviceId,
      deviceName,
      token: sessionToken,
      expiresAtMs,
    });

    const info = ctx.getInfo();
    sendJson(res, 200, {
      ok: true,
      serverId: info.serverId,
      hostName: info.hostName,
      version: info.version,
      deviceId,
      sessionToken,
      expiresAt: new Date(expiresAtMs).toISOString(),
      hostPublicKey: info.hostPublicKey,
      fingerprint: info.fingerprint,
      candidateUrls: info.candidateUrls,
    });
    return true;
  }

  return false;
}

export interface IdempotencyCacheEntry {
  readonly status: number;
  readonly body: Record<string, unknown>;
  readonly expiresAtMs: number;
}

export interface BridgeRouteContext {
  readonly handlers: LocalBridgeHandlers;
  readonly sessionDb?: DesktopSessionDb;
  readonly hostName: string;
  readonly appVersion: string;
  readonly defaultCwd: string;
  readonly maxBodyBytes: number;
  readonly activeRuns: Set<string>;
  readonly incrementTotalTurns: () => void;
  readonly sessions: Map<string, BridgeSessionRecord>;
  readonly runToSession: Map<string, { readonly sessionId: string; readonly turnNumber: number }>;
  readonly idempotencyCache?: Map<string, Promise<IdempotencyCacheEntry>>;
  readonly sseClients: Set<ServerResponse>;
  readonly sessionSseClients: Map<string, Set<ServerResponse>>;
  readonly appendSessionEvent: (
    session: BridgeSessionRecord,
    partial: Omit<BridgeSessionEventRecord, "seq" | "sessionID" | "timestamp">,
  ) => BridgeSessionEventRecord;
  readonly saveSessions: () => void;
  readonly broadcastEvent: (ev: AgyStreamEvent) => void;
  readonly toSessionSummary: (rec: BridgeSessionRecord) => Record<string, unknown>;
}

/**
 * Handles `/api/acp/*`, `/api/cloud-agent/config`, `/api/workspace/*`, and `/api/antigravity/*`.
 * Returns `true` if a route matched and handled the response.
 */
export async function handleAcpAndWorkspaceRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  ctx: BridgeRouteContext,
): Promise<boolean> {
  const { pathname } = url;

  if (req.method === "GET" && pathname === "/api/acp/events") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
    });
    res.write(": connected\n\n");
    ctx.sseClients.add(res);
    const cleanupSse = () => {
      ctx.sseClients.delete(res);
    };
    req.on("close", cleanupSse);
    res.on("close", cleanupSse);
    res.on("error", cleanupSse);
    return true;
  }

  if (req.method === "GET" && pathname === "/api/cloud-agent/config") {
    if (!ctx.handlers.getCloudAgentConfig) {
      sendJson(res, 200, { url: "", token: "" });
      return true;
    }
    sendJson(res, 200, await ctx.handlers.getCloudAgentConfig());
    return true;
  }

  if (req.method === "GET" && pathname === "/api/acp/status") {
    sendJson(res, 200, await ctx.handlers.getAgyStatus());
    return true;
  }

  if (req.method === "GET" && pathname === "/api/acp/agents") {
    sendJson(res, 200, await ctx.handlers.listAcpAgents());
    return true;
  }

  if (req.method === "POST" && pathname === "/api/acp/turns") {
    const body = (await readJsonBody(req, ctx.maxBodyBytes)) as AgyTurnRequest;
    if (!body || typeof body.runId !== "string" || typeof body.prompt !== "string") {
      sendJson(res, 400, { ok: false, error: "Invalid turn request" });
      return true;
    }
    ctx.activeRuns.add(body.runId);
    ctx.incrementTotalTurns();

    const sessionId = body.threadId || `sess_${crypto.randomBytes(6).toString("hex")}`;
    let session = ctx.sessions.get(sessionId);
    const nowIso = new Date().toISOString();
    if (!session) {
      session = {
        id: sessionId,
        title: body.prompt.trim().slice(0, 64) || "Desktop chat",
        cwd: body.cwd || ctx.defaultCwd,
        agentId: inferAgentIdFromModel(body.model, body.agentId),
        model: body.model || "google/gemini-4-neon",
        status: "running",
        createdAt: nowIso,
        updatedAt: nowIso,
        turnCount: 0,
        permissionMode: "bypassPermissions",
        reasoningEffort: body.effort ?? "medium",
        conversationId: body.conversationId,
        nextSeq: 1,
        events: [],
      };
      ctx.sessions.set(sessionId, session);
    }
    session.status = "running";
    session.activeRunId = body.runId;
    session.turnCount += 1;
    if (typeof body.agentId === "string" && body.agentId.trim()) {
      session.agentId = body.agentId.trim();
    }
    if (body.model) session.model = body.model;
    if (body.cwd) session.cwd = body.cwd;
    ctx.runToSession.set(body.runId, { sessionId, turnNumber: session.turnCount });
    ctx.appendSessionEvent(session, {
      type: "turn_start",
      turnNumber: session.turnCount,
      prompt: body.prompt,
    });
    ctx.saveSessions();

    const result = await ctx.handlers.startAgyTurn(body, (ev) => {
      ctx.broadcastEvent(ev);
    });
    if (!result.ok) {
      ctx.activeRuns.delete(body.runId);
      session.status = "idle";
      ctx.runToSession.delete(body.runId);
    }
    sendJson(res, 200, result);
    return true;
  }

  const cancelMatch = /^\/api\/acp\/turns\/([^/]+)\/cancel$/.exec(pathname);
  if (req.method === "POST" && cancelMatch && cancelMatch[1]) {
    const runId = decodeURIComponent(cancelMatch[1]);
    const ok = ctx.handlers.cancelAgyTurn(runId);
    if (ok) ctx.activeRuns.delete(runId);
    sendJson(res, 200, { ok });
    return true;
  }

  if (req.method === "POST" && pathname === "/api/workspace/inspect") {
    const body = (await readJsonBody(req, ctx.maxBodyBytes)) as { cwd?: string };
    sendJson(
      res,
      200,
      await ctx.handlers.inspectWorkspace(typeof body.cwd === "string" ? body.cwd : ""),
    );
    return true;
  }

  if (req.method === "POST" && pathname === "/api/workspace/switch-branch") {
    const body = (await readJsonBody(req, ctx.maxBodyBytes)) as {
      cwd?: string;
      branch?: string;
      create?: boolean;
    };
    if (typeof body.cwd !== "string" || typeof body.branch !== "string") {
      sendJson(res, 400, { ok: false, error: "Invalid arguments" });
      return true;
    }
    sendJson(
      res,
      200,
      await ctx.handlers.switchGitBranch(body.cwd, body.branch, body.create === true),
    );
    return true;
  }

  if (req.method === "POST" && pathname === "/api/workspace/create-worktree") {
    const body = (await readJsonBody(req, ctx.maxBodyBytes)) as {
      cwd?: string;
      baseBranch?: string;
    };
    if (typeof body.cwd !== "string") {
      sendJson(res, 400, { ok: false, error: "Invalid cwd" });
      return true;
    }
    sendJson(
      res,
      200,
      await ctx.handlers.createGitWorktree(
        body.cwd,
        typeof body.baseBranch === "string" ? body.baseBranch : undefined,
      ),
    );
    return true;
  }

  if (
    req.method === "GET" &&
    pathname === "/api/antigravity/conversations" &&
    ctx.handlers.listAntigravityConversations
  ) {
    const q = url.searchParams.get("q") ?? undefined;
    const limitRaw = url.searchParams.get("limit");
    const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined;
    sendJson(
      res,
      200,
      await ctx.handlers.listAntigravityConversations({
        query: q,
        limit: Number.isFinite(limit) ? limit : undefined,
      }),
    );
    return true;
  }

  if (
    req.method === "POST" &&
    pathname === "/api/antigravity/import" &&
    ctx.handlers.importAntigravityConversation
  ) {
    const body = (await readJsonBody(req, ctx.maxBodyBytes)) as { conversationId?: string };
    if (typeof body.conversationId !== "string" || !body.conversationId.trim()) {
      sendJson(res, 400, { ok: false, error: "conversationId is required" });
      return true;
    }
    sendJson(res, 200, await ctx.handlers.importAntigravityConversation(body.conversationId));
    return true;
  }

  if (
    req.method === "GET" &&
    pathname === "/api/psionic/models" &&
    ctx.handlers.listPsionicLocalModels
  ) {
    const snapshot = await ctx.handlers.listPsionicLocalModels();
    sendJson(res, 200, { ok: true, ...snapshot });
    return true;
  }

  const psionicModelActionMatch =
    /^\/api\/psionic\/models\/(.+?)\/(download|pause|load|unload|upgrade|redownload)$/.exec(
      pathname,
    );
  if (req.method === "POST" && psionicModelActionMatch && psionicModelActionMatch[1]) {
    let modelId: string;
    try {
      modelId = decodeURIComponent(psionicModelActionMatch[1]);
    } catch {
      sendJson(res, 400, { ok: false, error: "Invalid model id" });
      return true;
    }
    const action = psionicModelActionMatch[2];
    if (action === "download" && ctx.handlers.downloadPsionicModel) {
      const result = await ctx.handlers.downloadPsionicModel(modelId);
      sendJson(res, result.ok ? 200 : 400, result);
      return true;
    }
    if (action === "pause" && ctx.handlers.pausePsionicModelDownload) {
      const result = await ctx.handlers.pausePsionicModelDownload(modelId);
      sendJson(res, result.ok ? 200 : 400, result);
      return true;
    }
    if (action === "load" && ctx.handlers.loadPsionicModel) {
      const result = await ctx.handlers.loadPsionicModel(modelId);
      sendJson(res, result.ok ? 200 : 400, result);
      return true;
    }
    if (action === "unload" && ctx.handlers.unloadPsionicModel) {
      const result = await ctx.handlers.unloadPsionicModel(modelId);
      sendJson(res, result.ok ? 200 : 400, result);
      return true;
    }
    if (action === "upgrade" && ctx.handlers.upgradePsionicModel) {
      const result = await ctx.handlers.upgradePsionicModel(modelId);
      sendJson(res, result.ok ? 200 : 400, result);
      return true;
    }
    if (action === "redownload" && ctx.handlers.redownloadPsionicModel) {
      const body = (await readJsonBody(req, ctx.maxBodyBytes)) as { cleanAll?: unknown } | null;
      const result = await ctx.handlers.redownloadPsionicModel(modelId, {
        cleanAll: Boolean(body && typeof body === "object" && body.cleanAll === true),
      });
      sendJson(res, result.ok ? 200 : 400, result);
      return true;
    }
  }

  const psionicModelDeleteMatch = /^\/api\/psionic\/models\/(.+)$/.exec(pathname);
  if (
    req.method === "DELETE" &&
    psionicModelDeleteMatch &&
    psionicModelDeleteMatch[1] &&
    ctx.handlers.deletePsionicModel
  ) {
    let modelId: string;
    try {
      modelId = decodeURIComponent(psionicModelDeleteMatch[1]);
    } catch {
      sendJson(res, 400, { ok: false, error: "Invalid model id" });
      return true;
    }
    const result = await ctx.handlers.deletePsionicModel(modelId);
    sendJson(res, result.ok ? 200 : 400, result);
    return true;
  }

  return false;
}

/**
 * Handles `/api/routines/*`, `/api/memory`, and `/api/personas` mobile sync routes.
 */
export async function handleRoutinesMemoryPersonasRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  ctx: BridgeRouteContext,
): Promise<boolean> {
  const { pathname } = url;

  if (req.method === "GET" && pathname === "/api/routines" && ctx.handlers.listRoutines) {
    const routines = await ctx.handlers.listRoutines();
    sendJson(res, 200, { ok: true, routines });
    return true;
  }

  if (req.method === "POST" && pathname === "/api/routines" && ctx.handlers.upsertRoutine) {
    const body = await readJsonBody(req, ctx.maxBodyBytes);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      sendJson(res, 400, { ok: false, error: "Invalid routine payload" });
      return true;
    }
    const routine = await ctx.handlers.upsertRoutine(body);
    if (!routine) {
      sendJson(res, 400, { ok: false, error: "Invalid routine payload" });
      return true;
    }
    sendJson(res, 200, { ok: true, routine });
    return true;
  }

  const routineRunNowMatch = /^\/api\/routines\/([^/]+)\/run$/.exec(pathname);
  if (
    req.method === "POST" &&
    routineRunNowMatch &&
    routineRunNowMatch[1] &&
    ctx.handlers.runRoutineNow
  ) {
    let routineId: string;
    try {
      routineId = decodeURIComponent(routineRunNowMatch[1]);
    } catch {
      sendJson(res, 400, { ok: false, error: "Invalid routine id" });
      return true;
    }
    const body = (await readJsonBody(req, ctx.maxBodyBytes)) as { bypassGate?: unknown } | null;
    const bypassGate = Boolean(body && typeof body === "object" && body.bypassGate === true);
    const run = await ctx.handlers.runRoutineNow(routineId, { bypassGate });
    if (!run) {
      const existingRoutine =
        ctx.sessionDb?.getRoutine(routineId) ??
        (ctx.handlers.listRoutines
          ? (await ctx.handlers.listRoutines()).find((r) => r.id === routineId)
          : undefined);
      if (existingRoutine && !existingRoutine.deletedAt) {
        sendJson(res, 409, {
          ok: false,
          error: "Routine is already running",
          code: "ALREADY_RUNNING",
        });
        return true;
      }
      sendJson(res, 404, { ok: false, error: "Routine not found" });
      return true;
    }
    sendJson(res, 200, { ok: true, run });
    return true;
  }

  const routineRunsMatch = /^\/api\/routines\/([^/]+)\/runs$/.exec(pathname);
  if (
    req.method === "GET" &&
    routineRunsMatch &&
    routineRunsMatch[1] &&
    ctx.handlers.listRoutineRuns
  ) {
    let routineId: string;
    try {
      routineId = decodeURIComponent(routineRunsMatch[1]);
    } catch {
      sendJson(res, 400, { ok: false, error: "Invalid routine id" });
      return true;
    }
    const limitRaw = url.searchParams.get("limit");
    const parsedLimit = limitRaw ? Number.parseInt(limitRaw, 10) : 50;
    const limit = Number.isFinite(parsedLimit) ? Math.max(1, Math.min(200, parsedLimit)) : 50;
    const runs = await ctx.handlers.listRoutineRuns(routineId, limit);
    sendJson(res, 200, { ok: true, runs });
    return true;
  }

  const singleRoutineMatch = /^\/api\/routines\/([^/]+)$/.exec(pathname);
  if (singleRoutineMatch && singleRoutineMatch[1]) {
    let routineId: string;
    try {
      routineId = decodeURIComponent(singleRoutineMatch[1]);
    } catch {
      sendJson(res, 400, { ok: false, error: "Invalid routine id" });
      return true;
    }
    if (req.method === "GET" && ctx.handlers.listRoutines) {
      const routines = await ctx.handlers.listRoutines();
      const routine = routines.find((r) => r.id === routineId);
      if (!routine) {
        sendJson(res, 404, { ok: false, error: "Routine not found" });
        return true;
      }
      sendJson(res, 200, { ok: true, routine });
      return true;
    }
    if (req.method === "PATCH" && ctx.handlers.listRoutines && ctx.handlers.upsertRoutine) {
      const routines = await ctx.handlers.listRoutines();
      const existing = routines.find((r) => r.id === routineId);
      if (!existing) {
        sendJson(res, 404, { ok: false, error: "Routine not found" });
        return true;
      }
      const patch = await readJsonBody(req, ctx.maxBodyBytes);
      if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
        sendJson(res, 400, { ok: false, error: "Invalid routine update" });
        return true;
      }
      const updated = await ctx.handlers.upsertRoutine({
        ...existing,
        ...(patch as Record<string, unknown>),
        id: routineId,
      });
      if (!updated) {
        sendJson(res, 400, { ok: false, error: "Invalid routine update" });
        return true;
      }
      sendJson(res, 200, { ok: true, routine: updated });
      return true;
    }
    if (req.method === "DELETE" && ctx.handlers.deleteRoutine) {
      const deleted = await ctx.handlers.deleteRoutine(routineId);
      if (!deleted) {
        sendJson(res, 404, { ok: false, error: "Routine not found" });
        return true;
      }
      sendJson(res, 200, { ok: true, deleted: true, id: routineId });
      return true;
    }
  }

  const hasMemoryStore = Boolean(ctx.handlers.listMemoryItems || ctx.sessionDb);
  if (pathname === "/api/memory" && hasMemoryStore) {
    if (req.method === "GET") {
      const query = parseSyncQuery(url);
      const items = ctx.handlers.listMemoryItems
        ? await ctx.handlers.listMemoryItems(query)
        : ctx.sessionDb!.listMemoryItems(query);
      sendJson(res, 200, { ok: true, items, cursor: computeSyncCursor(items) });
      return true;
    }
    if (req.method === "PUT") {
      const body = await readJsonBody(req, ctx.maxBodyBytes);
      const rawList = Array.isArray(body)
        ? body
        : body && typeof body === "object" && Array.isArray((body as { items?: unknown }).items)
          ? (body as { items: unknown[] }).items
          : body && typeof body === "object" && "id" in (body as Record<string, unknown>)
            ? [body]
            : null;
      if (!rawList) {
        sendJson(res, 400, { ok: false, error: "Invalid memory payload" });
        return true;
      }
      const normalized: MemoryRecord[] = [];
      for (const entry of rawList) {
        const rec = normalizeMemoryRecord(entry);
        if (!rec) {
          sendJson(res, 400, { ok: false, error: "Invalid memory item" });
          return true;
        }
        normalized.push(rec);
      }
      const stored = ctx.handlers.upsertMemoryItems
        ? await ctx.handlers.upsertMemoryItems(normalized)
        : ctx.sessionDb!.upsertMemoryItems(normalized);
      sendJson(res, 200, {
        ok: true,
        items: stored,
        applied: stored.length,
        cursor: computeSyncCursor(stored),
      });
      return true;
    }
  }

  const memoryItemMatch = /^\/api\/memory\/([^/]+)$/.exec(pathname);
  if (memoryItemMatch && req.method === "DELETE" && hasMemoryStore) {
    const targetId = decodeURIComponent(memoryItemMatch[1]!);
    const existing = (
      ctx.handlers.listMemoryItems
        ? await ctx.handlers.listMemoryItems({ includeDeleted: true })
        : ctx.sessionDb!.listMemoryItems({ includeDeleted: true })
    ).find((item) => item.id === targetId);
    if (!existing) {
      sendJson(res, 404, { ok: false, error: "Memory item not found" });
      return true;
    }
    const nowMs = Date.now();
    const tombstone: MemoryRecord = {
      ...existing,
      updatedAt: Math.max(nowMs, existing.updatedAt + 1),
      deletedAt: nowMs,
    };
    const stored = ctx.handlers.upsertMemoryItems
      ? await ctx.handlers.upsertMemoryItems([tombstone])
      : ctx.sessionDb!.upsertMemoryItems([tombstone]);
    sendJson(res, 200, { ok: true, id: targetId, cursor: computeSyncCursor(stored) });
    return true;
  }

  const hasPersonasStore = Boolean(ctx.handlers.listPersonas || ctx.sessionDb);
  if (pathname === "/api/personas" && hasPersonasStore) {
    if (req.method === "GET") {
      const query = parseSyncQuery(url);
      const personas = ctx.handlers.listPersonas
        ? await ctx.handlers.listPersonas(query)
        : ctx.sessionDb!.listPersonas(query);
      sendJson(res, 200, { ok: true, personas, cursor: computeSyncCursor(personas) });
      return true;
    }
    if (req.method === "PUT") {
      const body = await readJsonBody(req, ctx.maxBodyBytes);
      const rawList = Array.isArray(body)
        ? body
        : body &&
            typeof body === "object" &&
            Array.isArray((body as { personas?: unknown }).personas)
          ? (body as { personas: unknown[] }).personas
          : body && typeof body === "object" && "id" in (body as Record<string, unknown>)
            ? [body]
            : null;
      if (!rawList) {
        sendJson(res, 400, { ok: false, error: "Invalid personas payload" });
        return true;
      }
      const normalized: AgentPersonaRecord[] = [];
      for (const entry of rawList) {
        const rec = normalizePersonaRecord(entry);
        if (!rec) {
          sendJson(res, 400, { ok: false, error: "Invalid persona record" });
          return true;
        }
        normalized.push(rec);
      }
      const stored = ctx.handlers.upsertPersonas
        ? await ctx.handlers.upsertPersonas(normalized)
        : ctx.sessionDb!.upsertPersonas(normalized);
      sendJson(res, 200, {
        ok: true,
        personas: stored,
        applied: stored.length,
        cursor: computeSyncCursor(stored),
      });
      return true;
    }
  }

  const personaItemMatch = /^\/api\/personas\/([^/]+)$/.exec(pathname);
  if (personaItemMatch && req.method === "DELETE" && hasPersonasStore) {
    const targetId = decodeURIComponent(personaItemMatch[1]!);
    const existing = (
      ctx.handlers.listPersonas
        ? await ctx.handlers.listPersonas({ includeDeleted: true })
        : ctx.sessionDb!.listPersonas({ includeDeleted: true })
    ).find((p) => p.id === targetId);
    if (!existing) {
      sendJson(res, 404, { ok: false, error: "Persona not found" });
      return true;
    }
    const nowMs = Date.now();
    const tombstone: AgentPersonaRecord = {
      ...existing,
      updatedAt: Math.max(nowMs, existing.updatedAt + 1),
      deletedAt: nowMs,
    };
    const stored = ctx.handlers.upsertPersonas
      ? await ctx.handlers.upsertPersonas([tombstone])
      : ctx.sessionDb!.upsertPersonas([tombstone]);
    sendJson(res, 200, { ok: true, id: targetId, cursor: computeSyncCursor(stored) });
    return true;
  }

  return false;
}

const IDEMPOTENCY_TTL_MS = 15 * 60 * 1000;
const IDEMPOTENCY_MAX_ENTRIES = 512;

function resolveIdempotencyKey(
  req: IncomingMessage,
  body: { clientMessageId?: unknown } | null | undefined,
): string | null {
  const headerRaw = req.headers["x-idempotency-key"];
  const headerVal =
    typeof headerRaw === "string"
      ? headerRaw.trim()
      : Array.isArray(headerRaw) && typeof headerRaw[0] === "string"
        ? headerRaw[0].trim()
        : "";
  if (headerVal.length > 0 && headerVal.length <= 200) return headerVal;
  const bodyVal = typeof body?.clientMessageId === "string" ? body.clientMessageId.trim() : "";
  if (bodyVal.length > 0 && bodyVal.length <= 200) return bodyVal;
  return null;
}

async function runWithIdempotency(
  cache: Map<string, Promise<IdempotencyCacheEntry>> | undefined,
  scopeKey: string | null,
  execute: () => Promise<{ readonly status: number; readonly body: Record<string, unknown> }>,
): Promise<{ readonly status: number; readonly body: Record<string, unknown> }> {
  if (!cache || !scopeKey) {
    return execute();
  }
  const existing = cache.get(scopeKey);
  if (existing) {
    const resolved = await existing;
    if (resolved.expiresAtMs > Date.now()) {
      return { status: resolved.status, body: resolved.body };
    }
    cache.delete(scopeKey);
  }

  // Prune oldest entries if bounded cache is full.
  while (cache.size >= IDEMPOTENCY_MAX_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    cache.delete(oldestKey);
  }

  const pending: Promise<IdempotencyCacheEntry> = execute()
    .then((result) => {
      if (result.status >= 500) {
        // Evict transient 5xx failures so Mobile DurableOutbox retries can recover.
        cache.delete(scopeKey);
      }
      return {
        status: result.status,
        body: result.body,
        expiresAtMs: Date.now() + IDEMPOTENCY_TTL_MS,
      };
    })
    .catch((err) => {
      cache.delete(scopeKey);
      throw err;
    });

  cache.set(scopeKey, pending);
  const finalResult = await pending;
  return { status: finalResult.status, body: finalResult.body };
}

async function resolveDefaultModelForAgent(
  handlers: LocalBridgeHandlers,
  agentId: string,
): Promise<string> {
  try {
    const agents = await handlers.listAcpAgents();
    const match = agents.find((a) => a.id === agentId);
    if (match?.defaultModel && match.defaultModel.trim()) {
      return match.defaultModel.trim();
    }
    const firstModel = match?.models?.[0]?.id;
    if (typeof firstModel === "string" && firstModel.trim()) {
      return firstModel.trim();
    }
  } catch {
    // Fall through to safe default.
  }
  return isAntigravityAgentId(agentId) ? "google/gemini-4-neon" : "";
}

/**
 * Handles `/api/capabilities` and `/api/session/*` mobile compatibility routes.
 */
export async function handleMobileSessionRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  ctx: BridgeRouteContext,
): Promise<boolean> {
  const { pathname } = url;

  if (req.method === "GET" && pathname === "/api/capabilities") {
    const [agyStatus, agents] = await Promise.all([
      ctx.handlers.getAgyStatus().catch(() => null),
      ctx.handlers.listAcpAgents().catch(() => []),
    ]);
    const agentModels = agents.flatMap((a) =>
      a.models.map((m) => ({
        id: m.id,
        label: m.label,
        provider: a.id,
      })),
    );
    const models =
      agentModels.length > 0
        ? agentModels
        : (agyStatus?.models ?? []).map((m) => ({
            id: m.id,
            label: m.label,
            provider: "antigravity",
          }));
    sendJson(res, 200, {
      ok: true,
      hostKind: "openagents-desktop",
      hostName: ctx.hostName,
      version: ctx.appVersion,
      defaultCwd: agyStatus?.defaultCwd ?? ctx.defaultCwd,
      defaultModel: models[0]?.id ?? "google/gemini-4-neon",
      models,
      agents,
      routines: Boolean(ctx.handlers.listRoutines),
      memory: Boolean(ctx.handlers.listMemoryItems || ctx.sessionDb),
      personas: Boolean(ctx.handlers.listPersonas || ctx.sessionDb),
      plugins: [],
      skills: [],
    });
    return true;
  }

  if (req.method === "GET" && pathname === "/api/session") {
    const limitRaw = url.searchParams.get("limit");
    const limit = limitRaw ? Math.max(1, Math.min(200, Number.parseInt(limitRaw, 10) || 40)) : 40;
    const sessions = listUnifiedBridgeSessions({
      sessions: ctx.sessions,
      sessionDb: ctx.sessionDb,
      defaultCwd: ctx.defaultCwd,
    })
      .filter((s) => !s.archived)
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .slice(0, limit)
      .map((s) => ctx.toSessionSummary(s));
    sendJson(res, 200, { ok: true, sessions });
    return true;
  }

  if (req.method === "POST" && pathname === "/api/session") {
    const body = (await readJsonBody(req, ctx.maxBodyBytes)) as {
      clientMessageId?: string;
      title?: string;
      cwd?: string;
      agentId?: string;
      model?: string;
      permissionMode?: string;
      reasoningEffort?: string;
    };
    const idemKey = resolveIdempotencyKey(req, body);
    const result = await runWithIdempotency(
      ctx.idempotencyCache,
      idemKey ? `POST:/api/session:${idemKey}` : null,
      async () => {
        const nowIso = new Date().toISOString();
        const id = `oa_sess_${crypto.randomBytes(6).toString("hex")}`;
        const requestedModel = body.model?.trim() || "";
        const agentId = inferAgentIdFromModel(requestedModel, body.agentId);
        const model =
          requestedModel || (await resolveDefaultModelForAgent(ctx.handlers, agentId));
        const rec: BridgeSessionRecord = {
          id,
          title: body.title?.trim() || "New chat",
          cwd: body.cwd?.trim() || ctx.defaultCwd,
          agentId,
          model,
          status: "idle",
          createdAt: nowIso,
          updatedAt: nowIso,
          turnCount: 0,
          permissionMode: body.permissionMode?.trim() || "bypassPermissions",
          reasoningEffort: normalizeEffort(body.reasoningEffort),
          nextSeq: 1,
          events: [],
        };
        ctx.sessions.set(id, rec);
        ctx.saveSessions();
        return { status: 200, body: { ok: true, session: ctx.toSessionSummary(rec) } };
      },
    );
    sendJson(res, result.status, result.body);
    return true;
  }

  const logMatch = /^\/api\/session\/([^/]+)\/log$/.exec(pathname);
  if (req.method === "GET" && logMatch && logMatch[1]) {
    const sessionId = decodeURIComponent(logMatch[1]);
    const session = resolveUnifiedBridgeSession({
      sessionId,
      sessions: ctx.sessions,
      sessionDb: ctx.sessionDb,
      defaultCwd: ctx.defaultCwd,
    });
    if (!session) {
      sendJson(res, 404, { ok: false, error: "Session not found" });
      return true;
    }
    const afterRaw = url.searchParams.get("after");
    const afterFromQuery = afterRaw ? Number.parseInt(afterRaw, 10) || 0 : 0;
    const lastEventIdRaw = req.headers["last-event-id"];
    const lastEventIdStr =
      typeof lastEventIdRaw === "string"
        ? lastEventIdRaw.trim()
        : Array.isArray(lastEventIdRaw) && typeof lastEventIdRaw[0] === "string"
          ? lastEventIdRaw[0].trim()
          : "";
    const afterFromHeader = lastEventIdStr ? Number.parseInt(lastEventIdStr, 10) || 0 : 0;
    const afterSeq = Math.max(0, afterFromQuery, afterFromHeader);
    const follow = url.searchParams.get("follow") === "true";

    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      Connection: follow ? "keep-alive" : "close",
    });

    for (const ev of session.events) {
      if (ev.seq > afterSeq) {
        res.write(`id: ${ev.seq}\nevent: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
      }
    }

    if (!follow) {
      res.end();
      return true;
    }

    let set = ctx.sessionSseClients.get(sessionId);
    if (!set) {
      set = new Set();
      ctx.sessionSseClients.set(sessionId, set);
    }
    set.add(res);
    const cleanupSessionSse = () => {
      set?.delete(res);
    };
    req.on("close", cleanupSessionSse);
    res.on("close", cleanupSessionSse);
    res.on("error", cleanupSessionSse);
    return true;
  }

  const promptMatch = /^\/api\/session\/([^/]+)\/prompt$/.exec(pathname);
  if (req.method === "POST" && promptMatch && promptMatch[1]) {
    const sessionId = decodeURIComponent(promptMatch[1]);
    const body = (await readJsonBody(req, ctx.maxBodyBytes)) as {
      clientMessageId?: string;
      prompt?: string;
      agentId?: string;
      model?: string;
      effort?: string;
    };
    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    if (!prompt) {
      sendJson(res, 400, { ok: false, error: "Prompt is required" });
      return true;
    }
    const idemKey = resolveIdempotencyKey(req, body);
    const result = await runWithIdempotency(
      ctx.idempotencyCache,
      idemKey ? `POST:/api/session/${sessionId}/prompt:${idemKey}` : null,
      async () => {
        let session = ctx.sessions.get(sessionId);
        if (!session) {
          const unified = resolveUnifiedBridgeSession({
            sessionId,
            sessions: ctx.sessions,
            sessionDb: ctx.sessionDb,
            defaultCwd: ctx.defaultCwd,
          });
          if (unified) {
            session = unified;
            ctx.sessions.set(sessionId, session);
          }
        }
        if (!session) {
          const nowIso = new Date().toISOString();
          const initialAgentId =
            typeof body.agentId === "string" && body.agentId.trim()
              ? body.agentId.trim()
              : inferAgentIdFromModel(body.model);
          const initialModel =
            (typeof body.model === "string" && body.model.trim()) ||
            (await resolveDefaultModelForAgent(ctx.handlers, initialAgentId));
          session = {
            id: sessionId,
            title: sessionId === "autopilot-main" ? "Autopilot" : "New chat",
            cwd: ctx.defaultCwd,
            agentId: initialAgentId,
            model: initialModel,
            status: "idle",
            createdAt: nowIso,
            updatedAt: nowIso,
            turnCount: 0,
            permissionMode: "bypassPermissions",
            reasoningEffort: "medium",
            nextSeq: 1,
            events: [],
          };
          ctx.sessions.set(sessionId, session);
        }

        const runId = `run_${crypto.randomBytes(6).toString("hex")}`;
        ctx.activeRuns.add(runId);
        ctx.incrementTotalTurns();
        session.turnCount += 1;
        session.status = "running";
        session.activeRunId = runId;
        if (session.id === "autopilot-main") {
          session.title = "Autopilot";
        } else if (session.title === "New chat") {
          session.title = prompt.slice(0, 64);
        }
        const prevAgentId = session.agentId ?? "antigravity";
        const requestedAgentId =
          typeof body.agentId === "string" && body.agentId.trim() ? body.agentId.trim() : null;
        const agentChanged = Boolean(requestedAgentId && requestedAgentId !== prevAgentId);
        if (requestedAgentId) {
          session.agentId = requestedAgentId;
        }
        if (agentChanged) {
          // Never pass an ACP conversationId from a different harness into the newly selected harness.
          session.conversationId = undefined;
        }
        if (typeof body.model === "string" && body.model.trim()) {
          session.model = body.model.trim();
        } else if (agentChanged && requestedAgentId) {
          session.model = await resolveDefaultModelForAgent(ctx.handlers, requestedAgentId);
        }
        if (body.effort) session.reasoningEffort = normalizeEffort(body.effort);

        const startEv = ctx.appendSessionEvent(session, {
          type: "turn_start",
          turnNumber: session.turnCount,
          prompt,
        });
        ctx.runToSession.set(runId, { sessionId, turnNumber: session.turnCount });
        ctx.saveSessions();

        const turnReq: AgyTurnRequest = {
          runId,
          threadId: sessionId,
          agentId: session.agentId || inferAgentIdFromModel(session.model),
          prompt,
          cwd: session.cwd,
          model: session.model,
          effort: session.reasoningEffort,
          ...(session.conversationId ? { conversationId: session.conversationId } : {}),
        };
        const startResult = await ctx.handlers.startAgyTurn(turnReq, (ev) => {
          ctx.broadcastEvent(ev);
        });
        if (!startResult.ok) {
          ctx.activeRuns.delete(runId);
          session.status = "idle";
          session.activeRunId = undefined;
          ctx.runToSession.delete(runId);
          const sanitizedError = sanitizeBridgeErrorMessage(
            startResult.error ?? "Failed to start turn",
          );
          ctx.appendSessionEvent(session, {
            type: "turn_error",
            turnNumber: session.turnCount,
            error: sanitizedError,
          });
          ctx.saveSessions();
          return { status: 500, body: { ok: false, error: sanitizedError } };
        }
        return {
          status: 200,
          body: {
            accepted: true,
            turnNumber: session.turnCount,
            startSeq: startEv.seq,
            runId,
          },
        };
      },
    );
    sendJson(res, result.status, result.body);
    return true;
  }

  const configMatch = /^\/api\/session\/([^/]+)\/config$/.exec(pathname);
  if (req.method === "POST" && configMatch && configMatch[1]) {
    const sessionId = decodeURIComponent(configMatch[1]);
    let session = ctx.sessions.get(sessionId);
    if (!session) {
      const unified = resolveUnifiedBridgeSession({
        sessionId,
        sessions: ctx.sessions,
        sessionDb: ctx.sessionDb,
        defaultCwd: ctx.defaultCwd,
      });
      if (unified) {
        session = unified;
        ctx.sessions.set(sessionId, session);
      }
    }
    if (!session) {
      sendJson(res, 404, { ok: false, error: "Session not found" });
      return true;
    }
    const body = (await readJsonBody(req, ctx.maxBodyBytes)) as {
      agentId?: string;
      model?: string;
      permissionMode?: string;
      reasoningEffort?: string;
      title?: string;
    };
    const prevAgentId = session.agentId ?? "antigravity";
    const nextAgentId =
      typeof body.agentId === "string" && body.agentId.trim()
        ? body.agentId.trim()
        : prevAgentId;
    const agentChanged = nextAgentId !== prevAgentId;
    session.agentId = nextAgentId;
    if (agentChanged) {
      // Never pass an ACP conversationId from a different harness into the newly selected harness.
      session.conversationId = undefined;
    }
    if (typeof body.model === "string" && body.model.trim()) {
      session.model = body.model.trim();
    } else if (agentChanged) {
      session.model = await resolveDefaultModelForAgent(ctx.handlers, nextAgentId);
    }
    if (typeof body.permissionMode === "string" && body.permissionMode.trim()) {
      session.permissionMode = body.permissionMode.trim();
    }
    if (typeof body.reasoningEffort === "string" && body.reasoningEffort.trim()) {
      session.reasoningEffort = normalizeEffort(body.reasoningEffort);
    }
    if (session.id === "autopilot-main") {
      session.title = "Autopilot";
    } else if (typeof body.title === "string" && body.title.trim()) {
      session.title = body.title.trim();
    }
    session.updatedAt = new Date().toISOString();
    ctx.saveSessions();
    sendJson(res, 200, { ok: true, session: ctx.toSessionSummary(session) });
    return true;
  }

  const abortMatch = /^\/api\/session\/([^/]+)\/abort$/.exec(pathname);
  if (req.method === "POST" && abortMatch && abortMatch[1]) {
    const sessionId = decodeURIComponent(abortMatch[1]);
    const session = ctx.sessions.get(sessionId);
    let interrupted = false;
    if (session?.activeRunId) {
      const abortedRunId = session.activeRunId;
      // Detach aborted run BEFORE cancelAgyTurn so a late `done(cancelled: true)` event
      // from the cancelled subprocess never double-emits `turn_aborted` onto a follow-up turn.
      ctx.runToSession.delete(abortedRunId);
      ctx.activeRuns.delete(abortedRunId);
      session.status = "idle";
      session.activeRunId = undefined;
      interrupted = ctx.handlers.cancelAgyTurn(abortedRunId);
      ctx.appendSessionEvent(session, {
        type: "turn_aborted",
        turnNumber: session.turnCount,
      });
      ctx.saveSessions();
    }
    sendJson(res, 200, { ok: true, interrupted });
    return true;
  }

  const archiveMatch = /^\/api\/session\/([^/]+)\/archive$/.exec(pathname);
  if (req.method === "POST" && archiveMatch && archiveMatch[1]) {
    const sessionId = decodeURIComponent(archiveMatch[1]);
    const session = ctx.sessions.get(sessionId);
    if (session) {
      session.archived = true;
      ctx.saveSessions();
    }
    sendJson(res, 200, { ok: true });
    return true;
  }

  const singleSessionMatch = /^\/api\/session\/([^/]+)$/.exec(pathname);
  if (singleSessionMatch && singleSessionMatch[1]) {
    const sessionId = decodeURIComponent(singleSessionMatch[1]);
    if (req.method === "GET") {
      const session = resolveUnifiedBridgeSession({
        sessionId,
        sessions: ctx.sessions,
        sessionDb: ctx.sessionDb,
        defaultCwd: ctx.defaultCwd,
      });
      if (!session) {
        sendJson(res, 404, { ok: false, error: "Session not found" });
        return true;
      }
      sendJson(res, 200, { ok: true, session: ctx.toSessionSummary(session) });
      return true;
    }
    if (req.method === "DELETE") {
      ctx.sessions.delete(sessionId);
      ctx.sessionDb?.deleteBridgeSession(sessionId);
      ctx.saveSessions();
      sendJson(res, 200, { ok: true });
      return true;
    }
  }

  return false;
}
