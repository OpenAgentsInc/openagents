import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import type {
  AcpAgentDescriptor,
  AgentPersonaRecord,
  AgyEffortLevel,
  AgyStatus,
  AgyStreamEvent,
  AgyTurnRequest,
  AntigravityConversationSummary,
  BridgeHealthPayload,
  CreateWorktreeResult,
  ImportedAntigravityConversation,
  LocalBridgeCandidateRoute,
  LocalBridgeInfo,
  MemoryCategory,
  MemoryRecord,
  MemoryScope,
  PairedDeviceSummary,
  RemoteTunnelState,
  RoutineExecutionTarget,
  RoutineRecord,
  RoutineRunRecord,
  WorkspaceGitInfo,
} from "@openagentsinc/app-contracts";
import { redactSecrets, scrubDiagnosticRoute } from "@openagentsinc/shared/app";
import type { DesktopSessionDb } from "./sessionDb.ts";

const HOST_PROOF_PREFIX = "psionic-host-proof-v1";
const PAIRING_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const PAIRING_TTL_MS = 15 * 60 * 1000;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_BODY_BYTES = 32 * 1024 * 1024;
const MAX_SESSION_EVENTS = 1000;

export const DEFAULT_LOCAL_BRIDGE_PORT = 49377;

interface PersistedBridgeIdentity {
  readonly serverId: string;
  readonly privateKeyPem: string;
  readonly publicKeyBase64Url: string;
  readonly fingerprint: string;
}

interface PairedDeviceToken {
  readonly deviceId: string;
  readonly deviceName: string;
  readonly token: string;
  readonly expiresAtMs: number;
}

interface BridgeSessionEventRecord {
  readonly type: string;
  readonly seq: number;
  readonly sessionID: string;
  readonly turnNumber?: number;
  readonly timestamp: string;
  readonly prompt?: string;
  readonly error?: string;
  readonly event?: Record<string, unknown>;
}

interface BridgeSessionRecord {
  id: string;
  title: string;
  cwd: string;
  model: string;
  status: "idle" | "running";
  createdAt: string;
  updatedAt: string;
  turnCount: number;
  permissionMode: string;
  reasoningEffort: AgyEffortLevel;
  conversationId?: string;
  activeRunId?: string;
  archived?: boolean;
  nextSeq: number;
  events: BridgeSessionEventRecord[];
}

export interface LocalBridgeHandlers {
  readonly getAgyStatus: () => Promise<AgyStatus>;
  readonly listAcpAgents: () => Promise<readonly AcpAgentDescriptor[]>;
  readonly startAgyTurn: (
    req: AgyTurnRequest,
    onEvent: (ev: AgyStreamEvent) => void,
  ) => Promise<{ readonly ok: boolean; readonly error?: string }>;
  readonly cancelAgyTurn: (runId: string) => boolean;
  readonly inspectWorkspace: (cwd: string) => Promise<WorkspaceGitInfo>;
  readonly switchGitBranch: (
    cwd: string,
    branch: string,
  ) => Promise<{ readonly ok: boolean; readonly error?: string }>;
  readonly createGitWorktree: (cwd: string, baseBranch?: string) => Promise<CreateWorktreeResult>;
  readonly listAntigravityConversations?: (options?: {
    readonly query?: string;
    readonly limit?: number;
  }) => Promise<readonly AntigravityConversationSummary[]> | readonly AntigravityConversationSummary[];
  readonly importAntigravityConversation?: (
    conversationId: string,
  ) => Promise<ImportedAntigravityConversation> | ImportedAntigravityConversation;
  readonly getCloudAgentConfig?: () =>
    | Promise<{ readonly url: string; readonly token: string }>
    | { readonly url: string; readonly token: string };
  readonly listRoutines?: () =>
    | Promise<readonly RoutineRecord[]>
    | readonly RoutineRecord[];
  readonly upsertRoutine?: (
    raw: unknown,
  ) => Promise<RoutineRecord | null> | RoutineRecord | null;
  readonly deleteRoutine?: (id: string) => Promise<boolean> | boolean;
  readonly listRoutineRuns?: (
    routineId: string,
    limit?: number,
  ) => Promise<readonly RoutineRunRecord[]> | readonly RoutineRunRecord[];
  readonly runRoutineNow?: (
    id: string,
    options?: { readonly bypassGate?: boolean },
  ) => Promise<RoutineRunRecord | null> | RoutineRunRecord | null;
  readonly listMemoryItems?: (options?: {
    readonly includeDeleted?: boolean;
    readonly since?: number;
  }) => Promise<readonly MemoryRecord[]> | readonly MemoryRecord[];
  readonly upsertMemoryItems?: (
    items: readonly MemoryRecord[],
  ) => Promise<readonly MemoryRecord[]> | readonly MemoryRecord[];
  readonly listPersonas?: (options?: {
    readonly includeDeleted?: boolean;
    readonly since?: number;
  }) => Promise<readonly AgentPersonaRecord[]> | readonly AgentPersonaRecord[];
  readonly upsertPersonas?: (
    personas: readonly AgentPersonaRecord[],
  ) => Promise<readonly AgentPersonaRecord[]> | readonly AgentPersonaRecord[];
}

export interface LocalBridgeServerOptions {
  readonly handlers: LocalBridgeHandlers;
  readonly appVersion?: string;
  readonly hostName?: string;
  readonly bindHost?: string;
  readonly preferredPort?: number;
  readonly identityFilePath?: string;
  readonly pairedDevicesFilePath?: string;
  readonly sessionsFilePath?: string;
  readonly sessionDb?: DesktopSessionDb;
  readonly defaultCwd?: string;
  readonly onBroadcastEvent?: (ev: AgyStreamEvent) => void;
  readonly maxBodyBytes?: number;
  readonly onServerError?: (err: Error) => void;
}

const VALID_MEMORY_CATEGORIES = new Set<MemoryCategory>([
  "preference",
  "project",
  "work",
  "fact",
]);
const VALID_HARNESSES = new Set(["psionic-code", "antigravity", "opencode", "droid"]);

function normalizeMemoryScope(raw: unknown): MemoryScope | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed === "global") return "global";
  if (trimmed.startsWith("agent:") && trimmed.length > "agent:".length) {
    return trimmed as MemoryScope;
  }
  if (trimmed.startsWith("project:") && trimmed.length > "project:".length) {
    return trimmed as MemoryScope;
  }
  return null;
}

function normalizeExecutionTarget(raw: unknown): RoutineExecutionTarget | undefined | null {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.kind === "cloud-eve") {
    return { kind: "cloud-eve" };
  }
  if (obj.kind === "auto-hybrid") {
    const preferredHostId =
      typeof obj.preferredHostId === "string" && obj.preferredHostId.trim()
        ? obj.preferredHostId.trim()
        : undefined;
    return preferredHostId ? { kind: "auto-hybrid", preferredHostId } : { kind: "auto-hybrid" };
  }
  if (obj.kind === "paired-desktop") {
    const hostId =
      typeof obj.hostId === "string" && obj.hostId.trim() ? obj.hostId.trim() : undefined;
    const harness =
      typeof obj.harness === "string" && VALID_HARNESSES.has(obj.harness)
        ? (obj.harness as "psionic-code" | "antigravity" | "opencode" | "droid")
        : undefined;
    const cwd = typeof obj.cwd === "string" && obj.cwd.trim() ? obj.cwd.trim() : undefined;
    return {
      kind: "paired-desktop",
      ...(hostId ? { hostId } : {}),
      ...(harness ? { harness } : {}),
      ...(cwd ? { cwd } : {}),
    };
  }
  return null;
}

function normalizeMemoryRecord(raw: unknown): MemoryRecord | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === "string" ? obj.id.trim() : "";
  if (!id || id.length > 200) return null;
  const deletedAt =
    typeof obj.deletedAt === "number" && Number.isFinite(obj.deletedAt) && obj.deletedAt > 0
      ? Math.floor(obj.deletedAt)
      : undefined;
  const text = typeof obj.text === "string" ? obj.text.trim() : "";
  if ((!text && deletedAt === undefined) || text.length > 10_000) return null;
  const category =
    typeof obj.category === "string" && VALID_MEMORY_CATEGORIES.has(obj.category as MemoryCategory)
      ? (obj.category as MemoryCategory)
      : null;
  if (!category) return null;
  const scope = normalizeMemoryScope(obj.scope ?? "global");
  if (!scope) return null;
  const source =
    typeof obj.source === "string" && obj.source.trim()
      ? obj.source.trim().slice(0, 200)
      : undefined;
  const updatedAt =
    typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) && obj.updatedAt > 0
      ? Math.floor(obj.updatedAt)
      : Date.now();
  return {
    id,
    text,
    category,
    scope,
    ...(source ? { source } : {}),
    updatedAt,
    ...(deletedAt !== undefined ? { deletedAt } : {}),
  };
}

function normalizeStringList(raw: unknown, maxItems = 64): readonly string[] | null {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > maxItems) return null;
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") return null;
    const trimmed = item.trim();
    if (trimmed && !out.includes(trimmed)) {
      out.push(trimmed.slice(0, 120));
    }
  }
  return out;
}

function normalizePersonaRecord(raw: unknown): AgentPersonaRecord | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === "string" ? obj.id.trim() : "";
  if (!id || id.length > 200) return null;
  const deletedAt =
    typeof obj.deletedAt === "number" && Number.isFinite(obj.deletedAt) && obj.deletedAt > 0
      ? Math.floor(obj.deletedAt)
      : undefined;
  const name = typeof obj.name === "string" ? obj.name.trim() : "";
  if ((!name && deletedAt === undefined) || name.length > 200) return null;
  const role = typeof obj.role === "string" ? obj.role.trim().slice(0, 500) : "";
  const instructions =
    typeof obj.instructions === "string" ? obj.instructions.trim().slice(0, 20_000) : "";
  const icon =
    typeof obj.icon === "string" && obj.icon.trim()
      ? obj.icon.trim().slice(0, 120)
      : "sparkles";
  const accentColor =
    typeof obj.accentColor === "string" && obj.accentColor.trim()
      ? obj.accentColor.trim().slice(0, 64)
      : "#22D3EE";
  const defaultTarget = normalizeExecutionTarget(obj.defaultTarget);
  if (defaultTarget === null) return null;
  const allowedConnectors = normalizeStringList(obj.allowedConnectors);
  if (!allowedConnectors) return null;
  const skillIds = normalizeStringList(obj.skillIds);
  if (!skillIds) return null;
  const pinned = Boolean(obj.pinned) && deletedAt === undefined;
  const updatedAt =
    typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) && obj.updatedAt > 0
      ? Math.floor(obj.updatedAt)
      : Date.now();
  return {
    id,
    name,
    role,
    instructions,
    icon,
    accentColor,
    ...(defaultTarget ? { defaultTarget } : {}),
    allowedConnectors,
    skillIds,
    pinned,
    updatedAt,
    ...(deletedAt !== undefined ? { deletedAt } : {}),
  };
}

function parseSyncQuery(url: URL): { readonly includeDeleted: boolean; readonly since?: number } {
  const includeDeletedRaw = url.searchParams.get("includeDeleted");
  const includeDeleted = includeDeletedRaw === "1" || includeDeletedRaw === "true";
  const sinceRaw = url.searchParams.get("since");
  if (sinceRaw !== null && sinceRaw.trim() !== "") {
    const parsed = Number.parseInt(sinceRaw, 10);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return { includeDeleted, since: parsed };
    }
  }
  return { includeDeleted };
}

function computeSyncCursor(records: ReadonlyArray<{ readonly updatedAt: number }>): number {
  let max = 0;
  for (const r of records) {
    if (r.updatedAt > max) max = r.updatedAt;
  }
  return max;
}

function toBase64Url(buf: Buffer | Uint8Array): string {
  return Buffer.from(buf)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function computeFingerprint(rawPub32: Uint8Array): string {
  const digest = crypto.createHash("sha256").update(rawPub32).digest();
  return Array.from(digest.subarray(0, 16))
    .map((b) => b.toString(16).toUpperCase().padStart(2, "0"))
    .join(":");
}

function generatePairingCode(): string {
  const bytes = crypto.randomBytes(6);
  let out = "";
  for (let i = 0; i < 6; i++) {
    out += PAIRING_ALPHABET[bytes[i]! % PAIRING_ALPHABET.length]!;
  }
  return out;
}

function timingSafeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function writeJson0600(filePath: string, data: unknown): void {
  const tmp = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, filePath);
  } catch {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // Ignore secondary cleanup failure.
    }
    // Ignore write failures in read-only test sandboxes.
  }
}

function loadOrCreateIdentity(filePath?: string): {
  readonly serverId: string;
  readonly privateKey: crypto.KeyObject;
  readonly publicKeyBase64Url: string;
  readonly fingerprint: string;
} {
  if (filePath && fs.existsSync(filePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<PersistedBridgeIdentity>;
      if (
        parsed.serverId &&
        parsed.privateKeyPem &&
        parsed.publicKeyBase64Url &&
        parsed.fingerprint
      ) {
        const privateKey = crypto.createPrivateKey(parsed.privateKeyPem);
        return {
          serverId: parsed.serverId,
          privateKey,
          publicKeyBase64Url: parsed.publicKeyBase64Url,
          fingerprint: parsed.fingerprint,
        };
      }
    } catch {
      // Regenerate below if corrupted.
    }
  }

  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const spkiDer = publicKey.export({ type: "spki", format: "der" }) as Buffer;
  const rawPub32 = spkiDer.subarray(spkiDer.length - 32);
  const publicKeyBase64Url = toBase64Url(rawPub32);
  const fingerprint = computeFingerprint(rawPub32);
  const serverId = `oa_desk_${crypto.randomBytes(8).toString("hex")}`;

  if (filePath) {
    const payload: PersistedBridgeIdentity = {
      serverId,
      privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      publicKeyBase64Url,
      fingerprint,
    };
    writeJson0600(filePath, payload);
  }

  return { serverId, privateKey, publicKeyBase64Url, fingerprint };
}

function classifyIpv4(ip: string): "lan" | "tailscale" | null {
  const parts = ip.split(".").map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  const [a, b] = parts as [number, number, number, number];
  if (a === 100 && b >= 64 && b <= 127) return "tailscale";
  if (a === 10) return "lan";
  if (a === 172 && b >= 16 && b <= 31) return "lan";
  if (a === 192 && b === 168) return "lan";
  return null;
}

/**
 * Discovers this host's Tailscale MagicDNS hostname (e.g. `macbook-pro-m5.tailaeab8f.ts.net`)
 * so paired iPhones on cellular can reach Desktop over Tailscale without violating iOS ATS.
 */
async function discoverTailscaleDnsName(): Promise<string | null> {
  const binaries =
    process.platform === "darwin"
      ? ["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "tailscale"]
      : ["tailscale"];

  for (const bin of binaries) {
    if (bin.startsWith("/") && !fs.existsSync(bin)) continue;
    const dnsName = await new Promise<string | null>((resolve) => {
      execFile(bin, ["status", "--json"], { timeout: 1800 }, (err, stdout) => {
        if (err || !stdout) {
          resolve(null);
          return;
        }
        try {
          const parsed = JSON.parse(String(stdout)) as {
            BackendState?: string;
            Self?: { DNSName?: string; Online?: boolean };
          };
          if (parsed.BackendState && parsed.BackendState !== "Running") {
            resolve(null);
            return;
          }
          const raw = parsed.Self?.DNSName?.trim().replace(/\.$/, "");
          resolve(raw && raw.includes(".") ? raw.toLowerCase() : null);
        } catch {
          resolve(null);
        }
      });
    });
    if (dnsName) return dnsName;
  }
  return null;
}

function discoverCandidateRoutes(
  port: number,
  tailscaleDnsName: string | null,
  tunnelPublicUrl: string | null,
): {
  readonly loopbackUrl: string;
  readonly lanUrl: string | null;
  readonly tailscaleUrl: string | null;
  readonly tunnelUrl: string | null;
  readonly candidateUrls: readonly LocalBridgeCandidateRoute[];
} {
  const loopbackUrl = `http://127.0.0.1:${port}`;
  const candidates: LocalBridgeCandidateRoute[] = [];
  const seen = new Set<string>();
  const pushUnique = (kind: LocalBridgeCandidateRoute["kind"], url: string) => {
    const clean = url.replace(/\/+$/, "");
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    candidates.push({ kind, url: clean });
  };

  let firstLan: string | null = null;
  let firstTailscaleIp: string | null = null;

  try {
    const ifaces = os.networkInterfaces();
    for (const entries of Object.values(ifaces)) {
      if (!entries) continue;
      for (const entry of entries) {
        if (entry.internal || entry.family !== "IPv4") continue;
        const kind = classifyIpv4(entry.address);
        if (!kind) continue;
        const url = `http://${entry.address}:${port}`;
        if (kind === "lan") {
          pushUnique("lan", url);
          if (!firstLan) firstLan = url;
        } else if (kind === "tailscale" && !firstTailscaleIp) {
          firstTailscaleIp = url;
        }
      }
    }
  } catch {
    // Ignore interface lookup failures.
  }

  const tailscaleDnsUrl = tailscaleDnsName ? `http://${tailscaleDnsName}:${port}` : null;
  const tailscaleUrl = tailscaleDnsUrl ?? firstTailscaleIp;
  if (tailscaleDnsUrl) {
    pushUnique("tailscale", tailscaleDnsUrl);
  }
  if (firstTailscaleIp) {
    pushUnique("tailscale", firstTailscaleIp);
  }

  const cleanTunnelUrl = tunnelPublicUrl ? tunnelPublicUrl.replace(/\/+$/, "") : null;
  if (cleanTunnelUrl) {
    pushUnique("public", cleanTunnelUrl);
  }

  pushUnique("loopback", loopbackUrl);

  return {
    loopbackUrl,
    lanUrl: firstLan,
    tailscaleUrl,
    tunnelUrl: cleanTunnelUrl,
    candidateUrls: candidates,
  };
}

class PayloadTooLargeError extends Error {
  constructor(maxBytes = MAX_BODY_BYTES) {
    const label =
      maxBytes >= 1024 * 1024 && maxBytes % (1024 * 1024) === 0
        ? `${maxBytes / (1024 * 1024)} MB`
        : `${maxBytes} bytes`;
    super(`Request body too large (max ${label})`);
    this.name = "PayloadTooLargeError";
  }
}

class InvalidJsonBodyError extends Error {
  constructor() {
    super("Invalid JSON body");
    this.name = "InvalidJsonBodyError";
  }
}

class RequestAbortedError extends Error {
  constructor(message = "Request stream aborted") {
    super(message);
    this.name = "RequestAbortedError";
  }
}

const BRIDGE_TOKEN_RE = /\boa_(?:local|pair)_[0-9a-f]{12,}\b/gi;
const MAX_BRIDGE_ERROR_CHARS = 500;

export function sanitizeBridgeErrorMessage(err: unknown): string {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : "";
  // Strip any multi-line stack traces embedded in the message.
  const firstLine = raw.split(/\r?\n/)[0]?.trim() ?? "";
  if (!firstLine) return "Internal bridge error";
  const redacted = redactSecrets(scrubDiagnosticRoute(firstLine)).replace(
    BRIDGE_TOKEN_RE,
    "[Redacted Bridge Token]",
  );
  if (!redacted.trim()) return "Internal bridge error";
  if (redacted.length <= MAX_BRIDGE_ERROR_CHARS) {
    return redacted;
  }
  return `${redacted.slice(0, MAX_BRIDGE_ERROR_CHARS - 14)}...[truncated]`;
}

async function readJsonBody(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<unknown> {
  const contentLengthHeader = req.headers["content-length"];
  if (typeof contentLengthHeader === "string" && contentLengthHeader.trim() !== "") {
    const declared = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      req.pause();
      throw new PayloadTooLargeError(maxBytes);
    }
  }

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const cleanup = () => {
      req.removeListener("data", onData);
      req.removeListener("end", onEnd);
      req.removeListener("error", onError);
      req.removeListener("aborted", onAborted);
      req.removeListener("close", onClose);
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      chunks.length = 0;
      cleanup();
      reject(err);
    };

    const onData = (chunk: Buffer | string) => {
      if (settled) return;
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      total += buf.length;
      if (total > maxBytes) {
        req.pause();
        fail(new PayloadTooLargeError(maxBytes));
        return;
      }
      chunks.push(buf);
    };

    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new InvalidJsonBodyError());
      }
    };

    const onError = (err: Error) => {
      fail(new RequestAbortedError(err?.message || "Request stream error"));
    };

    const onAborted = () => {
      fail(new RequestAbortedError("Request stream aborted"));
    };

    const onClose = () => {
      if (!settled && !req.complete) {
        fail(new RequestAbortedError("Request stream closed prematurely"));
      }
    };

    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
    req.on("aborted", onAborted);
    req.on("close", onClose);
  });
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  extraHeaders?: Record<string, string>,
): void {
  if (res.writableEnded || res.destroyed) return;
  try {
    const payload = JSON.stringify(body);
    if (!res.headersSent) {
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        ...(extraHeaders ?? {}),
      });
    }
    res.end(payload);
  } catch {
    // Ignore socket write errors on already-closed client connections.
  }
}

function normalizeEffort(raw: unknown): AgyEffortLevel {
  if (
    raw === "none" ||
    raw === "low" ||
    raw === "medium" ||
    raw === "high" ||
    raw === "xhigh" ||
    raw === "max"
  ) {
    return raw;
  }
  return "medium";
}

/**
 * Local HTTP + SSE bridge supervised by Electron main.
 *
 * - Exposes `acpBridge` (`Antigravity`, `OpenCode`, `Factory Droid`), `workspaceGit`,
 *   and mobile-compatible `/api/session/*` + `/api/capabilities` routes over loopback,
 *   LAN, Tailscale MagicDNS (`*.ts.net`), and opt-in blind-TLS OpenTunnel (`*.opentunnel.xyz`).
 * - Implements Ed25519 host-proof preflight (`X-Psionic-Challenge` ->
 *   `X-Psionic-Host-Proof` + `X-Psionic-Host-Key` + `X-Psionic-Server-Id`) on `GET /api/health`
 *   before any bearer token is transmitted.
 * - Supports scannable multi-route QR + 6-character pairing via `POST /api/pair/redeem`.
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
  readonly #identity: ReturnType<typeof loadOrCreateIdentity>;
  readonly #loopbackToken: string;
  readonly #startedAtMs: number;
  readonly #pairedTokens = new Map<string, PairedDeviceToken>();
  readonly #sseClients = new Set<ServerResponse>();
  readonly #sessionSseClients = new Map<string, Set<ServerResponse>>();
  readonly #sessions = new Map<string, BridgeSessionRecord>();
  readonly #runToSession = new Map<string, { readonly sessionId: string; readonly turnNumber: number }>();

  #server: http.Server | null = null;
  #heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  #tailscaleTimer: ReturnType<typeof setInterval> | null = null;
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
    this.#loadSessions();
  }

  #loadPairedTokens(): void {
    if (!this.#pairedDevicesFilePath || !fs.existsSync(this.#pairedDevicesFilePath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.#pairedDevicesFilePath, "utf8")) as PairedDeviceToken[];
      if (!Array.isArray(parsed)) return;
      const now = Date.now();
      for (const entry of parsed) {
        if (entry?.token && entry.deviceId && typeof entry.expiresAtMs === "number" && entry.expiresAtMs > now) {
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

  #loadSessions(): void {
    if (this.#sessionDb) {
      for (const row of this.#sessionDb.listBridgeSessions()) {
        try {
          const rec = JSON.parse(row.json) as BridgeSessionRecord;
          if (!rec?.id) continue;
          this.#sessions.set(rec.id, {
            ...rec,
            status: "idle",
            activeRunId: undefined,
            events: Array.isArray(rec.events) ? rec.events.slice(-MAX_SESSION_EVENTS) : [],
            nextSeq: typeof rec.nextSeq === "number" ? rec.nextSeq : (rec.events?.length ?? 0) + 1,
          });
        } catch {
          // Ignore corrupt session row.
        }
      }
      return;
    }
    if (!this.#sessionsFilePath || !fs.existsSync(this.#sessionsFilePath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.#sessionsFilePath, "utf8")) as BridgeSessionRecord[];
      if (!Array.isArray(parsed)) return;
      for (const rec of parsed) {
        if (!rec?.id) continue;
        this.#sessions.set(rec.id, {
          ...rec,
          status: "idle",
          activeRunId: undefined,
          events: Array.isArray(rec.events) ? rec.events.slice(-MAX_SESSION_EVENTS) : [],
          nextSeq: typeof rec.nextSeq === "number" ? rec.nextSeq : (rec.events?.length ?? 0) + 1,
        });
      }
    } catch {
      // Ignore corrupt persisted sessions.
    }
  }

  #saveSessions(): void {
    if (this.#sessionDb) {
      const now = Date.now();
      for (const rec of this.#sessions.values()) {
        this.#sessionDb.upsertBridgeSession(rec.id, JSON.stringify(rec), now);
      }
      return;
    }
    if (!this.#sessionsFilePath) return;
    writeJson0600(this.#sessionsFilePath, Array.from(this.#sessions.values()));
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

  async refreshTailscaleRoute(): Promise<string | null> {
    this.#tailscaleDnsName = await discoverTailscaleDnsName();
    return this.#tailscaleDnsName;
  }

  async start(): Promise<LocalBridgeInfo> {
    if (this.#server) {
      return this.getInfo();
    }

    const listenOn = (port: number): Promise<http.Server> =>
      new Promise((resolve, reject) => {
        const srv = http.createServer((req, res) => {
          void this.#handleRequest(req, res).catch((err) => {
            sendJson(res, 500, {
              ok: false,
              error: sanitizeBridgeErrorMessage(err),
            });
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

    // Attach persistent server & socket error handlers so runtime errors
    // (EADDRINUSE, ECONNRESET, EPIPE, malformed HTTP) never crash the main process.
    this.#server.on("error", (err: Error) => {
      try {
        this.#onServerError?.(err);
      } catch {
        // Ignore error callback failures.
      }
    });
    this.#server.on("connection", (socket) => {
      socket.on("error", () => {
        // Swallow per-socket ECONNRESET/EPIPE errors cleanly.
      });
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

    // Discover Tailscale MagicDNS hostname non-blockingly so first getInfo() has it ready.
    await this.refreshTailscaleRoute().catch(() => null);

    this.#heartbeatTimer = setInterval(() => {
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
    }, 15_000);
    this.#heartbeatTimer.unref?.();

    this.#tailscaleTimer = setInterval(() => {
      void this.refreshTailscaleRoute().catch(() => null);
    }, 60_000);
    this.#tailscaleTimer.unref?.();

    return this.getInfo();
  }

  async stop(): Promise<void> {
    if (this.#heartbeatTimer !== null) {
      clearInterval(this.#heartbeatTimer);
      this.#heartbeatTimer = null;
    }
    if (this.#tailscaleTimer !== null) {
      clearInterval(this.#tailscaleTimer);
      this.#tailscaleTimer = null;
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

  #appendSessionEvent(
    session: BridgeSessionRecord,
    partial: Omit<BridgeSessionEventRecord, "seq" | "sessionID" | "timestamp">,
  ): BridgeSessionEventRecord {
    const record: BridgeSessionEventRecord = {
      ...partial,
      seq: session.nextSeq++,
      sessionID: session.id,
      timestamp: new Date().toISOString(),
    };
    session.events.push(record);
    if (session.events.length > MAX_SESSION_EVENTS) {
      session.events.splice(0, session.events.length - MAX_SESSION_EVENTS);
    }
    session.updatedAt = record.timestamp;

    const frame = `id: ${record.seq}\nevent: ${record.type}\ndata: ${JSON.stringify(record)}\n\n`;
    const listeners = this.#sessionSseClients.get(session.id);
    if (listeners) {
      for (const client of listeners) {
        try {
          client.write(frame);
        } catch {
          listeners.delete(client);
        }
      }
    }
    return record;
  }

  #mirrorAgyEventToSession(ev: AgyStreamEvent): void {
    const mapped = this.#runToSession.get(ev.runId);
    if (!mapped) return;
    const session = this.#sessions.get(mapped.sessionId);
    if (!session) return;

    if (ev.type === "init" && ev.conversationId) {
      session.conversationId = ev.conversationId;
    } else if (ev.type === "title" && ev.title.trim()) {
      session.title = ev.title.trim();
    } else if (ev.type === "delta" && ev.text) {
      this.#appendSessionEvent(session, {
        type: "turn_event",
        turnNumber: mapped.turnNumber,
        event: { _tag: "TextDelta", text: ev.text },
      });
    } else if (ev.type === "thought" && ev.text) {
      this.#appendSessionEvent(session, {
        type: "turn_event",
        turnNumber: mapped.turnNumber,
        event: { _tag: "ThoughtDelta", text: ev.text },
      });
    } else if (ev.type === "plan") {
      this.#appendSessionEvent(session, {
        type: "turn_event",
        turnNumber: mapped.turnNumber,
        event: { _tag: "PlanUpdate", steps: ev.steps },
      });
    } else if (ev.type === "tool_call") {
      const tc = ev.toolCall;
      if (tc.status === "pending" || tc.status === "in_progress") {
        this.#appendSessionEvent(session, {
          type: "turn_event",
          turnNumber: mapped.turnNumber,
          event: {
            _tag: "ToolCallStart",
            id: tc.id,
            name: tc.name || tc.title,
            rawArgs: tc.command ?? tc.inputPreview ?? tc.target ?? "",
          },
        });
      } else {
        this.#appendSessionEvent(session, {
          type: "turn_event",
          turnNumber: mapped.turnNumber,
          event: {
            _tag: "ToolCallResult",
            id: tc.id,
            name: tc.name || tc.title,
            ok: tc.status === "completed",
            preview: tc.outputPreview ?? tc.title,
          },
        });
      }
    } else if (ev.type === "error") {
      this.#appendSessionEvent(session, {
        type: "turn_error",
        turnNumber: mapped.turnNumber,
        error: ev.message,
      });
    } else if (ev.type === "done") {
      session.status = "idle";
      if (session.activeRunId === ev.runId) {
        session.activeRunId = undefined;
      }
      if (ev.cancelled) {
        this.#appendSessionEvent(session, {
          type: "turn_aborted",
          turnNumber: mapped.turnNumber,
        });
      } else {
        this.#appendSessionEvent(session, {
          type: "turn_event",
          turnNumber: mapped.turnNumber,
          event: { _tag: "Done" },
        });
        this.#appendSessionEvent(session, {
          type: "turn_complete",
          turnNumber: mapped.turnNumber,
        });
      }
      this.#runToSession.delete(ev.runId);
      this.#saveSessions();
    }
  }

  broadcastEvent(ev: AgyStreamEvent): void {
    if (ev.type === "done") {
      this.#activeRuns.delete(ev.runId);
    }
    this.#mirrorAgyEventToSession(ev);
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

    // Prefer Tailscale MagicDNS (works on both Wi-Fi and cellular) or LAN as primary `url`,
    // while encoding ALL non-loopback candidate URLs in `urls` (LAN -> Tailscale -> OpenTunnel)
    // so mobile tries LAN (~3ms) -> Tailscale -> OpenTunnel seamlessly!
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

  #toSessionSummary(rec: BridgeSessionRecord) {
    return {
      id: rec.id,
      title: rec.title,
      cwd: rec.cwd,
      model: rec.model,
      status: rec.status,
      createdAt: rec.createdAt,
      updatedAt: rec.updatedAt,
      turnCount: rec.turnCount,
      permissionMode: rec.permissionMode,
      reasoningEffort: rec.reasoningEffort,
    };
  }

  #resolveAllowedCorsOrigin(originHeader: string | undefined): string | null {
    if (!originHeader) return null;
    const trimmed = originHeader.trim();
    // Electron `file://` renderer sends `Origin: file://` or `Origin: null`.
    if (trimmed === "null" || trimmed === "file://" || trimmed.startsWith("file://")) {
      return trimmed;
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
      const host = parsed.hostname.toLowerCase();
      if (host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]") {
        return trimmed;
      }
    } catch {
      return null;
    }
    return null;
  }

  async #handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Ensure request/response stream errors (ECONNRESET/EPIPE) never surface as uncaught exceptions.
    req.on("error", () => {});
    res.on("error", () => {});

    try {
      const allowedOrigin = this.#resolveAllowedCorsOrigin(
        typeof req.headers.origin === "string" ? req.headers.origin : undefined,
      );
      if (allowedOrigin) {
        res.setHeader("Access-Control-Allow-Origin", allowedOrigin);
        res.setHeader("Vary", "Origin");
        res.setHeader(
          "Access-Control-Allow-Headers",
          "Authorization, Content-Type, Accept, Cache-Control, X-Psionic-Challenge",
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

      // 1. Zero-bearer Ed25519 host-proof preflight & health endpoint
      if (req.method === "GET" && (pathname === "/api/health" || pathname === "/api/info")) {
        const challengeHeader = req.headers["x-psionic-challenge"];
        const challenge =
          typeof challengeHeader === "string" && challengeHeader.trim().length > 0
            ? challengeHeader.trim().slice(0, 128)
            : crypto.randomBytes(12).toString("hex");
        const proof = this.#signHostProof(challenge);

        const payload: BridgeHealthPayload = {
          id: this.#identity.serverId,
          hostName: this.#hostName,
          version: this.#appVersion,
          pid: process.pid,
          uptimeMs: Date.now() - this.#startedAtMs,
          activeSessions: this.#activeRuns.size,
          totalSessions: Math.max(this.#totalTurns, this.#sessions.size),
          hostPublicKey: this.#identity.publicKeyBase64Url,
          fingerprint: this.#identity.fingerprint,
          capabilities: ["acp", "workspace-git", "sessions"],
        };
        sendJson(res, 200, payload, {
          "X-Psionic-Server-Id": this.#identity.serverId,
          "X-Psionic-Host-Key": this.#identity.publicKeyBase64Url,
          "X-Psionic-Host-Proof": proof,
        });
        return;
      }

      // 2. Pairing code redemption (`POST /api/pair/redeem`)
      if (req.method === "POST" && pathname === "/api/pair/redeem") {
        const body = (await readJsonBody(req, this.#maxBodyBytes)) as {
          code?: string;
          deviceName?: string;
        };
        const submitted = typeof body.code === "string" ? body.code.trim().toUpperCase() : "";
        if (!submitted) {
          sendJson(res, 400, { ok: false, message: "Pairing code is required." });
          return;
        }
        if (Date.now() > this.#pairingExpiresAtMs) {
          sendJson(res, 401, {
            ok: false,
            message: "Pairing code expired. Rotate code on Desktop.",
          });
          return;
        }
        if (!timingSafeEqualString(submitted, this.#pairingCode)) {
          sendJson(res, 401, { ok: false, message: "Invalid pairing code." });
          return;
        }

        const deviceId = `dev_${crypto.randomBytes(8).toString("hex")}`;
        const sessionToken = `oa_pair_${crypto.randomBytes(24).toString("hex")}`;
        const expiresAtMs = Date.now() + SESSION_TTL_MS;
        const deviceName =
          typeof body.deviceName === "string" && body.deviceName.trim()
            ? body.deviceName.trim().slice(0, 80)
            : "OpenAgents Mobile";

        this.#pairedTokens.set(sessionToken, {
          deviceId,
          deviceName,
          token: sessionToken,
          expiresAtMs,
        });
        this.#savePairedTokens();

        const info = this.getInfo();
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
        return;
      }

      // 3. All ACP, Workspace Git, and Mobile Session routes require Bearer authentication
      if (!this.#isAuthorized(req)) {
        sendJson(res, 401, { ok: false, error: "Unauthorized" });
        return;
      }

      // 4. Live SSE stream for all ACP events
      if (req.method === "GET" && pathname === "/api/acp/events") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-store",
          Connection: "keep-alive",
        });
        res.write(": connected\n\n");
        this.#sseClients.add(res);
        const cleanupSse = () => {
          this.#sseClients.delete(res);
        };
        req.on("close", cleanupSse);
        res.on("close", cleanupSse);
        res.on("error", cleanupSse);
        return;
      }
      // --- Cloud Agent config auto-sync for paired Mobile devices ---
      if (req.method === "GET" && pathname === "/api/cloud-agent/config") {
        if (!this.#handlers.getCloudAgentConfig) {
          sendJson(res, 200, { url: "", token: "" });
          return;
        }
        sendJson(res, 200, await this.#handlers.getCloudAgentConfig());
        return;
      }

      // --- Desktop ACP & Workspace routes ---
      if (req.method === "GET" && pathname === "/api/acp/status") {
        sendJson(res, 200, await this.#handlers.getAgyStatus());
        return;
      }

      if (req.method === "GET" && pathname === "/api/acp/agents") {
        sendJson(res, 200, await this.#handlers.listAcpAgents());
        return;
      }

      if (req.method === "POST" && pathname === "/api/acp/turns") {
        const body = (await readJsonBody(req, this.#maxBodyBytes)) as AgyTurnRequest;
        if (!body || typeof body.runId !== "string" || typeof body.prompt !== "string") {
          sendJson(res, 400, { ok: false, error: "Invalid turn request" });
          return;
        }
        this.#activeRuns.add(body.runId);
        this.#totalTurns += 1;

        // Mirror Desktop thread activity into Mobile's `/api/session` feed seamlessly.
        const sessionId = body.threadId || `sess_${crypto.randomBytes(6).toString("hex")}`;
        let session = this.#sessions.get(sessionId);
        const nowIso = new Date().toISOString();
        if (!session) {
          session = {
            id: sessionId,
            title: body.prompt.trim().slice(0, 64) || "Desktop chat",
            cwd: body.cwd || this.#defaultCwd,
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
          this.#sessions.set(sessionId, session);
        }
        session.status = "running";
        session.activeRunId = body.runId;
        session.turnCount += 1;
        if (body.model) session.model = body.model;
        if (body.cwd) session.cwd = body.cwd;
        this.#runToSession.set(body.runId, { sessionId, turnNumber: session.turnCount });
        this.#appendSessionEvent(session, {
          type: "turn_start",
          turnNumber: session.turnCount,
          prompt: body.prompt,
        });
        this.#saveSessions();

        const result = await this.#handlers.startAgyTurn(body, (ev) => {
          this.broadcastEvent(ev);
        });
        if (!result.ok) {
          this.#activeRuns.delete(body.runId);
          session.status = "idle";
          this.#runToSession.delete(body.runId);
        }
        sendJson(res, 200, result);
        return;
      }

      const cancelMatch = /^\/api\/acp\/turns\/([^/]+)\/cancel$/.exec(pathname);
      if (req.method === "POST" && cancelMatch && cancelMatch[1]) {
        const runId = decodeURIComponent(cancelMatch[1]);
        const ok = this.#handlers.cancelAgyTurn(runId);
        if (ok) this.#activeRuns.delete(runId);
        sendJson(res, 200, { ok });
        return;
      }

      if (req.method === "POST" && pathname === "/api/workspace/inspect") {
        const body = (await readJsonBody(req, this.#maxBodyBytes)) as { cwd?: string };
        sendJson(
          res,
          200,
          await this.#handlers.inspectWorkspace(typeof body.cwd === "string" ? body.cwd : ""),
        );
        return;
      }

      if (req.method === "POST" && pathname === "/api/workspace/switch-branch") {
        const body = (await readJsonBody(req, this.#maxBodyBytes)) as { cwd?: string; branch?: string };
        if (typeof body.cwd !== "string" || typeof body.branch !== "string") {
          sendJson(res, 400, { ok: false, error: "Invalid arguments" });
          return;
        }
        sendJson(res, 200, await this.#handlers.switchGitBranch(body.cwd, body.branch));
        return;
      }

      if (req.method === "POST" && pathname === "/api/workspace/create-worktree") {
        const body = (await readJsonBody(req, this.#maxBodyBytes)) as { cwd?: string; baseBranch?: string };
        if (typeof body.cwd !== "string") {
          sendJson(res, 400, { ok: false, error: "Invalid cwd" });
          return;
        }
        sendJson(
          res,
          200,
          await this.#handlers.createGitWorktree(
            body.cwd,
            typeof body.baseBranch === "string" ? body.baseBranch : undefined,
          ),
        );
        return;
      }

      if (
        req.method === "GET" &&
        pathname === "/api/antigravity/conversations" &&
        this.#handlers.listAntigravityConversations
      ) {
        const q = url.searchParams.get("q") ?? undefined;
        const limitRaw = url.searchParams.get("limit");
        const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined;
        sendJson(
          res,
          200,
          await this.#handlers.listAntigravityConversations({
            query: q,
            limit: Number.isFinite(limit) ? limit : undefined,
          }),
        );
        return;
      }

      if (
        req.method === "POST" &&
        pathname === "/api/antigravity/import" &&
        this.#handlers.importAntigravityConversation
      ) {
        const body = (await readJsonBody(req, this.#maxBodyBytes)) as { conversationId?: string };
        if (typeof body.conversationId !== "string" || !body.conversationId.trim()) {
          sendJson(res, 400, { ok: false, error: "conversationId is required" });
          return;
        }
        sendJson(res, 200, await this.#handlers.importAntigravityConversation(body.conversationId));
        return;
      }

      // --- Local Routines Mobile Bridge Routes (Phase L3) ---
      if (req.method === "GET" && pathname === "/api/routines" && this.#handlers.listRoutines) {
        const routines = await this.#handlers.listRoutines();
        sendJson(res, 200, { ok: true, routines });
        return;
      }

      if (req.method === "POST" && pathname === "/api/routines" && this.#handlers.upsertRoutine) {
        const body = await readJsonBody(req, this.#maxBodyBytes);
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          sendJson(res, 400, { ok: false, error: "Invalid routine payload" });
          return;
        }
        const routine = await this.#handlers.upsertRoutine(body);
        if (!routine) {
          sendJson(res, 400, { ok: false, error: "Invalid routine payload" });
          return;
        }
        sendJson(res, 200, { ok: true, routine });
        return;
      }

      const routineRunNowMatch = /^\/api\/routines\/([^/]+)\/run$/.exec(pathname);
      if (
        req.method === "POST" &&
        routineRunNowMatch &&
        routineRunNowMatch[1] &&
        this.#handlers.runRoutineNow
      ) {
        let routineId: string;
        try {
          routineId = decodeURIComponent(routineRunNowMatch[1]);
        } catch {
          sendJson(res, 400, { ok: false, error: "Invalid routine id" });
          return;
        }
        const body = (await readJsonBody(req, this.#maxBodyBytes)) as { bypassGate?: unknown } | null;
        const bypassGate = Boolean(body && typeof body === "object" && body.bypassGate === true);
        const run = await this.#handlers.runRoutineNow(routineId, { bypassGate });
        if (!run) {
          sendJson(res, 404, { ok: false, error: "Routine not found" });
          return;
        }
        sendJson(res, 200, { ok: true, run });
        return;
      }

      const routineRunsMatch = /^\/api\/routines\/([^/]+)\/runs$/.exec(pathname);
      if (
        req.method === "GET" &&
        routineRunsMatch &&
        routineRunsMatch[1] &&
        this.#handlers.listRoutineRuns
      ) {
        let routineId: string;
        try {
          routineId = decodeURIComponent(routineRunsMatch[1]);
        } catch {
          sendJson(res, 400, { ok: false, error: "Invalid routine id" });
          return;
        }
        const limitRaw = url.searchParams.get("limit");
        const parsedLimit = limitRaw ? Number.parseInt(limitRaw, 10) : 50;
        const limit = Number.isFinite(parsedLimit)
          ? Math.max(1, Math.min(200, parsedLimit))
          : 50;
        const runs = await this.#handlers.listRoutineRuns(routineId, limit);
        sendJson(res, 200, { ok: true, runs });
        return;
      }

      const singleRoutineMatch = /^\/api\/routines\/([^/]+)$/.exec(pathname);
      if (singleRoutineMatch && singleRoutineMatch[1]) {
        let routineId: string;
        try {
          routineId = decodeURIComponent(singleRoutineMatch[1]);
        } catch {
          sendJson(res, 400, { ok: false, error: "Invalid routine id" });
          return;
        }
        if (req.method === "GET" && this.#handlers.listRoutines) {
          const routines = await this.#handlers.listRoutines();
          const routine = routines.find((r) => r.id === routineId);
          if (!routine) {
            sendJson(res, 404, { ok: false, error: "Routine not found" });
            return;
          }
          sendJson(res, 200, { ok: true, routine });
          return;
        }
        if (
          req.method === "PATCH" &&
          this.#handlers.listRoutines &&
          this.#handlers.upsertRoutine
        ) {
          const routines = await this.#handlers.listRoutines();
          const existing = routines.find((r) => r.id === routineId);
          if (!existing) {
            sendJson(res, 404, { ok: false, error: "Routine not found" });
            return;
          }
          const patch = await readJsonBody(req, this.#maxBodyBytes);
          if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
            sendJson(res, 400, { ok: false, error: "Invalid routine update" });
            return;
          }
          const updated = await this.#handlers.upsertRoutine({
            ...existing,
            ...(patch as Record<string, unknown>),
            id: routineId,
          });
          if (!updated) {
            sendJson(res, 400, { ok: false, error: "Invalid routine update" });
            return;
          }
          sendJson(res, 200, { ok: true, routine: updated });
          return;
        }
        if (req.method === "DELETE" && this.#handlers.deleteRoutine) {
          const deleted = await this.#handlers.deleteRoutine(routineId);
          if (!deleted) {
            sendJson(res, 404, { ok: false, error: "Routine not found" });
            return;
          }
          sendJson(res, 200, { ok: true, deleted: true, id: routineId });
          return;
        }
      }

      // --- Local Memory & Personas Mobile Bridge Routes (Phase L3) ---
      const hasMemoryStore = Boolean(this.#handlers.listMemoryItems || this.#sessionDb);
      if (pathname === "/api/memory" && hasMemoryStore) {
        if (req.method === "GET") {
          const query = parseSyncQuery(url);
          const items = this.#handlers.listMemoryItems
            ? await this.#handlers.listMemoryItems(query)
            : this.#sessionDb!.listMemoryItems(query);
          sendJson(res, 200, { ok: true, items, cursor: computeSyncCursor(items) });
          return;
        }
        if (req.method === "PUT") {
          const body = await readJsonBody(req, this.#maxBodyBytes);
          const rawList = Array.isArray(body)
            ? body
            : body && typeof body === "object" && Array.isArray((body as { items?: unknown }).items)
              ? ((body as { items: unknown[] }).items)
              : body && typeof body === "object" && "id" in (body as Record<string, unknown>)
                ? [body]
                : null;
          if (!rawList) {
            sendJson(res, 400, { ok: false, error: "Invalid memory payload" });
            return;
          }
          const normalized: MemoryRecord[] = [];
          for (const entry of rawList) {
            const rec = normalizeMemoryRecord(entry);
            if (!rec) {
              sendJson(res, 400, { ok: false, error: "Invalid memory item" });
              return;
            }
            normalized.push(rec);
          }
          const stored = this.#handlers.upsertMemoryItems
            ? await this.#handlers.upsertMemoryItems(normalized)
            : this.#sessionDb!.upsertMemoryItems(normalized);
          sendJson(res, 200, {
            ok: true,
            items: stored,
            applied: stored.length,
            cursor: computeSyncCursor(stored),
          });
          return;
        }
      }

      const hasPersonasStore = Boolean(this.#handlers.listPersonas || this.#sessionDb);
      if (pathname === "/api/personas" && hasPersonasStore) {
        if (req.method === "GET") {
          const query = parseSyncQuery(url);
          const personas = this.#handlers.listPersonas
            ? await this.#handlers.listPersonas(query)
            : this.#sessionDb!.listPersonas(query);
          sendJson(res, 200, { ok: true, personas, cursor: computeSyncCursor(personas) });
          return;
        }
        if (req.method === "PUT") {
          const body = await readJsonBody(req, this.#maxBodyBytes);
          const rawList = Array.isArray(body)
            ? body
            : body &&
                typeof body === "object" &&
                Array.isArray((body as { personas?: unknown }).personas)
              ? ((body as { personas: unknown[] }).personas)
              : body && typeof body === "object" && "id" in (body as Record<string, unknown>)
                ? [body]
                : null;
          if (!rawList) {
            sendJson(res, 400, { ok: false, error: "Invalid personas payload" });
            return;
          }
          const normalized: AgentPersonaRecord[] = [];
          for (const entry of rawList) {
            const rec = normalizePersonaRecord(entry);
            if (!rec) {
              sendJson(res, 400, { ok: false, error: "Invalid persona record" });
              return;
            }
            normalized.push(rec);
          }
          const stored = this.#handlers.upsertPersonas
            ? await this.#handlers.upsertPersonas(normalized)
            : this.#sessionDb!.upsertPersonas(normalized);
          sendJson(res, 200, {
            ok: true,
            personas: stored,
            applied: stored.length,
            cursor: computeSyncCursor(stored),
          });
          return;
        }
      }

      // --- Mobile Session & Capabilities Compatibility Routes ---
      if (req.method === "GET" && pathname === "/api/capabilities") {
        const [agyStatus, agents] = await Promise.all([
          this.#handlers.getAgyStatus().catch(() => null),
          this.#handlers.listAcpAgents().catch(() => []),
        ]);
        const models = (agyStatus?.models ?? []).map((m) => ({
          id: m.id,
          label: m.label,
          provider: "antigravity",
        }));
        sendJson(res, 200, {
          ok: true,
          hostKind: "openagents-desktop",
          hostName: this.#hostName,
          version: this.#appVersion,
          defaultCwd: agyStatus?.defaultCwd ?? this.#defaultCwd,
          defaultModel: models[0]?.id ?? "google/gemini-4-neon",
          models,
          agents,
          routines: Boolean(this.#handlers.listRoutines),
          memory: Boolean(this.#handlers.listMemoryItems || this.#sessionDb),
          personas: Boolean(this.#handlers.listPersonas || this.#sessionDb),
          plugins: [],
          skills: [],
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/session") {
        const limitRaw = url.searchParams.get("limit");
        const limit = limitRaw ? Math.max(1, Math.min(200, Number.parseInt(limitRaw, 10) || 40)) : 40;
        const sessions = Array.from(this.#sessions.values())
          .filter((s) => !s.archived)
          .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
          .slice(0, limit)
          .map((s) => this.#toSessionSummary(s));
        sendJson(res, 200, { ok: true, sessions });
        return;
      }

      if (req.method === "POST" && pathname === "/api/session") {
        const body = (await readJsonBody(req, this.#maxBodyBytes)) as {
          title?: string;
          cwd?: string;
          model?: string;
          permissionMode?: string;
          reasoningEffort?: string;
        };
        const nowIso = new Date().toISOString();
        const id = `oa_sess_${crypto.randomBytes(6).toString("hex")}`;
        const rec: BridgeSessionRecord = {
          id,
          title: body.title?.trim() || "New chat",
          cwd: body.cwd?.trim() || this.#defaultCwd,
          model: body.model?.trim() || "google/gemini-4-neon",
          status: "idle",
          createdAt: nowIso,
          updatedAt: nowIso,
          turnCount: 0,
          permissionMode: body.permissionMode?.trim() || "bypassPermissions",
          reasoningEffort: normalizeEffort(body.reasoningEffort),
          nextSeq: 1,
          events: [],
        };
        this.#sessions.set(id, rec);
        this.#saveSessions();
        sendJson(res, 200, { ok: true, session: this.#toSessionSummary(rec) });
        return;
      }

      const logMatch = /^\/api\/session\/([^/]+)\/log$/.exec(pathname);
      if (req.method === "GET" && logMatch && logMatch[1]) {
        const sessionId = decodeURIComponent(logMatch[1]);
        const session = this.#sessions.get(sessionId);
        if (!session) {
          sendJson(res, 404, { ok: false, error: "Session not found" });
          return;
        }
        const afterRaw = url.searchParams.get("after");
        const afterSeq = afterRaw ? Number.parseInt(afterRaw, 10) || 0 : 0;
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
          return;
        }

        let set = this.#sessionSseClients.get(sessionId);
        if (!set) {
          set = new Set();
          this.#sessionSseClients.set(sessionId, set);
        }
        set.add(res);
        const cleanupSessionSse = () => {
          set?.delete(res);
        };
        req.on("close", cleanupSessionSse);
        res.on("close", cleanupSessionSse);
        res.on("error", cleanupSessionSse);
        return;
      }

      const promptMatch = /^\/api\/session\/([^/]+)\/prompt$/.exec(pathname);
      if (req.method === "POST" && promptMatch && promptMatch[1]) {
        const sessionId = decodeURIComponent(promptMatch[1]);
        let session = this.#sessions.get(sessionId);
        if (!session) {
          const nowIso = new Date().toISOString();
          session = {
            id: sessionId,
            title: "New chat",
            cwd: this.#defaultCwd,
            model: "google/gemini-4-neon",
            status: "idle",
            createdAt: nowIso,
            updatedAt: nowIso,
            turnCount: 0,
            permissionMode: "bypassPermissions",
            reasoningEffort: "medium",
            nextSeq: 1,
            events: [],
          };
          this.#sessions.set(sessionId, session);
        }
        const body = (await readJsonBody(req, this.#maxBodyBytes)) as { prompt?: string; model?: string; effort?: string };
        const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
        if (!prompt) {
          sendJson(res, 400, { ok: false, error: "Prompt is required" });
          return;
        }
        const runId = `run_${crypto.randomBytes(6).toString("hex")}`;
        this.#activeRuns.add(runId);
        this.#totalTurns += 1;
        session.turnCount += 1;
        session.status = "running";
        session.activeRunId = runId;
        if (session.title === "New chat") {
          session.title = prompt.slice(0, 64);
        }
        if (body.model) session.model = body.model;
        if (body.effort) session.reasoningEffort = normalizeEffort(body.effort);

        const startEv = this.#appendSessionEvent(session, {
          type: "turn_start",
          turnNumber: session.turnCount,
          prompt,
        });
        this.#runToSession.set(runId, { sessionId, turnNumber: session.turnCount });
        this.#saveSessions();

        const turnReq: AgyTurnRequest = {
          runId,
          threadId: sessionId,
          prompt,
          cwd: session.cwd,
          model: session.model,
          effort: session.reasoningEffort,
          ...(session.conversationId ? { conversationId: session.conversationId } : {}),
        };
        const result = await this.#handlers.startAgyTurn(turnReq, (ev) => {
          this.broadcastEvent(ev);
        });
        if (!result.ok) {
          this.#activeRuns.delete(runId);
          session.status = "idle";
          session.activeRunId = undefined;
          this.#runToSession.delete(runId);
          const sanitizedError = sanitizeBridgeErrorMessage(
            result.error ?? "Failed to start turn",
          );
          this.#appendSessionEvent(session, {
            type: "turn_error",
            turnNumber: session.turnCount,
            error: sanitizedError,
          });
          this.#saveSessions();
          sendJson(res, 500, { ok: false, error: sanitizedError });
          return;
        }
        sendJson(res, 200, {
          accepted: true,
          turnNumber: session.turnCount,
          startSeq: startEv.seq,
          runId,
        });
        return;
      }

      const abortMatch = /^\/api\/session\/([^/]+)\/abort$/.exec(pathname);
      if (req.method === "POST" && abortMatch && abortMatch[1]) {
        const sessionId = decodeURIComponent(abortMatch[1]);
        const session = this.#sessions.get(sessionId);
        let interrupted = false;
        if (session?.activeRunId) {
          interrupted = this.#handlers.cancelAgyTurn(session.activeRunId);
          this.#activeRuns.delete(session.activeRunId);
          session.status = "idle";
          session.activeRunId = undefined;
          this.#appendSessionEvent(session, {
            type: "turn_aborted",
            turnNumber: session.turnCount,
          });
          this.#saveSessions();
        }
        sendJson(res, 200, { ok: true, interrupted });
        return;
      }

      const archiveMatch = /^\/api\/session\/([^/]+)\/archive$/.exec(pathname);
      if (req.method === "POST" && archiveMatch && archiveMatch[1]) {
        const sessionId = decodeURIComponent(archiveMatch[1]);
        const session = this.#sessions.get(sessionId);
        if (session) {
          session.archived = true;
          this.#saveSessions();
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      const singleSessionMatch = /^\/api\/session\/([^/]+)$/.exec(pathname);
      if (singleSessionMatch && singleSessionMatch[1]) {
        const sessionId = decodeURIComponent(singleSessionMatch[1]);
        if (req.method === "GET") {
          const session = this.#sessions.get(sessionId);
          if (!session) {
            sendJson(res, 404, { ok: false, error: "Session not found" });
            return;
          }
          sendJson(res, 200, { ok: true, session: this.#toSessionSummary(session) });
          return;
        }
        if (req.method === "DELETE") {
          this.#sessions.delete(sessionId);
          this.#saveSessions();
          sendJson(res, 200, { ok: true });
          return;
        }
      }

      sendJson(res, 404, { ok: false, error: "Not found" });
    } catch (err) {
      if (err instanceof RequestAbortedError) {
        return;
      }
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
      sendJson(res, 500, {
        ok: false,
        error: sanitizeBridgeErrorMessage(err),
      });
    }
  }
}
