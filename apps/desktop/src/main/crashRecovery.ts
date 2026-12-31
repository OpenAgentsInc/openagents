import fs from "node:fs";
import path from "node:path";
import { redactSecrets, scrubDiagnosticRoute } from "@openagentsinc/shared/app";

export type CrashEventKind =
  | "uncaughtException"
  | "unhandledRejection"
  | "render-process-gone"
  | "child-process-gone";

export interface CrashLogEntry {
  readonly timestamp: string;
  readonly kind: CrashEventKind;
  readonly message: string;
  readonly name?: string;
  readonly stack?: string;
  readonly reason?: string;
  readonly exitCode?: number;
  readonly processType?: string;
  readonly processName?: string;
  readonly webContentsId?: number;
  readonly attempt?: number;
  readonly backoffMs?: number;
  readonly recoveryExhausted?: boolean;
}

export interface CrashLogOptions {
  /** Absolute path (or lazy resolver) for the active JSONL crash log file. */
  readonly logFilePath: string | (() => string);
  /** Maximum byte size of the active log file before rotating. Default: 256 KiB. */
  readonly maxBytes?: number;
  /** Number of rotated archive files to retain (e.g. `.1`, `.2`). Default: 2. */
  readonly maxRotatedFiles?: number;
  /** Maximum characters kept for `message` after redaction. Default: 2000. */
  readonly maxMessageChars?: number;
  /** Maximum characters kept for `stack` after redaction. Default: 8000. */
  readonly maxStackChars?: number;
  /** Injectable clock for deterministic testing. */
  readonly now?: () => number;
  /** Optional stderr/console sink; defaults to `console.error`. */
  readonly onConsoleError?: (line: string) => void;
}

export const DEFAULT_CRASH_LOG_MAX_BYTES = 256 * 1024;
export const DEFAULT_CRASH_LOG_MAX_ROTATED_FILES = 2;
const DEFAULT_MAX_MESSAGE_CHARS = 2_000;
const DEFAULT_MAX_STACK_CHARS = 8_000;

/**
 * Scrubs sensitive route segments, query parameters, and all 11 secret classes
 * from any diagnostic string before it can be persisted or printed.
 */
export function sanitizeCrashText(value: string, maxChars: number): string {
  if (!value) return "";
  const scrubbed = redactSecrets(scrubDiagnosticRoute(value));
  if (scrubbed.length <= maxChars) {
    return scrubbed;
  }
  return `${scrubbed.slice(0, Math.max(0, maxChars - 14))}...[truncated]`;
}

/**
 * Normalizes an arbitrary thrown value or rejection reason into redacted
 * `{ name, message, stack }` fields suitable for structured crash logging.
 */
export function normalizeCrashError(
  error: unknown,
  maxMessageChars = DEFAULT_MAX_MESSAGE_CHARS,
  maxStackChars = DEFAULT_MAX_STACK_CHARS,
): { readonly name?: string; readonly message: string; readonly stack?: string } {
  if (error instanceof Error) {
    return {
      name: sanitizeCrashText(error.name || "Error", 120),
      message: sanitizeCrashText(error.message || "(no message)", maxMessageChars),
      stack: error.stack ? sanitizeCrashText(error.stack, maxStackChars) : undefined,
    };
  }
  if (typeof error === "string") {
    return { message: sanitizeCrashText(error, maxMessageChars) };
  }
  try {
    const serialized = JSON.stringify(error);
    return {
      message: sanitizeCrashText(
        serialized !== undefined ? serialized : String(error),
        maxMessageChars,
      ),
    };
  } catch {
    return { message: sanitizeCrashText(String(error), maxMessageChars) };
  }
}

/**
 * Bounded, secret-redacted JSONL crash log writer with size-based rotation.
 * All filesystem operations are fail-safe so logging errors never cascade into
 * secondary main-process crashes.
 */
export class CrashLogStore {
  private readonly resolvePath: () => string;
  private readonly maxBytes: number;
  private readonly maxRotatedFiles: number;
  private readonly maxMessageChars: number;
  private readonly maxStackChars: number;
  private readonly now: () => number;
  private readonly onConsoleError: ((line: string) => void) | undefined;

  constructor(options: CrashLogOptions) {
    this.resolvePath =
      typeof options.logFilePath === "function"
        ? options.logFilePath
        : () => options.logFilePath as string;
    this.maxBytes = Math.max(256, options.maxBytes ?? DEFAULT_CRASH_LOG_MAX_BYTES);
    this.maxRotatedFiles = Math.max(
      0,
      options.maxRotatedFiles ?? DEFAULT_CRASH_LOG_MAX_ROTATED_FILES,
    );
    this.maxMessageChars = Math.max(64, options.maxMessageChars ?? DEFAULT_MAX_MESSAGE_CHARS);
    this.maxStackChars = Math.max(128, options.maxStackChars ?? DEFAULT_MAX_STACK_CHARS);
    this.now = options.now ?? (() => Date.now());
    this.onConsoleError = options.onConsoleError;
  }

  getLogFilePath(): string {
    return this.resolvePath();
  }

  record(
    input: Omit<CrashLogEntry, "timestamp" | "message"> & {
      readonly message: string;
    },
  ): CrashLogEntry {
    const entry: CrashLogEntry = {
      timestamp: new Date(this.now()).toISOString(),
      kind: input.kind,
      message: sanitizeCrashText(input.message, this.maxMessageChars),
      ...(input.name !== undefined
        ? { name: sanitizeCrashText(input.name, 120) }
        : {}),
      ...(input.stack !== undefined
        ? { stack: sanitizeCrashText(input.stack, this.maxStackChars) }
        : {}),
      ...(input.reason !== undefined
        ? { reason: sanitizeCrashText(input.reason, 120) }
        : {}),
      ...(input.exitCode !== undefined ? { exitCode: input.exitCode } : {}),
      ...(input.processType !== undefined
        ? { processType: sanitizeCrashText(input.processType, 120) }
        : {}),
      ...(input.processName !== undefined
        ? { processName: sanitizeCrashText(input.processName, 200) }
        : {}),
      ...(input.webContentsId !== undefined
        ? { webContentsId: input.webContentsId }
        : {}),
      ...(input.attempt !== undefined ? { attempt: input.attempt } : {}),
      ...(input.backoffMs !== undefined ? { backoffMs: input.backoffMs } : {}),
      ...(input.recoveryExhausted !== undefined
        ? { recoveryExhausted: input.recoveryExhausted }
        : {}),
    };

    const line = `${JSON.stringify(entry)}\n`;
    this.appendLine(line);

    if (this.onConsoleError) {
      try {
        this.onConsoleError(
          `[OpenAgents CrashRecovery] ${entry.kind}: ${entry.message}`,
        );
      } catch {
        // Ignore console sink errors.
      }
    }

    return entry;
  }

  recordError(kind: "uncaughtException" | "unhandledRejection", error: unknown): CrashLogEntry {
    const normalized = normalizeCrashError(
      error,
      this.maxMessageChars,
      this.maxStackChars,
    );
    return this.record({
      kind,
      name: normalized.name,
      message: normalized.message,
      stack: normalized.stack,
    });
  }

  readEntries(): CrashLogEntry[] {
    try {
      const filePath = this.resolvePath();
      if (!fs.existsSync(filePath)) return [];
      const raw = fs.readFileSync(filePath, "utf8");
      const entries: CrashLogEntry[] = [];
      for (const line of raw.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          entries.push(JSON.parse(trimmed) as CrashLogEntry);
        } catch {
          // Skip malformed lines.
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
      // Never throw from crash logging.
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

export interface ProcessCrashTarget {
  on(event: "uncaughtException", listener: (error: Error) => void): unknown;
  on(
    event: "unhandledRejection",
    listener: (reason: unknown, promise: Promise<unknown>) => void,
  ): unknown;
  off(event: "uncaughtException", listener: (error: Error) => void): unknown;
  off(
    event: "unhandledRejection",
    listener: (reason: unknown, promise: Promise<unknown>) => void,
  ): unknown;
}

export interface InstalledCrashGuards {
  readonly dispose: () => void;
}

/**
 * Installs main-process `uncaughtException` and `unhandledRejection` handlers
 * that record redacted crash entries instead of silently terminating or crashing
 * on recoverable async rejections.
 */
export function installProcessCrashGuards(
  crashLog: CrashLogStore,
  target: ProcessCrashTarget = process,
): InstalledCrashGuards {
  const onUncaughtException = (error: Error) => {
    crashLog.recordError("uncaughtException", error);
  };

  const onUnhandledRejection = (reason: unknown) => {
    crashLog.recordError("unhandledRejection", reason);
  };

  target.on("uncaughtException", onUncaughtException);
  target.on("unhandledRejection", onUnhandledRejection);

  let disposed = false;
  return {
    dispose: () => {
      if (disposed) return;
      disposed = true;
      target.off("uncaughtException", onUncaughtException);
      target.off("unhandledRejection", onUnhandledRejection);
    },
  };
}

export interface ChildProcessGoneDetailsLike {
  readonly type: string;
  readonly reason: string;
  readonly exitCode: number;
  readonly serviceName?: string;
  readonly name?: string;
}

export interface ChildProcessCrashApp {
  on(
    event: "child-process-gone",
    listener: (event: unknown, details: ChildProcessGoneDetailsLike) => void,
  ): unknown;
  off?(
    event: "child-process-gone",
    listener: (event: unknown, details: ChildProcessGoneDetailsLike) => void,
  ): unknown;
}

/**
 * Records abnormal Electron child-process exits (GPU, utility, network, etc.)
 * into the redacted crash log while ignoring clean exits.
 */
export function attachChildProcessCrashGuard(
  appLike: ChildProcessCrashApp,
  crashLog: CrashLogStore,
): InstalledCrashGuards {
  const onChildProcessGone = (_event: unknown, details: ChildProcessGoneDetailsLike) => {
    if (details.reason === "clean-exit") return;
    const processName = details.serviceName || details.name;
    crashLog.record({
      kind: "child-process-gone",
      message: `Child process (${details.type}) exited abnormally: ${details.reason} (code ${details.exitCode})`,
      reason: details.reason,
      exitCode: details.exitCode,
      processType: details.type,
      ...(processName ? { processName } : {}),
    });
  };

  appLike.on("child-process-gone", onChildProcessGone);

  let disposed = false;
  return {
    dispose: () => {
      if (disposed) return;
      disposed = true;
      appLike.off?.("child-process-gone", onChildProcessGone);
    },
  };
}

export interface CircuitBreakerOptions {
  /** Maximum automatic reloads allowed within `windowMs`. Default: 3. */
  readonly maxReloads?: number;
  /** Sliding time window in milliseconds. Default: 60_000 (60 seconds). */
  readonly windowMs?: number;
  /** Initial exponential-backoff delay in milliseconds. Default: 500. */
  readonly baseBackoffMs?: number;
  /** Maximum exponential-backoff delay in milliseconds. Default: 10_000. */
  readonly maxBackoffMs?: number;
  /** Injectable clock for deterministic testing. */
  readonly now?: () => number;
}

export interface RecoveryDecision {
  readonly action: "reload" | "exhausted";
  readonly attempt: number;
  readonly remainingInWindow: number;
  readonly backoffMs: number;
  readonly recoveryExhausted: boolean;
}

export const DEFAULT_MAX_RELOADS = 3;
export const DEFAULT_RECOVERY_WINDOW_MS = 60_000;
export const DEFAULT_BASE_BACKOFF_MS = 500;
export const DEFAULT_MAX_BACKOFF_MS = 10_000;

/**
 * Sliding-window circuit breaker with exponential backoff for Electron renderer
 * auto-recovery. Prevents infinite crash-reload storms while automatically
 * resetting once the renderer stays healthy past `windowMs`.
 */
export class RendererRecoveryCircuitBreaker {
  private readonly maxReloads: number;
  private readonly windowMs: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly now: () => number;
  private readonly crashTimestampsByKey = new Map<string, number[]>();

  constructor(options: CircuitBreakerOptions = {}) {
    this.maxReloads = Math.max(0, options.maxReloads ?? DEFAULT_MAX_RELOADS);
    this.windowMs = Math.max(1, options.windowMs ?? DEFAULT_RECOVERY_WINDOW_MS);
    this.baseBackoffMs = Math.max(0, options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS);
    this.maxBackoffMs = Math.max(
      this.baseBackoffMs,
      options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS,
    );
    this.now = options.now ?? (() => Date.now());
  }

  recordCrash(key = "default"): RecoveryDecision {
    const currentTime = this.now();
    const cutoff = currentTime - this.windowMs;
    const recent = (this.crashTimestampsByKey.get(key) ?? []).filter(
      (ts) => ts > cutoff,
    );

    if (recent.length >= this.maxReloads) {
      this.crashTimestampsByKey.set(key, recent);
      return {
        action: "exhausted",
        attempt: recent.length,
        remainingInWindow: 0,
        backoffMs: 0,
        recoveryExhausted: true,
      };
    }

    recent.push(currentTime);
    this.crashTimestampsByKey.set(key, recent);

    const attempt = recent.length;
    const backoffMs = Math.min(
      this.maxBackoffMs,
      this.baseBackoffMs * 2 ** (attempt - 1),
    );

    return {
      action: "reload",
      attempt,
      remainingInWindow: this.maxReloads - attempt,
      backoffMs,
      recoveryExhausted: false,
    };
  }

  clear(key: string): void {
    this.crashTimestampsByKey.delete(key);
  }
}

export interface RenderProcessGoneDetailsLike {
  readonly reason: string;
  readonly exitCode: number;
}

export interface CrashRecoverableWebContents {
  readonly id: number;
  isDestroyed?(): boolean;
  on(
    event: "render-process-gone",
    listener: (event: unknown, details: RenderProcessGoneDetailsLike) => void,
  ): unknown;
  off?(
    event: "render-process-gone",
    listener: (event: unknown, details: RenderProcessGoneDetailsLike) => void,
  ): unknown;
  reloadIgnoringCache(): void;
}

export interface CrashRecoverableWindow {
  readonly webContents: CrashRecoverableWebContents;
  isDestroyed(): boolean;
  on(event: "closed", listener: () => void): unknown;
  off?(event: "closed", listener: () => void): unknown;
}

export interface RendererRecoveryOptions {
  readonly crashLog: CrashLogStore;
  readonly circuitBreaker: RendererRecoveryCircuitBreaker;
  readonly scheduleTimeout?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  readonly cancelTimeout?: (timer: ReturnType<typeof setTimeout>) => void;
  readonly onRecoveryExhausted?: (
    webContentsId: number,
    details: RenderProcessGoneDetailsLike,
  ) => void;
}

/**
 * Wires `webContents.on("render-process-gone")` on a BrowserWindow with the
 * exponential-backoff circuit breaker and redacted crash logging.
 */
export function attachRendererCrashRecovery(
  win: CrashRecoverableWindow,
  options: RendererRecoveryOptions,
): InstalledCrashGuards {
  const { crashLog, circuitBreaker } = options;
  const scheduleTimeout = options.scheduleTimeout ?? ((fn, ms) => setTimeout(fn, ms));
  const cancelTimeout = options.cancelTimeout ?? ((timer) => clearTimeout(timer));
  const webContents = win.webContents;
  const webContentsId = webContents.id;
  const key = `wc:${webContentsId}`;

  let pendingReloadTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const clearPendingTimer = () => {
    if (pendingReloadTimer !== null) {
      cancelTimeout(pendingReloadTimer);
      pendingReloadTimer = null;
    }
  };

  const onRenderProcessGone = (
    _event: unknown,
    details: RenderProcessGoneDetailsLike,
  ) => {
    if (disposed || details.reason === "clean-exit") {
      return;
    }

    const decision = circuitBreaker.recordCrash(key);
    if (decision.action === "exhausted") {
      clearPendingTimer();
      crashLog.record({
        kind: "render-process-gone",
        message: `Renderer process exited (${details.reason}, code ${details.exitCode}); auto-recovery exhausted`,
        reason: details.reason,
        exitCode: details.exitCode,
        webContentsId,
        attempt: decision.attempt,
        backoffMs: 0,
        recoveryExhausted: true,
      });
      options.onRecoveryExhausted?.(webContentsId, details);
      return;
    }

    crashLog.record({
      kind: "render-process-gone",
      message: `Renderer process exited (${details.reason}, code ${details.exitCode}); scheduling auto-reload #${decision.attempt} in ${decision.backoffMs}ms`,
      reason: details.reason,
      exitCode: details.exitCode,
      webContentsId,
      attempt: decision.attempt,
      backoffMs: decision.backoffMs,
      recoveryExhausted: false,
    });

    clearPendingTimer();
    pendingReloadTimer = scheduleTimeout(() => {
      pendingReloadTimer = null;
      if (disposed || win.isDestroyed() || webContents.isDestroyed?.()) return;
      try {
        webContents.reloadIgnoringCache();
      } catch (err) {
        crashLog.recordError("uncaughtException", err);
      }
    }, decision.backoffMs);
  };

  const onClosed = () => {
    dispose();
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    clearPendingTimer();
    circuitBreaker.clear(key);
    try {
      if (!webContents.isDestroyed?.()) {
        webContents.off?.("render-process-gone", onRenderProcessGone);
      }
    } catch {
      // WebContents may already be destroyed when `closed` fires.
    }
    try {
      if (!win.isDestroyed()) {
        win.off?.("closed", onClosed);
      }
    } catch {
      // Window may already be destroyed when `closed` fires.
    }
  };

  webContents.on("render-process-gone", onRenderProcessGone);
  win.on("closed", onClosed);

  return { dispose };
}
