import type { IncomingMessage, ServerResponse } from "node:http";
import type {
  AgentPersonaRecord,
  AgyEffortLevel,
  MemoryCategory,
  MemoryRecord,
  MemoryScope,
  RoutineExecutionTarget,
} from "@openagentsinc/app-contracts";
import { redactSecrets, scrubDiagnosticRoute } from "@openagentsinc/shared/app";
import { MAX_BODY_BYTES } from "./types.ts";

const VALID_MEMORY_CATEGORIES = new Set<MemoryCategory>([
  "preference",
  "project",
  "work",
  "fact",
]);
const VALID_HARNESSES = new Set(["psionic-code", "antigravity", "opencode", "droid", "maple"]);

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
        ? (obj.harness as "psionic-code" | "antigravity" | "opencode" | "droid" | "maple")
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

export function normalizeMemoryRecord(raw: unknown): MemoryRecord | null {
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

export function normalizePersonaRecord(raw: unknown): AgentPersonaRecord | null {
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

export function parseSyncQuery(url: URL): {
  readonly includeDeleted: boolean;
  readonly since?: number;
} {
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

export function computeSyncCursor(records: ReadonlyArray<{ readonly updatedAt: number }>): number {
  let max = 0;
  for (const r of records) {
    if (r.updatedAt > max) max = r.updatedAt;
  }
  return max;
}

export class PayloadTooLargeError extends Error {
  constructor(maxBytes = MAX_BODY_BYTES) {
    const label =
      maxBytes >= 1024 * 1024 && maxBytes % (1024 * 1024) === 0
        ? `${maxBytes / (1024 * 1024)} MB`
        : `${maxBytes} bytes`;
    super(`Request body too large (max ${label})`);
    this.name = "PayloadTooLargeError";
  }
}

export class InvalidJsonBodyError extends Error {
  constructor() {
    super("Invalid JSON body");
    this.name = "InvalidJsonBodyError";
  }
}

export class RequestAbortedError extends Error {
  constructor(message = "Request stream aborted") {
    super(message);
    this.name = "RequestAbortedError";
  }
}

const BRIDGE_TOKEN_RE = /\boa_(?:local|pair)_[0-9a-f]{12,}\b/gi;
const MAX_BRIDGE_ERROR_CHARS = 500;

export function sanitizeBridgeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : "";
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

export async function readJsonBody(
  req: IncomingMessage,
  maxBytes = MAX_BODY_BYTES,
): Promise<unknown> {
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

export function sendJson(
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

export function normalizeEffort(raw: unknown): AgyEffortLevel {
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

export function resolveAllowedCorsOrigin(originHeader: string | undefined): string | null {
  if (!originHeader) return null;
  const trimmed = originHeader.trim();
  if (
    trimmed === "null" ||
    trimmed === "oa-app://renderer" ||
    trimmed === "file://" ||
    trimmed.startsWith("file://")
  ) {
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
