import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  attachChildProcessCrashGuard,
  attachRendererCrashRecovery,
  CrashLogStore,
  installProcessCrashGuards,
  RendererRecoveryCircuitBreaker,
  type ChildProcessCrashApp,
  type CrashRecoverableWebContents,
  type CrashRecoverableWindow,
  type ProcessCrashTarget,
} from "./crashRecovery.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-crash-recovery-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("CrashLogStore — secret redaction & sanitization", () => {
  it("redacts secrets and sensitive URL parameters from error messages, stacks, and console output", () => {
    const dir = makeTempDir();
    const logPath = path.join(dir, "logs", "crash-recovery.jsonl");
    const consoleLines: string[] = [];
    const store = new CrashLogStore({
      logFilePath: logPath,
      now: () => Date.UTC(2026, 11, 31, 8, 0, 0),
      onConsoleError: (line) => consoleLines.push(line),
    });

    const anthropicKey = ["sk-ant-", "api03-", "ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890"].join("");
    const githubToken = ["ghp_", "1234567890abcdefghijklmnopqrstuvwxyz1234"].join("");
    const awsKey = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
    const stripeKey = ["sk_", "live_", "51AbCdEfGhIjKlMnOpQrStUv"].join("");
    const oauthCode = "super_secret_oauth_code_999";

    const err = new Error(
      `Upstream failed with ${anthropicKey} and ${awsKey} at https://app.openagents.com/oauth/callback?code=${oauthCode}&access_token=tok_secret_xyz`,
    );
    err.stack = `Error: boom ${githubToken}\n    at fetchWithKey (${stripeKey}:12:3)`;

    const entry = store.recordError("uncaughtException", err);

    expect(entry.kind).toBe("uncaughtException");
    expect(entry.timestamp).toBe("2026-12-31T08:00:00.000Z");
    expect(entry.message).toContain("[Redacted Anthropic key]");
    expect(entry.message).toContain("[Redacted AWS key]");
    expect(entry.message).not.toContain(anthropicKey);
    expect(entry.message).not.toContain(awsKey);
    expect(entry.message).not.toContain(oauthCode);
    expect(entry.message).not.toContain("tok_secret_xyz");
    expect(entry.stack).toContain("[Redacted GitHub token]");
    expect(entry.stack).toContain("[Redacted Stripe key]");
    expect(entry.stack).not.toContain(githubToken);
    expect(entry.stack).not.toContain(stripeKey);

    const diskRaw = fs.readFileSync(logPath, "utf8");
    for (const secret of [anthropicKey, githubToken, awsKey, stripeKey, oauthCode, "tok_secret_xyz"]) {
      expect(diskRaw).not.toContain(secret);
    }

    expect(consoleLines).toHaveLength(1);
    expect(consoleLines[0]).not.toContain(anthropicKey);
    expect(consoleLines[0]).toContain("[Redacted Anthropic key]");
  });

  it("handles non-Error rejection reasons (strings, objects, circular refs) and truncates huge payloads", () => {
    const dir = makeTempDir();
    const logPath = path.join(dir, "crash-recovery.jsonl");
    const store = new CrashLogStore({
      logFilePath: logPath,
      maxMessageChars: 120,
    });

    const openaiKey = "sk-proj-abcdefghijklmnopqrstuvwxyz1234567890";
    store.recordError("unhandledRejection", `Bearer ${openaiKey}`);

    const circular: Record<string, unknown> = { detail: "circular-boom" };
    circular.self = circular;
    store.recordError("unhandledRejection", circular);

    store.recordError("unhandledRejection", "A".repeat(500));

    const entries = store.readEntries();
    expect(entries).toHaveLength(3);
    expect(entries[0]?.message).toContain("[Redacted OpenAI key]");
    expect(entries[0]?.message).not.toContain(openaiKey);
    expect(entries[1]?.message).toBe("[object Object]");
    expect(entries[2]?.message.endsWith("...[truncated]")).toBe(true);
    expect(entries[2]?.message.length).toBeLessThanOrEqual(120);
  });
});

describe("CrashLogStore — bounded size & rotation", () => {
  it("rotates active log file when maxBytes is exceeded and caps archived files at maxRotatedFiles", () => {
    const dir = makeTempDir();
    const logPath = path.join(dir, "crash-recovery.jsonl");
    const store = new CrashLogStore({
      logFilePath: logPath,
      maxBytes: 400,
      maxRotatedFiles: 2,
    });

    for (let i = 0; i < 30; i += 1) {
      store.record({
        kind: "uncaughtException",
        message: `crash-event-${i}-${"x".repeat(80)}`,
      });
    }

    expect(fs.existsSync(logPath)).toBe(true);
    expect(fs.existsSync(`${logPath}.1`)).toBe(true);
    expect(fs.existsSync(`${logPath}.2`)).toBe(true);
    expect(fs.existsSync(`${logPath}.3`)).toBe(false);

    // Every individual file remains bounded near maxBytes.
    for (const file of [logPath, `${logPath}.1`, `${logPath}.2`]) {
      expect(fs.statSync(file).size).toBeLessThanOrEqual(400);
    }

    // Active file contains the most recent crash event.
    const activeEntries = store.readEntries();
    expect(activeEntries.some((e) => e.message.startsWith("crash-event-29-"))).toBe(true);
  });

  it("supports maxRotatedFiles = 0 without creating archive files and never throws on unwritable paths", () => {
    const dir = makeTempDir();
    const logPath = path.join(dir, "crash-recovery.jsonl");
    const store = new CrashLogStore({
      logFilePath: logPath,
      maxBytes: 300,
      maxRotatedFiles: 0,
    });

    for (let i = 0; i < 10; i += 1) {
      store.record({
        kind: "unhandledRejection",
        message: `entry-${i}-${"y".repeat(60)}`,
      });
    }

    expect(fs.existsSync(logPath)).toBe(true);
    expect(fs.existsSync(`${logPath}.1`)).toBe(false);

    // Passing a file path whose parent is an existing regular file must not throw.
    const blockerFile = path.join(dir, "not-a-directory");
    fs.writeFileSync(blockerFile, "file");
    const failingStore = new CrashLogStore({
      logFilePath: path.join(blockerFile, "crash.jsonl"),
    });
    expect(() =>
      failingStore.record({ kind: "uncaughtException", message: "safe-failure" }),
    ).not.toThrow();
  });
});

describe("installProcessCrashGuards & attachChildProcessCrashGuard", () => {
  it("captures uncaughtException and unhandledRejection and cleans up on dispose", () => {
    const dir = makeTempDir();
    const store = new CrashLogStore({
      logFilePath: path.join(dir, "crash.jsonl"),
    });
    const fakeProcess = new EventEmitter() as unknown as ProcessCrashTarget & EventEmitter;

    const guards = installProcessCrashGuards(store, fakeProcess);
    fakeProcess.emit("uncaughtException", new Error("fatal-sync-error"));
    fakeProcess.emit("unhandledRejection", new Error("async-rejection"), Promise.resolve());

    expect(store.readEntries().map((e) => e.kind)).toEqual([
      "uncaughtException",
      "unhandledRejection",
    ]);

    guards.dispose();
    // Listener counts drop to zero; further events are not captured by this guard.
    expect(fakeProcess.listenerCount("uncaughtException")).toBe(0);
    expect(fakeProcess.listenerCount("unhandledRejection")).toBe(0);
  });

  it("logs abnormal child-process-gone events and ignores clean-exit", () => {
    const dir = makeTempDir();
    const store = new CrashLogStore({
      logFilePath: path.join(dir, "crash.jsonl"),
    });
    const fakeApp = new EventEmitter() as unknown as ChildProcessCrashApp & EventEmitter;

    const guard = attachChildProcessCrashGuard(fakeApp, store);
    fakeApp.emit("child-process-gone", {}, { type: "Utility", reason: "clean-exit", exitCode: 0 });
    fakeApp.emit(
      "child-process-gone",
      {},
      { type: "GPU", reason: "crashed", exitCode: 139, serviceName: "gpu-service" },
    );

    const entries = store.readEntries();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      kind: "child-process-gone",
      processType: "GPU",
      processName: "gpu-service",
      reason: "crashed",
      exitCode: 139,
    });

    guard.dispose();
    expect(fakeApp.listenerCount("child-process-gone")).toBe(0);
  });
});

describe("RendererRecoveryCircuitBreaker", () => {
  it("allows up to maxReloads with exponential backoff and exhausts on the next crash within windowMs", () => {
    let now = 1_000_000;
    const breaker = new RendererRecoveryCircuitBreaker({
      maxReloads: 3,
      windowMs: 60_000,
      baseBackoffMs: 500,
      maxBackoffMs: 5_000,
      now: () => now,
    });

    const d1 = breaker.recordCrash("wc:1");
    expect(d1).toEqual({
      action: "reload",
      attempt: 1,
      remainingInWindow: 2,
      backoffMs: 500,
      recoveryExhausted: false,
    });

    now += 5_000;
    const d2 = breaker.recordCrash("wc:1");
    expect(d2).toEqual({
      action: "reload",
      attempt: 2,
      remainingInWindow: 1,
      backoffMs: 1_000,
      recoveryExhausted: false,
    });

    now += 5_000;
    const d3 = breaker.recordCrash("wc:1");
    expect(d3).toEqual({
      action: "reload",
      attempt: 3,
      remainingInWindow: 0,
      backoffMs: 2_000,
      recoveryExhausted: false,
    });

    now += 5_000;
    const d4 = breaker.recordCrash("wc:1");
    expect(d4).toEqual({
      action: "exhausted",
      attempt: 3,
      remainingInWindow: 0,
      backoffMs: 0,
      recoveryExhausted: true,
    });

    // Different window key remains unaffected.
    const other = breaker.recordCrash("wc:2");
    expect(other.action).toBe("reload");
    expect(other.attempt).toBe(1);
  });

  it("resets the recovery window after a quiet period exceeding windowMs", () => {
    let now = 10_000;
    const breaker = new RendererRecoveryCircuitBreaker({
      maxReloads: 3,
      windowMs: 60_000,
      baseBackoffMs: 500,
      now: () => now,
    });

    expect(breaker.recordCrash("wc:1").action).toBe("reload");
    now += 1_000;
    expect(breaker.recordCrash("wc:1").action).toBe("reload");
    now += 1_000;
    expect(breaker.recordCrash("wc:1").action).toBe("reload");
    now += 1_000;
    expect(breaker.recordCrash("wc:1").action).toBe("exhausted");

    // Advance past the 60s sliding window from the last allowed reload (at 12_000).
    now = 12_000 + 60_000;
    const afterQuiet = breaker.recordCrash("wc:1");
    expect(afterQuiet).toEqual({
      action: "reload",
      attempt: 1,
      remainingInWindow: 2,
      backoffMs: 500,
      recoveryExhausted: false,
    });
  });
});

describe("attachRendererCrashRecovery — BrowserWindow integration", () => {
  function createMockWindow(id = 42) {
    const webContentsEmitter = new EventEmitter();
    const winEmitter = new EventEmitter();
    let destroyed = false;
    const reloadIgnoringCache = vi.fn();

    const webContents: CrashRecoverableWebContents = {
      id,
      on: (event, listener) => webContentsEmitter.on(event, listener),
      off: (event, listener) => webContentsEmitter.off(event, listener),
      reloadIgnoringCache,
    };

    const win: CrashRecoverableWindow = {
      webContents,
      isDestroyed: () => destroyed,
      on: (event, listener) => winEmitter.on(event, listener),
      off: (event, listener) => winEmitter.off(event, listener),
    };

    return {
      win,
      reloadIgnoringCache,
      emitGone: (reason: string, exitCode: number) =>
        webContentsEmitter.emit("render-process-gone", {}, { reason, exitCode }),
      emitClosed: () => {
        destroyed = true;
        winEmitter.emit("closed");
      },
      setDestroyed: (value: boolean) => {
        destroyed = value;
      },
      webContentsEmitter,
      winEmitter,
    };
  }

  it("reloads with exponential backoff up to 3 times, then stops and records recoveryExhausted", () => {
    const dir = makeTempDir();
    let now = 50_000;
    const crashLog = new CrashLogStore({
      logFilePath: path.join(dir, "crash.jsonl"),
      now: () => now,
    });
    const circuitBreaker = new RendererRecoveryCircuitBreaker({
      maxReloads: 3,
      windowMs: 60_000,
      baseBackoffMs: 500,
      now: () => now,
    });

    const scheduled: Array<{ fn: () => void; ms: number; cancelled: boolean }> = [];
    const onRecoveryExhausted = vi.fn();
    const mock = createMockWindow(7);

    attachRendererCrashRecovery(mock.win, {
      crashLog,
      circuitBreaker,
      scheduleTimeout: (fn, ms) => {
        const handle = { fn, ms, cancelled: false };
        scheduled.push(handle);
        return handle as unknown as ReturnType<typeof setTimeout>;
      },
      cancelTimeout: (timer) => {
        (timer as unknown as { cancelled: boolean }).cancelled = true;
      },
      onRecoveryExhausted,
    });

    // Clean exit is ignored completely.
    mock.emitGone("clean-exit", 0);
    expect(scheduled).toHaveLength(0);
    expect(crashLog.readEntries()).toHaveLength(0);

    // 3 abnormal exits -> 3 scheduled reloads with 500ms, 1000ms, 2000ms backoff.
    mock.emitGone("crashed", 11);
    expect(scheduled[0]?.ms).toBe(500);
    scheduled[0]!.fn();
    expect(mock.reloadIgnoringCache).toHaveBeenCalledTimes(1);

    now += 2_000;
    mock.emitGone("oom", 137);
    expect(scheduled[1]?.ms).toBe(1_000);
    scheduled[1]!.fn();
    expect(mock.reloadIgnoringCache).toHaveBeenCalledTimes(2);

    now += 2_000;
    mock.emitGone("crashed", 11);
    expect(scheduled[2]?.ms).toBe(2_000);
    scheduled[2]!.fn();
    expect(mock.reloadIgnoringCache).toHaveBeenCalledTimes(3);

    // 4th crash within 60s -> exhausted, no reload scheduled, recoveryExhausted logged.
    now += 2_000;
    mock.emitGone("crashed", 11);
    expect(scheduled).toHaveLength(3);
    expect(mock.reloadIgnoringCache).toHaveBeenCalledTimes(3);
    expect(onRecoveryExhausted).toHaveBeenCalledWith(7, { reason: "crashed", exitCode: 11 });

    const entries = crashLog.readEntries();
    expect(entries).toHaveLength(4);
    expect(entries[0]?.recoveryExhausted).toBe(false);
    expect(entries[2]?.recoveryExhausted).toBe(false);
    expect(entries[3]).toMatchObject({
      kind: "render-process-gone",
      webContentsId: 7,
      reason: "crashed",
      exitCode: 11,
      recoveryExhausted: true,
    });

    // After quiet period > 60s, recovery resumes cleanly.
    now += 61_000;
    mock.emitGone("crashed", 11);
    expect(scheduled).toHaveLength(4);
    expect(scheduled[3]?.ms).toBe(500);
  });

  it("cancels pending reload timers and detaches listeners when the window closes", () => {
    const dir = makeTempDir();
    const crashLog = new CrashLogStore({
      logFilePath: path.join(dir, "crash.jsonl"),
    });
    const circuitBreaker = new RendererRecoveryCircuitBreaker();
    const scheduled: Array<{ fn: () => void; cancelled: boolean }> = [];
    const mock = createMockWindow(99);

    attachRendererCrashRecovery(mock.win, {
      crashLog,
      circuitBreaker,
      scheduleTimeout: (fn) => {
        const handle = { fn, cancelled: false };
        scheduled.push(handle);
        return handle as unknown as ReturnType<typeof setTimeout>;
      },
      cancelTimeout: (timer) => {
        (timer as unknown as { cancelled: boolean }).cancelled = true;
      },
    });

    mock.emitGone("crashed", 11);
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]?.cancelled).toBe(false);

    mock.emitClosed();
    expect(scheduled[0]?.cancelled).toBe(true);
    expect(mock.webContentsEmitter.listenerCount("render-process-gone")).toBe(0);

    // Even if a stale callback fires, destroyed window must not reload.
    scheduled[0]!.fn();
    expect(mock.reloadIgnoringCache).not.toHaveBeenCalled();
  });

  it("does not throw TypeError: Object has been destroyed when closed fires on an already-destroyed Electron window", () => {
    const dir = makeTempDir();
    const crashLog = new CrashLogStore({
      logFilePath: path.join(dir, "crash.jsonl"),
    });
    const circuitBreaker = new RendererRecoveryCircuitBreaker();
    const webContentsEmitter = new EventEmitter();
    const winEmitter = new EventEmitter();
    let destroyed = false;
    const scheduled: Array<{ fn: () => void; cancelled: boolean }> = [];

    const webContents: CrashRecoverableWebContents = {
      id: 123,
      isDestroyed: () => destroyed,
      on: (event, listener) => webContentsEmitter.on(event, listener),
      off: () => {
        if (destroyed) {
          throw new TypeError("Object has been destroyed");
        }
      },
      reloadIgnoringCache: vi.fn(),
    };

    const win: CrashRecoverableWindow = {
      get webContents(): CrashRecoverableWebContents {
        if (destroyed) {
          throw new TypeError("Object has been destroyed");
        }
        return webContents;
      },
      isDestroyed: () => destroyed,
      on: (event, listener) => winEmitter.on(event, listener),
      off: () => {
        if (destroyed) {
          throw new TypeError("Object has been destroyed");
        }
      },
    };

    attachRendererCrashRecovery(win, {
      crashLog,
      circuitBreaker,
      scheduleTimeout: (fn) => {
        const handle = { fn, cancelled: false };
        scheduled.push(handle);
        return handle as unknown as ReturnType<typeof setTimeout>;
      },
      cancelTimeout: (timer) => {
        (timer as unknown as { cancelled: boolean }).cancelled = true;
      },
    });

    webContentsEmitter.emit("render-process-gone", {}, { reason: "crashed", exitCode: 11 });
    expect(scheduled).toHaveLength(1);

    // Simulate Electron `Cmd+W`: window & webContents are already destroyed when `closed` fires.
    destroyed = true;
    expect(() => winEmitter.emit("closed")).not.toThrow();
    expect(scheduled[0]?.cancelled).toBe(true);
    expect(() => scheduled[0]!.fn()).not.toThrow();
  });
});
