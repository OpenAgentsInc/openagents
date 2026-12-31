import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  AutopilotAuditAction,
  AutopilotAuditEntry,
  AutopilotAuditStatus,
} from "@openagentsinc/app-contracts";
import { redactSecrets, scrubDiagnosticRoute } from "@openagentsinc/shared/app";
import type { SecureStoreRecoveryInfo } from "./secureStore.ts";
import type { SessionDbRecoveryInfo } from "./sessionDb.ts";

export interface AutopilotAuditLogOptions {
  /** Absolute path (or lazy resolver) for the active JSONL audit log file. */
  readonly logFilePath: string | (() => string);
  /** Maximum byte size of the active log file before rotating. Default: 256 KiB. */
  readonly maxBytes?: number;
  /** Number of rotated archive files to retain (e.g. `.1`, `.2`). Default: 2. */
  readonly maxRotatedFiles?: number;
  /** Maximum characters kept for `summary` after redaction and single-line normalization. Default: 320. */
  readonly maxSummaryChars?: number;
  /** Injectable clock for deterministic testing. */
  readonly now?: () => number;
  /** Injectable ID generator for deterministic testing. */
  readonly idGenerator?: () => string;
}

export interface AutopilotAuditRecordInput {
  readonly action: AutopilotAuditAction;
  readonly summary: string;
  readonly targetId?: string;
  readonly status: AutopilotAuditStatus;
}

export const DEFAULT_AUTOPILOT_AUDIT_MAX_BYTES = 256 * 1024;
export const DEFAULT_AUTOPILOT_AUDIT_MAX_ROTATED_FILES = 2;
export const DEFAULT_AUTOPILOT_AUDIT_MAX_SUMMARY_CHARS = 320;
export const DEFAULT_AUTOPILOT_AUDIT_READ_LIMIT = 50;
const MAX_AUTOPILOT_AUDIT_READ_LIMIT = 500;
const MAX_TARGET_ID_CHARS = 160;

const VALID_AUDIT_STATUSES = new Set<AutopilotAuditStatus>(["ok", "skipped", "error"]);

/**
 * Scrubs sensitive URL parameters/routes and all 11 secret classes, collapses
 * newlines into single spaces, and truncates to `maxChars`.
 */
export function sanitizeAuditText(value: string, maxChars: number): string {
  if (!value) return "";
  const scrubbed = redactSecrets(scrubDiagnosticRoute(value));
  const singleLine = scrubbed.replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
  if (singleLine.length <= maxChars) {
    return singleLine;
  }
  return `${singleLine.slice(0, Math.max(0, maxChars - 14))}...[truncated]`;
}

function isValidAuditEntry(raw: unknown): raw is AutopilotAuditEntry {
  if (!raw || typeof raw !== "object") return false;
  const obj = raw as Record<string, unknown>;
  return (
    typeof obj.id === "string" &&
    obj.id.length > 0 &&
    typeof obj.timestamp === "string" &&
    obj.timestamp.length > 0 &&
    typeof obj.action === "string" &&
    obj.action.length > 0 &&
    typeof obj.summary === "string" &&
    typeof obj.status === "string" &&
    VALID_AUDIT_STATUSES.has(obj.status as AutopilotAuditStatus) &&
    (obj.targetId === undefined || typeof obj.targetId === "string")
  );
}

/**
 * Bounded, secret-redacted `0o600` JSONL audit log for Autopilot actions.
 * All filesystem operations are fail-safe so audit logging never throws or
 * interferes with normal IPC or routine execution.
 */
export class AutopilotAuditLogStore {
  private readonly resolvePath: () => string;
  private readonly maxBytes: number;
  private readonly maxRotatedFiles: number;
  private readonly maxSummaryChars: number;
  private readonly now: () => number;
  private readonly idGenerator: () => string;

  constructor(options: AutopilotAuditLogOptions) {
    this.resolvePath =
      typeof options.logFilePath === "function"
        ? options.logFilePath
        : () => options.logFilePath as string;
    this.maxBytes = Math.max(256, options.maxBytes ?? DEFAULT_AUTOPILOT_AUDIT_MAX_BYTES);
    this.maxRotatedFiles = Math.max(
      0,
      options.maxRotatedFiles ?? DEFAULT_AUTOPILOT_AUDIT_MAX_ROTATED_FILES,
    );
    this.maxSummaryChars = Math.max(
      32,
      options.maxSummaryChars ?? DEFAULT_AUTOPILOT_AUDIT_MAX_SUMMARY_CHARS,
    );
    this.now = options.now ?? (() => Date.now());
    this.idGenerator = options.idGenerator ?? (() => crypto.randomUUID());
  }

  getLogFilePath(): string {
    return this.resolvePath();
  }

  record(input: AutopilotAuditRecordInput): AutopilotAuditEntry {
    const targetId =
      input.targetId !== undefined
        ? sanitizeAuditText(input.targetId, MAX_TARGET_ID_CHARS)
        : undefined;

    const entry: AutopilotAuditEntry = {
      id: this.idGenerator(),
      timestamp: new Date(this.now()).toISOString(),
      action: input.action,
      summary: sanitizeAuditText(input.summary, this.maxSummaryChars),
      ...(targetId ? { targetId } : {}),
      status: input.status,
    };

    const line = `${JSON.stringify(entry)}\n`;
    this.appendLine(line);
    return entry;
  }

  /**
   * Returns up to `limit` most recent audit entries in reverse-chronological order
   * (newest first), spanning the active log file and rotated archives if needed.
   * Corrupt or partial JSONL lines and filesystem errors are ignored gracefully.
   */
  readRecent(limit = DEFAULT_AUTOPILOT_AUDIT_READ_LIMIT): AutopilotAuditEntry[] {
    if (!Number.isFinite(limit) || limit <= 0) {
      return [];
    }
    const boundedLimit = Math.min(Math.floor(limit), MAX_AUTOPILOT_AUDIT_READ_LIMIT);

    try {
      const basePath = this.resolvePath();
      const candidateFiles = [basePath];
      for (let i = 1; i <= this.maxRotatedFiles; i += 1) {
        candidateFiles.push(`${basePath}.${i}`);
      }

      const recent: AutopilotAuditEntry[] = [];
      for (const filePath of candidateFiles) {
        if (recent.length >= boundedLimit) break;
        const parsed = this.readEntriesFromFile(filePath);
        for (let i = parsed.length - 1; i >= 0 && recent.length < boundedLimit; i -= 1) {
          recent.push(parsed[i]!);
        }
      }
      return recent;
    } catch {
      return [];
    }
  }

  private readEntriesFromFile(filePath: string): AutopilotAuditEntry[] {
    try {
      if (!fs.existsSync(filePath)) return [];
      const raw = fs.readFileSync(filePath, "utf8");
      const entries: AutopilotAuditEntry[] = [];
      for (const line of raw.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed: unknown = JSON.parse(trimmed);
          if (isValidAuditEntry(parsed)) {
            entries.push(parsed);
          }
        } catch {
          // Ignore corrupt or partial JSONL lines.
        }
      }
      return entries;
    } catch {
      return [];
    }
  }

  private appendLine(line: string): void {
    try {
      const filePath = this.resolvePath();
      const dir = path.dirname(filePath);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

      const lineBytes = Buffer.byteLength(line, "utf8");
      const currentSize = this.getFileSize(filePath);
      if (currentSize > 0 && currentSize + lineBytes > this.maxBytes) {
        this.rotateFiles(filePath);
      }

      fs.appendFileSync(filePath, line, { encoding: "utf8", mode: 0o600 });
    } catch {
      // Never throw from audit logging.
    }
  }

  private getFileSize(filePath: string): number {
    try {
      return fs.statSync(filePath).size;
    } catch {
      return 0;
    }
  }

  private rotateFiles(filePath: string): void {
    if (this.maxRotatedFiles === 0) {
      try {
        fs.unlinkSync(filePath);
      } catch {
        // Ignore if already removed.
      }
      return;
    }

    // Delete the oldest archive if present, then shift .(n-1) -> .n down to active -> .1.
    const oldest = `${filePath}.${this.maxRotatedFiles}`;
    try {
      if (fs.existsSync(oldest)) {
        fs.unlinkSync(oldest);
      }
    } catch {
      // Best effort.
    }

    for (let i = this.maxRotatedFiles - 1; i >= 1; i -= 1) {
      const src = `${filePath}.${i}`;
      const dst = `${filePath}.${i + 1}`;
      try {
        if (fs.existsSync(src)) {
          fs.renameSync(src, dst);
        }
      } catch {
        // Best effort.
      }
    }

    try {
      if (fs.existsSync(filePath)) {
        fs.renameSync(filePath, `${filePath}.1`);
      }
    } catch {
      // Best effort.
    }
  }
}

export interface StartupRecoverySources {
  readonly secureStoreRecovery?: SecureStoreRecoveryInfo | null;
  readonly sessionDbRecovery?: SessionDbRecoveryInfo | null;
}

/**
 * Records structured startup recovery telemetry in `AutopilotAuditLogStore`
 * whenever `DesktopSecureStore` or `DesktopSessionDb` quarantined/recovered
 * from corrupt local storage on launch.
 */
export function recordStartupRecoveryTelemetry(
  auditLog: Pick<AutopilotAuditLogStore, "record">,
  sources: StartupRecoverySources,
): number {
  let recorded = 0;

  const secure = sources.secureStoreRecovery;
  if (
    secure &&
    (secure.recoveredFromCorruption ||
      secure.quarantinedPath !== null ||
      secure.droppedMalformedEntries > 0)
  ) {
    const details: string[] = [];
    if (secure.quarantinedPath) {
      details.push(`quarantined ${path.basename(secure.quarantinedPath)}`);
    }
    if (secure.droppedMalformedEntries > 0) {
      details.push(
        `dropped ${secure.droppedMalformedEntries} malformed ${
          secure.droppedMalformedEntries === 1 ? "entry" : "entries"
        }`,
      );
    }
    auditLog.record({
      action: "storage.recovered",
      targetId: "secure-store",
      summary:
        details.length > 0
          ? `Recovered encrypted secure store on startup (${details.join(", ")}).`
          : "Recovered encrypted secure store from corruption on startup.",
      status: "ok",
    });
    recorded += 1;
  }

  const db = sources.sessionDbRecovery;
  if (db && (db.recoveredFromCorruptDb || db.quarantinedPath !== null)) {
    const details: string[] = [];
    if (db.quarantinedPath) {
      details.push(`quarantined ${path.basename(db.quarantinedPath)}`);
    }
    if (db.reason) {
      details.push(db.reason);
    }
    auditLog.record({
      action: "storage.recovered",
      targetId: "session-db",
      summary:
        details.length > 0
          ? `Recovered desktop session database on startup (${details.join("; ")}).`
          : "Recovered desktop session database from corruption on startup.",
      status: "ok",
    });
    recorded += 1;
  }

  return recorded;
}
