// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
import fs from "node:fs"
import path from "node:path"
import { Effect, FileSystem, Path, PlatformError } from "effect"

/**
 * Effect-native materializer for the self-contained detached runner daemon script
 * (`<stateRootDir>/bin/openagents-runner-daemon.cjs`).
 */
export function ensureDetachedRunnerDaemonScriptEffect(
  stateRootDir: string
): Effect.Effect<string, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const binDir = pathSvc.join(pathSvc.resolve(stateRootDir), "bin")
    yield* fileSys.makeDirectory(binDir, { recursive: true, mode: 0o700 })
    const scriptPath = pathSvc.join(binDir, "openagents-runner-daemon.cjs")
    yield* fileSys.writeFileString(scriptPath, DETACHED_RUNNER_DAEMON_SOURCE, { mode: 0o600 })
    return scriptPath
  })
}

/**
 * Materializes the self-contained detached runner daemon script outside `app.asar`
 * (`<stateRootDir>/bin/openagents-runner-daemon.cjs`) so active runners survive
 * Electron restarts and `.app` bundle swaps without touching `app.asar`.
 */
export function ensureDetachedRunnerDaemonScript(stateRootDir: string): string {
  const binDir = path.join(path.resolve(stateRootDir), "bin")
  fs.mkdirSync(binDir, { recursive: true, mode: 0o700 })
  const scriptPath = path.join(binDir, "openagents-runner-daemon.cjs")
  fs.writeFileSync(scriptPath, DETACHED_RUNNER_DAEMON_SOURCE, { mode: 0o600 })
  return scriptPath
}

export const DETACHED_RUNNER_DAEMON_SOURCE = `"use strict";
const { spawn } = require("node:child_process");
const { randomUUID, timingSafeEqual } = require("node:crypto");
const fsp = require("node:fs/promises");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline");

const DEFAULT_WARM_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const DEFAULT_UNDRIVEN_IDLE_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_MAX_WARM_PROCESSES = 2;
const SWEEP_INTERVAL_MS = 1000;
const MAX_HANDLED_IDS = 512;

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === "EPERM");
  }
}

async function pathExists(filePath) {
  try {
    await fsp.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function writeJsonAtomic(filePath, value) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tmp = filePath + ".tmp-" + process.pid + "-" + randomUUID().slice(0, 8);
  await fsp.writeFile(tmp, JSON.stringify(value, null, 2) + "\\n", { mode: 0o600 });
  await fsp.rename(tmp, filePath);
}

async function readJsonSafe(filePath) {
  try {
    if (!(await pathExists(filePath))) return null;
    return JSON.parse(await fsp.readFile(filePath, "utf8"));
  } catch (err) { logDaemonIgnored("parse", err); return null; }
}

function safeTokenCompare(expected, headerVal) {
  if (typeof headerVal !== "string" || !headerVal.startsWith("Bearer ")) return false;
  const candidate = headerVal.slice(7);
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(candidate, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

const logDaemonIgnored = (context, err) => {
  if (process.env.OA_RUNNER_DEBUG === "1") {
    process.stderr.write("[detached-runner:" + context + "] " + (err instanceof Error ? err.message : String(err)) + "\\n");
  }
};

class DaemonRunner {
  constructor(boot) {
    this.runnerId = boot.runnerId;
    this.bearerToken = boot.bearerToken;
    this.version = boot.version;
    this.stateRootDir = path.resolve(boot.stateRootDir);
    this.socketDir = path.resolve(boot.socketDir || os.tmpdir());
    this.warmIdleTimeoutMs = boot.warmIdleTimeoutMs ?? DEFAULT_WARM_IDLE_TIMEOUT_MS;
    this.undrivenIdleTimeoutMs = boot.undrivenIdleTimeoutMs ?? DEFAULT_UNDRIVEN_IDLE_TIMEOUT_MS;
    this.maxWarmProcesses = boot.maxWarmProcesses ?? DEFAULT_MAX_WARM_PROCESSES;

    this.outboxRoot = path.join(this.stateRootDir, "session-event-outbox");
    this.runnerOutboxDir = path.join(this.outboxRoot, this.runnerId);
    this.handledRoot = path.join(this.stateRootDir, "handled-messages");

    this.eventsPath = path.join(this.runnerOutboxDir, "events.ndjson");
    this.ackPath = path.join(this.runnerOutboxDir, "acked.json");
    this.metaPath = path.join(this.runnerOutboxDir, "meta.json");
    this.pendingPath = path.join(this.runnerOutboxDir, "pending-requests.json");

    const shortTag = this.runnerId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 12) + "-" + process.pid;
    this.runnerSocketPath = path.join(this.socketDir, "oar-" + shortTag + ".sock");
    this.frontendSocketPath = path.join(this.socketDir, "oaf-" + shortTag + ".sock");

    this.nextSeq = 1;
    this.ackedSeq = 0;
    this.sessions = new Map();
    this.pendingRequests = new Map();
    this.handledCache = new Map();
    this.frontendSockets = new Set();
    this.runnerSockets = new Set();
    this._ioChain = Promise.resolve();
    this._sweeping = false;

    this.startedAtMs = Date.now();
    this.supersededAtMs = null;
    this.stoppingAtMs = null;
    this.isShuttingDown = false;
    this.frontendServicesStopped = false;
    this.undrivenIdleSince = null;
  }

  enqueueIo(fn) {
    const next = this._ioChain.then(fn, fn);
    this._ioChain = next.catch((err) => logDaemonIgnored("io", err));
    return next;
  }

  async init() {
    await fsp.mkdir(this.runnerOutboxDir, { recursive: true, mode: 0o700 });
    await fsp.mkdir(this.handledRoot, { recursive: true, mode: 0o700 });
    this.ackedSeq = (await readJsonSafe(this.ackPath))?.ackedSeq ?? 0;
    await writeJsonAtomic(this.metaPath, {
      runnerId: this.runnerId,
      pid: process.pid,
      version: this.version,
      createdAtMs: this.startedAtMs,
      adoptedByRunnerId: null,
      adoptedAtMs: null,
      drainedAtMs: null
    });
    await this.denyStaleApprovalsFromExitedRunners();
    await this.mergeAdoptedOutboxes();
  }

  appendEvent(sessionId, kind, payload, explicitId, explicitTs) {
    const ev = {
      seq: this.nextSeq++,
      eventId: explicitId || randomUUID(),
      runnerId: this.runnerId,
      sessionId,
      timestampMs: explicitTs || Date.now(),
      kind,
      payload: payload || {}
    };
    const line = JSON.stringify(ev) + "\\n";
    this.enqueueIo(() => fsp.appendFile(this.eventsPath, line, { mode: 0o600 }));
    this.broadcastFrontendFrame({ type: "event", event: ev });
    return ev;
  }

  async ackUpToSeq(seq) {
    if (typeof seq !== "number" || seq <= this.ackedSeq) return;
    this.ackedSeq = seq;
    const targetSeq = this.ackedSeq;
    await this.enqueueIo(() => writeJsonAtomic(this.ackPath, { ackedSeq: targetSeq }));
  }

  async readUnackedEvents(sessionId) {
    await this._ioChain;
    if (!(await pathExists(this.eventsPath))) return [];
    const out = [];
    const raw = await fsp.readFile(this.eventsPath, "utf8");
    for (const line of raw.split("\\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed.seq > this.ackedSeq && (!sessionId || parsed.sessionId === sessionId)) {
          out.push(parsed);
        }
      } catch (err) { logDaemonIgnored("cleanup", err); }
    }
    return out;
  }

  persistPendingRequests() {
    const snapshot = Array.from(this.pendingRequests.values());
    return this.enqueueIo(() => writeJsonAtomic(this.pendingPath, snapshot));
  }

  async denyStaleApprovalsFromExitedRunners() {
    if (!(await pathExists(this.outboxRoot))) return;
    let entries = [];
    try { entries = await fsp.readdir(this.outboxRoot, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === this.runnerId) continue;
      const dir = path.join(this.outboxRoot, entry.name);
      const meta = await readJsonSafe(path.join(dir, "meta.json"));
      if (!meta || isPidAlive(meta.pid)) continue;
      const pFile = path.join(dir, "pending-requests.json");
      const pending = await readJsonSafe(pFile);
      if (!Array.isArray(pending) || pending.length === 0) continue;
      for (const req of pending) {
        this.appendEvent(req.sessionId, "stale_request_denied", {
          requestId: req.requestId,
          requestKind: req.kind,
          decision: "deny",
          reason: "runner_exited_before_response"
        });
      }
      await writeJsonAtomic(pFile, []);
    }
  }

  async mergeAdoptedOutboxes() {
    if (!(await pathExists(this.outboxRoot)) || this.supersededAtMs !== null) return 0;
    let entries = [];
    try { entries = await fsp.readdir(this.outboxRoot, { withFileTypes: true }); } catch { return 0; }
    const candidates = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === this.runnerId) continue;
      const dir = path.join(this.outboxRoot, entry.name);
      const mPath = path.join(dir, "meta.json");
      const meta = await readJsonSafe(mPath);
      if (!meta || meta.adoptedByRunnerId) continue;
      if (isPidAlive(meta.pid) && !meta.drainedAtMs) continue;
      const ack = (await readJsonSafe(path.join(dir, "acked.json")))?.ackedSeq ?? 0;
      const evPath = path.join(dir, "events.ndjson");
      const unacked = [];
      if (await pathExists(evPath)) {
        const raw = await fsp.readFile(evPath, "utf8");
        for (const line of raw.split("\\n")) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const parsed = JSON.parse(trimmed);
            if (parsed.seq > ack) unacked.push(parsed);
          } catch (err) { logDaemonIgnored("cleanup", err); }
        }
      }
      candidates.push({ mPath, meta, events: unacked });
    }
    candidates.sort((a, b) => a.meta.createdAtMs - b.meta.createdAtMs);
    let count = 0;
    for (const item of candidates) {
      for (const ev of item.events) {
        this.appendEvent(ev.sessionId, ev.kind, ev.payload, ev.eventId, ev.timestampMs);
        count += 1;
      }
      await writeJsonAtomic(item.mPath, {
        ...item.meta,
        adoptedByRunnerId: this.runnerId,
        adoptedAtMs: Date.now()
      });
    }
    await this._ioChain;
    return count;
  }

  async handledIdsFor(sessionId) {
    let list = this.handledCache.get(sessionId);
    if (list) return list;
    const f = path.join(this.handledRoot, Buffer.from(sessionId, "utf8").toString("base64url") + ".json");
    const disk = await readJsonSafe(f);
    list = Array.isArray(disk) ? disk.filter((x) => typeof x === "string") : [];
    this.handledCache.set(sessionId, list);
    return list;
  }

  async recordHandledMessage(sessionId, messageId) {
    if (!messageId) return true;
    const list = await this.handledIdsFor(sessionId);
    if (list.includes(messageId)) return false;
    list.push(messageId);
    if (list.length > MAX_HANDLED_IDS) list.splice(0, list.length - MAX_HANDLED_IDS);
    const f = path.join(this.handledRoot, Buffer.from(sessionId, "utf8").toString("base64url") + ".json");
    await this.enqueueIo(() => writeJsonAtomic(f, [...list]));
    return true;
  }

  activeSessionCount() {
    let count = 0;
    for (const s of this.sessions.values()) {
      if (s.status === "running" || s.status === "waiting_approval" || s.status === "waiting_question") {
        count += 1;
      }
    }
    return count;
  }

  warmProcessCount() {
    let count = 0;
    for (const s of this.sessions.values()) {
      if (s.status === "idle" && s.child && s.child.exitCode === null && s.child.signalCode === null) {
        count += 1;
      }
    }
    return count;
  }

  getHealth() {
    return {
      ok: true,
      runnerId: this.runnerId,
      pid: process.pid,
      version: this.version,
      activeSessions: this.activeSessionCount(),
      totalSessions: this.sessions.size,
      warmProcesses: this.warmProcessCount(),
      supersededAtMs: this.supersededAtMs,
      stoppingAtMs: this.stoppingAtMs
    };
  }

  async getSessionLiveStates() {
    const out = [];
    for (const s of this.sessions.values()) {
      const reqs = Array.from(this.pendingRequests.values()).filter((r) => r.sessionId === s.sessionId);
      const handled = await this.handledIdsFor(s.sessionId);
      out.push({
        sessionId: s.sessionId,
        runtime: s.runtime,
        cwd: s.cwd,
        status: s.status,
        pid: s.child?.pid ?? null,
        startedAtMs: s.startedAtMs,
        updatedAtMs: s.updatedAtMs,
        acceptedMessageIds: [...handled],
        pendingRequestIds: reqs.map((r) => r.requestId),
        pendingRequests: reqs
      });
    }
    return out;
  }

  async spawnSession(req) {
    if (this.supersededAtMs !== null || this.isShuttingDown) {
      throw new Error("Runner is superseded or shutting down and does not accept new sessions.");
    }
    const { sessionId, runtime, command, args = [], cwd, env = {}, messageId, initialStdin, keepWarmOnExit } = req;
    if (messageId && !(await this.recordHandledMessage(sessionId, messageId))) {
      const existing = this.sessions.get(sessionId);
      return { deduplicated: true, pid: existing?.child?.pid ?? null };
    }

    const existing = this.sessions.get(sessionId);
    if (existing && existing.child && existing.child.exitCode === null) {
      try { existing.child.kill("SIGTERM"); } catch (err) { logDaemonIgnored("cleanup", err); }
    }

    const child = spawn(command, args, {
      cwd: cwd || process.cwd(),
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true
    });

    const entry = {
      sessionId,
      runtime: runtime || "custom",
      cwd: cwd || process.cwd(),
      status: "running",
      child,
      startedAtMs: Date.now(),
      updatedAtMs: Date.now(),
      idleSinceMs: null,
      keepWarmOnExit: Boolean(keepWarmOnExit)
    };
    this.sessions.set(sessionId, entry);
    this.appendEvent(sessionId, "session_started", { pid: child.pid, runtime: entry.runtime, cwd: entry.cwd });

    const outRl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    outRl.on("line", (line) => {
      entry.updatedAtMs = Date.now();
      this.appendEvent(sessionId, "stdout_line", { line });
    });

    const errRl = readline.createInterface({ input: child.stderr, crlfDelay: Infinity });
    errRl.on("line", (line) => {
      entry.updatedAtMs = Date.now();
      this.appendEvent(sessionId, "stderr_line", { line });
    });

    child.on("close", (code, signal) => {
      entry.updatedAtMs = Date.now();
      entry.idleSinceMs = Date.now();
      if (entry.status !== "stopped") {
        entry.status = code === 0 ? "completed" : "failed";
      }
      for (const [rid, pending] of this.pendingRequests.entries()) {
        if (pending.sessionId === sessionId) {
          this.pendingRequests.delete(rid);
        }
      }
      void this.persistPendingRequests();
      this.appendEvent(sessionId, "session_exited", { exitCode: code, signal: signal || null, status: entry.status });
      void this.checkSupersededDrain();
    });

    if (typeof initialStdin === "string" && initialStdin.length > 0) {
      child.stdin.write(initialStdin);
    }
    return { deduplicated: false, pid: child.pid ?? null };
  }

  async sendSessionInput({ sessionId, data, messageId, markIdle }) {
    const entry = this.sessions.get(sessionId);
    if (!entry || !entry.child || entry.child.exitCode !== null) {
      throw new Error("Session process is not running: " + sessionId);
    }
    if (messageId && !(await this.recordHandledMessage(sessionId, messageId))) {
      return { deduplicated: true };
    }
    entry.updatedAtMs = Date.now();
    if (markIdle === true) {
      entry.status = "idle";
      entry.idleSinceMs = Date.now();
    } else if (entry.status === "idle") {
      entry.status = "running";
      entry.idleSinceMs = null;
    }
    entry.child.stdin.write(data);
    return { deduplicated: false };
  }

  async registerPendingRequest({ requestId, sessionId, kind, payload }) {
    const entry = this.sessions.get(sessionId);
    if (entry) {
      entry.status = kind === "question" ? "waiting_question" : "waiting_approval";
      entry.updatedAtMs = Date.now();
    }
    const req = {
      requestId: requestId || randomUUID(),
      sessionId,
      kind: kind || "toolApproval",
      payload: payload || {},
      createdAtMs: Date.now()
    };
    this.pendingRequests.set(req.requestId, req);
    await this.persistPendingRequests();
    this.appendEvent(sessionId, "pending_request", req);
    return req;
  }

  async resolvePendingRequest({ requestId, decision, responsePayload, stdinReply }) {
    const req = this.pendingRequests.get(requestId);
    if (!req) return { resolved: false };
    this.pendingRequests.delete(requestId);
    await this.persistPendingRequests();
    const entry = this.sessions.get(req.sessionId);
    if (entry && (entry.status === "waiting_approval" || entry.status === "waiting_question")) {
      entry.status = "running";
      entry.updatedAtMs = Date.now();
    }
    if (typeof stdinReply === "string" && entry?.child && entry.child.exitCode === null) {
      entry.child.stdin.write(stdinReply);
    }
    this.appendEvent(req.sessionId, "pending_request_resolved", {
      requestId,
      decision,
      responsePayload: responsePayload || {}
    });
    return { resolved: true, sessionId: req.sessionId };
  }

  async cancelSession({ sessionId }) {
    const entry = this.sessions.get(sessionId);
    if (!entry) return { cancelled: false };
    entry.status = "stopped";
    entry.updatedAtMs = Date.now();
    for (const [rid, req] of this.pendingRequests.entries()) {
      if (req.sessionId === sessionId) this.pendingRequests.delete(rid);
    }
    await this.persistPendingRequests();
    if (entry.child && entry.child.exitCode === null) {
      try { entry.child.kill("SIGTERM"); } catch (err) { logDaemonIgnored("cleanup", err); }
      setTimeout(() => {
        if (entry.child && entry.child.exitCode === null) {
          try { entry.child.kill("SIGKILL"); } catch (err) { logDaemonIgnored("cleanup", err); }
        }
      }, 500).unref();
    }
    this.appendEvent(sessionId, "session_cancelled", {});
    await this.checkSupersededDrain();
    return { cancelled: true };
  }

  broadcastFrontendFrame(frame) {
    const serialized = JSON.stringify(frame) + "\\n";
    for (const sock of this.frontendSockets) {
      try { sock.write(serialized); } catch (err) { logDaemonIgnored("cleanup", err); }
    }
  }

  async stopFrontendServices() {
    if (this.frontendServicesStopped) return;
    this.frontendServicesStopped = true;
    for (const sock of this.frontendSockets) {
      try { sock.destroy(); } catch (err) { logDaemonIgnored("cleanup", err); }
    }
    this.frontendSockets.clear();
    try { this.frontendServer?.close(); } catch (err) { logDaemonIgnored("cleanup", err); }
    await fsp.rm(this.frontendSocketPath, { force: true }).catch((err) => logDaemonIgnored("cleanup", err));
  }

  async markSuperseded() {
    if (this.supersededAtMs === null) {
      this.supersededAtMs = Date.now();
      await this.stopFrontendServices();
    }
    await this.checkSupersededDrain();
  }

  async checkSupersededDrain() {
    if (this.supersededAtMs === null || this.isShuttingDown) return;
    if (this.activeSessionCount() === 0) {
      const meta = await readJsonSafe(this.metaPath);
      if (meta) {
        await this.enqueueIo(() => writeJsonAtomic(this.metaPath, { ...meta, drainedAtMs: Date.now() }));
      }
      await this.shutdownFullAndExit();
    }
  }

  async sweep() {
    if (this._sweeping || this.isShuttingDown) return;
    this._sweeping = true;
    try {
      await this.mergeAdoptedOutboxes();
      await this.checkSupersededDrain();
      if (this.isShuttingDown) return;

      const now = Date.now();
      const warmEntries = [];
      for (const s of this.sessions.values()) {
        if (s.status === "idle" && s.child && s.child.exitCode === null) {
          warmEntries.push(s);
        }
      }
      warmEntries.sort((a, b) => (a.idleSinceMs || a.updatedAtMs) - (b.idleSinceMs || b.updatedAtMs));
      for (let i = 0; i < warmEntries.length; i++) {
        const s = warmEntries[i];
        const idleAge = now - (s.idleSinceMs || s.updatedAtMs);
        if (idleAge >= this.warmIdleTimeoutMs || warmEntries.length - i > this.maxWarmProcesses) {
          try { s.child.kill("SIGTERM"); } catch (err) { logDaemonIgnored("cleanup", err); }
          s.status = "completed";
        }
      }

      const hasClients = this.frontendSockets.size > 0 || this.runnerSockets.size > 0;
      if (!hasClients && this.activeSessionCount() === 0) {
        if (this.undrivenIdleSince === null) this.undrivenIdleSince = now;
        if (now - this.undrivenIdleSince >= this.undrivenIdleTimeoutMs) {
          await this.shutdownFullAndExit();
        }
      } else {
        this.undrivenIdleSince = null;
      }
    } finally {
      this._sweeping = false;
    }
  }

  detachClientConnectionsForRestart() {
    for (const sock of this.frontendSockets) {
      try { sock.end(); } catch (err) { logDaemonIgnored("cleanup", err); }
    }
    this.frontendSockets.clear();
    for (const sock of this.runnerSockets) {
      try { sock.end(); } catch (err) { logDaemonIgnored("cleanup", err); }
    }
    this.runnerSockets.clear();
  }

  async shutdownFullAndExit() {
    if (this.isShuttingDown) return;
    this.isShuttingDown = true;
    this.stoppingAtMs = Date.now();
    clearInterval(this.sweepTimer);
    for (const s of this.sessions.values()) {
      if (s.child && s.child.exitCode === null) {
        try { s.child.kill("SIGTERM"); } catch (err) { logDaemonIgnored("cleanup", err); }
      }
    }
    await this.stopFrontendServices();
    for (const sock of this.runnerSockets) {
      try { sock.destroy(); } catch (err) { logDaemonIgnored("cleanup", err); }
    }
    try { this.runnerServer?.close(); } catch (err) { logDaemonIgnored("cleanup", err); }
    try { this.httpServer?.close(); } catch (err) { logDaemonIgnored("cleanup", err); }
    await fsp.rm(this.runnerSocketPath, { force: true }).catch((err) => logDaemonIgnored("cleanup", err));
    await this._ioChain;
    const meta = await readJsonSafe(this.metaPath);
    if (meta && !meta.drainedAtMs) {
      await writeJsonAtomic(this.metaPath, { ...meta, drainedAtMs: Date.now() }).catch((err) => logDaemonIgnored("cleanup", err));
    }
    setTimeout(() => process.exit(0), 30).unref();
  }

  async handleRpcCommand(cmd, params) {
    switch (cmd) {
      case "health":
        return this.getHealth();
      case "getSessionLiveStates":
        return { sessions: await this.getSessionLiveStates() };
      case "spawnSession":
        return await this.spawnSession(params || {});
      case "sendSessionInput":
        return await this.sendSessionInput(params || {});
      case "registerPendingRequest":
        return await this.registerPendingRequest(params || {});
      case "resolvePendingRequest":
        return await this.resolvePendingRequest(params || {});
      case "cancelSession":
        return await this.cancelSession(params || {});
      case "getUnackedEvents":
        return { events: await this.readUnackedEvents(params?.sessionId) };
      case "ackEvents":
        await this.ackUpToSeq(params?.seq ?? 0);
        return { ok: true, ackedSeq: this.ackedSeq };
      case "mergeAdoptedOutboxes":
        return { mergedCount: await this.mergeAdoptedOutboxes(), events: await this.readUnackedEvents() };
      default:
        throw new Error("Unknown runner command: " + cmd);
    }
  }

  attachSocketServer(socketSet, onAuthenticatedLine) {
    return net.createServer((sock) => {
      let authed = false;
      let buf = "";
      sock.on("data", (chunk) => {
        buf += chunk.toString("utf8");
        const lines = buf.split("\\n");
        buf = lines.pop() || "";
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line) continue;
          let msg;
          try { msg = JSON.parse(line); } catch (err) { logDaemonIgnored("parse", err); continue; }
          if (!authed) {
            if (msg.type === "auth" && safeTokenCompare(this.bearerToken, "Bearer " + String(msg.bearerToken || ""))) {
              authed = true;
              socketSet.add(sock);
              sock.write(JSON.stringify({ type: "auth_ok", runnerId: this.runnerId, version: this.version }) + "\\n");
              Promise.resolve(onAuthenticatedLine?.(sock, null)).catch((err) => logDaemonIgnored("auth", err));
            } else {
              sock.write(JSON.stringify({ type: "auth_error" }) + "\\n");
              sock.destroy();
              return;
            }
            continue;
          }
          Promise.resolve(onAuthenticatedLine?.(sock, msg)).catch((err) => logDaemonIgnored("msg", err));
        }
      });
      sock.on("close", () => socketSet.delete(sock));
      sock.on("error", () => socketSet.delete(sock));
    });
  }

  async start() {
    await this.init();
    await fsp.rm(this.runnerSocketPath, { force: true }).catch((err) => logDaemonIgnored("cleanup", err));
    await fsp.rm(this.frontendSocketPath, { force: true }).catch((err) => logDaemonIgnored("cleanup", err));

    this.runnerServer = this.attachSocketServer(this.runnerSockets, async (sock, msg) => {
      if (!msg) return;
      if (msg.type === "invoke") {
        try {
          const result = await this.handleRpcCommand(msg.cmd, msg.args);
          sock.write(JSON.stringify({ type: "reply", id: msg.id, ok: true, result }) + "\\n");
        } catch (err) {
          sock.write(JSON.stringify({ type: "reply", id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) }) + "\\n");
        }
      }
    });

    this.frontendServer = this.attachSocketServer(this.frontendSockets, async (sock, msg) => {
      if (!msg) {
        const replay = await this.readUnackedEvents();
        for (const ev of replay) {
          sock.write(JSON.stringify({ type: "event", event: ev }) + "\\n");
        }
        return;
      }
      if (msg.type === "ack" && typeof msg.seq === "number") {
        await this.ackUpToSeq(msg.seq);
      }
    });

    await new Promise((resolve, reject) => {
      this.runnerServer.once("error", reject);
      this.runnerServer.listen(this.runnerSocketPath, () => {
        fsp.chmod(this.runnerSocketPath, 0o600).catch((err) => logDaemonIgnored("cleanup", err)).finally(resolve);
      });
    });

    await new Promise((resolve, reject) => {
      this.frontendServer.once("error", reject);
      this.frontendServer.listen(this.frontendSocketPath, () => {
        fsp.chmod(this.frontendSocketPath, 0o600).catch((err) => logDaemonIgnored("cleanup", err)).finally(resolve);
      });
    });

    this.httpServer = http.createServer((req, res) => {
      if (!safeTokenCompare(this.bearerToken, req.headers["authorization"])) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "Unauthorized" }));
        return;
      }
      if (req.method === "GET" && req.url === "/v1/health") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(this.getHealth()));
        return;
      }
      if (req.method === "POST" && (req.url === "/v1/shutdown" || req.url === "/v1/supersede")) {
        let body = "";
        req.on("data", (c) => { body += c.toString("utf8"); });
        req.on("end", () => {
          void (async () => {
            let parsed = {};
            try { parsed = body ? JSON.parse(body) : {}; } catch (err) { logDaemonIgnored("cleanup", err); }
            if (req.url === "/v1/supersede") {
              await this.markSuperseded();
              res.writeHead(200, { "content-type": "application/json" });
              res.end(JSON.stringify({ ok: true, supersededAtMs: this.supersededAtMs, activeSessions: this.activeSessionCount() }));
              return;
            }
            const scope = parsed.scope === "restart" ? "restart" : "quit";
            if (scope === "restart") {
              this.detachClientConnectionsForRestart();
              res.writeHead(200, { "content-type": "application/json" });
              res.end(JSON.stringify({ ok: true, scope: "restart", detached: true, activeSessions: this.activeSessionCount() }));
              return;
            }
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ ok: true, scope: "quit", detached: false }));
            await this.shutdownFullAndExit();
          })();
        });
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "Not found" }));
    });

    const httpPort = await new Promise((resolve, reject) => {
      this.httpServer.once("error", reject);
      this.httpServer.listen(0, "127.0.0.1", () => {
        const addr = this.httpServer.address();
        resolve(typeof addr === "object" && addr ? addr.port : 0);
      });
    });

    this.sweepTimer = setInterval(() => { void this.sweep(); }, SWEEP_INTERVAL_MS);

    process.on("SIGTERM", () => { void this.shutdownFullAndExit(); });
    process.on("SIGINT", () => { void this.shutdownFullAndExit(); });

    const descriptor = {
      runnerId: this.runnerId,
      pid: process.pid,
      version: this.version,
      httpPort,
      runnerSocketPath: this.runnerSocketPath,
      frontendSocketPath: this.frontendSocketPath,
      stateRootDir: this.stateRootDir,
      startedAtMs: this.startedAtMs,
      supersededAtMs: null,
      stoppingAtMs: null
    };
    process.stdout.write("RUNNER_READY=" + JSON.stringify(descriptor) + "\\n");
  }
}

let bootLineRead = false;
const bootRl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
bootRl.on("line", (line) => {
  if (bootLineRead) return;
  const trimmed = line.trim();
  if (!trimmed) return;
  bootLineRead = true;
  bootRl.close();
  let boot;
  try {
    boot = JSON.parse(trimmed);
  } catch (err) {
    process.stderr.write("Invalid bootstrap JSON\\n");
    process.exit(1);
  }
  if (!boot || boot.protocol !== "runner-bootstrap-v1" || typeof boot.bearerToken !== "string" || !boot.bearerToken) {
    process.stderr.write("Unsupported bootstrap protocol\\n");
    process.exit(1);
  }
  const daemon = new DaemonRunner(boot);
  daemon.start().catch((err) => {
    process.stderr.write("Runner failed to start: " + (err && err.stack ? err.stack : String(err)) + "\\n");
    process.exit(1);
  });
});
`
