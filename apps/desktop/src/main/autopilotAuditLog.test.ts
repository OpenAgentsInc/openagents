import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AutopilotAuditLogStore,
  recordStartupRecoveryTelemetry,
  sanitizeAuditText,
} from "./autopilotAuditLog.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-autopilot-audit-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("AutopilotAuditLogStore — secret redaction, OAuth URL scrubbing & single-line truncation", () => {
  it("redacts secrets and OAuth URL parameters from summaries and disk JSONL", () => {
    const dir = makeTempDir();
    const logPath = path.join(dir, "logs", "autopilot-audit.jsonl");
    const store = new AutopilotAuditLogStore({
      logFilePath: logPath,
      now: () => Date.UTC(2026, 11, 31, 10, 30, 0),
      idGenerator: () => "audit-1",
    });

    const anthropicKey = "sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890";
    const githubToken = "ghp_1234567890abcdefghijklmnopqrstuvwxyz1234";
    const oauthCode = "super_secret_oauth_code_999";

    const entry = store.record({
      action: "routine.failed",
      targetId: "routine-oauth-check",
      status: "error",
      summary: `Failed with ${anthropicKey} and ${githubToken}\nRedirect: https://app.openagents.com/oauth/callback?code=${oauthCode}&access_token=tok_secret_xyz`,
    });

    expect(entry.id).toBe("audit-1");
    expect(entry.timestamp).toBe("2026-12-31T10:30:00.000Z");
    expect(entry.action).toBe("routine.failed");
    expect(entry.status).toBe("error");
    expect(entry.summary).not.toContain("\n");
    expect(entry.summary).toContain("[Redacted Anthropic key]");
    expect(entry.summary).toContain("[Redacted GitHub token]");
    expect(entry.summary).not.toContain(anthropicKey);
    expect(entry.summary).not.toContain(githubToken);
    expect(entry.summary).not.toContain(oauthCode);
    expect(entry.summary).not.toContain("tok_secret_xyz");

    const diskRaw = fs.readFileSync(logPath, "utf8");
    for (const secret of [anthropicKey, githubToken, oauthCode, "tok_secret_xyz"]) {
      expect(diskRaw).not.toContain(secret);
    }

    if (process.platform !== "win32") {
      const mode = fs.statSync(logPath).mode & 0o777;
      expect(mode).toBe(0o600);
    }
  });

  it("normalizes multiline summaries to a single line and truncates long text", () => {
    const cleaned = sanitizeAuditText("line one\n\tline two\r\nline three", 80);
    expect(cleaned).toBe("line one line two line three");

    const truncated = sanitizeAuditText("A".repeat(200), 64);
    expect(truncated.endsWith("...[truncated]")).toBe(true);
    expect(truncated.length).toBeLessThanOrEqual(64);
  });
});

describe("AutopilotAuditLogStore — bounded rotation & reverse-chronological readRecent", () => {
  it("rotates active log file when maxBytes is exceeded, caps archives at maxRotatedFiles, and reads newest first", () => {
    const dir = makeTempDir();
    const logPath = path.join(dir, "autopilot-audit.jsonl");
    let seq = 0;
    let tick = Date.UTC(2026, 11, 31, 9, 0, 0);
    const store = new AutopilotAuditLogStore({
      logFilePath: logPath,
      maxBytes: 420,
      maxRotatedFiles: 2,
      now: () => {
        tick += 1000;
        return tick;
      },
      idGenerator: () => `evt-${++seq}`,
    });

    for (let i = 1; i <= 25; i += 1) {
      store.record({
        action: "routine.run",
        targetId: `routine-${i}`,
        summary: `Executed routine #${i} ${"x".repeat(60)}`,
        status: "ok",
      });
    }

    expect(fs.existsSync(logPath)).toBe(true);
    expect(fs.existsSync(`${logPath}.1`)).toBe(true);
    expect(fs.existsSync(`${logPath}.2`)).toBe(true);
    expect(fs.existsSync(`${logPath}.3`)).toBe(false);

    for (const file of [logPath, `${logPath}.1`, `${logPath}.2`]) {
      expect(fs.statSync(file).size).toBeLessThanOrEqual(420);
    }

    // Reverse-chronological ordering across active file and rotated archives.
    const recent = store.readRecent(5);
    expect(recent).toHaveLength(5);
    expect(recent.map((e) => e.id)).toEqual([
      "evt-25",
      "evt-24",
      "evt-23",
      "evt-22",
      "evt-21",
    ]);
  });

  it("returns reverse-chronological entries respecting limit and handles zero/negative limits", () => {
    const dir = makeTempDir();
    const logPath = path.join(dir, "autopilot-audit.jsonl");
    let seq = 0;
    const store = new AutopilotAuditLogStore({
      logFilePath: logPath,
      idGenerator: () => `id-${++seq}`,
    });

    store.record({ action: "memory.upsert", targetId: "m1", summary: "first", status: "ok" });
    store.record({ action: "persona.upsert", targetId: "p1", summary: "second", status: "ok" });
    store.record({ action: "config.updated", summary: "third", status: "ok" });
    store.record({ action: "secret.saved", targetId: "OPENAI_API_KEY", summary: "fourth", status: "ok" });

    expect(store.readRecent(2).map((e) => e.summary)).toEqual(["fourth", "third"]);
    expect(store.readRecent(50).map((e) => e.id)).toEqual(["id-4", "id-3", "id-2", "id-1"]);
    expect(store.readRecent(0)).toEqual([]);
    expect(store.readRecent(-5)).toEqual([]);
  });
});

describe("AutopilotAuditLogStore — corrupt JSONL resilience & non-throwing disk errors", () => {
  it("gracefully skips corrupt, partial, or schema-invalid JSONL lines", () => {
    const dir = makeTempDir();
    const logPath = path.join(dir, "autopilot-audit.jsonl");
    const valid1 = JSON.stringify({
      id: "ok-1",
      timestamp: "2026-12-31T08:00:00.000Z",
      action: "morning_brief.dispatched",
      summary: "Morning Brief dispatched",
      status: "ok",
    });
    const valid2 = JSON.stringify({
      id: "ok-2",
      timestamp: "2026-12-31T08:05:00.000Z",
      action: "routine.skipped_gate",
      targetId: "r-1",
      summary: "Skipped by gate",
      status: "skipped",
    });
    const invalidSchema = JSON.stringify({ foo: "bar" });
    const truncatedJson = "{\"id\":\"partial\",\"timestamp\":\"2026-12-31";

    fs.writeFileSync(
      logPath,
      `${valid1}\nnot-json-at-all\n${invalidSchema}\n${truncatedJson}\n\n${valid2}\n`,
      "utf8",
    );

    const store = new AutopilotAuditLogStore({ logFilePath: logPath });
    const entries = store.readRecent(10);
    expect(entries.map((e) => e.id)).toEqual(["ok-2", "ok-1"]);
  });

  it("never throws when recording to or reading from an invalid/unwritable path", () => {
    const dir = makeTempDir();
    const blockerFile = path.join(dir, "not-a-directory");
    fs.writeFileSync(blockerFile, "file", "utf8");

    const failingStore = new AutopilotAuditLogStore({
      logFilePath: path.join(blockerFile, "autopilot-audit.jsonl"),
    });

    expect(() =>
      failingStore.record({
        action: "secret.saved",
        targetId: "MY_KEY",
        summary: 'Saved secure item "MY_KEY"',
        status: "ok",
      }),
    ).not.toThrow();

    expect(() => failingStore.readRecent(20)).not.toThrow();
    expect(failingStore.readRecent(20)).toEqual([]);
  });
});

describe("recordStartupRecoveryTelemetry", () => {
  it("records nothing when neither secureStore nor sessionDb recovered", () => {
    const dir = makeTempDir();
    const store = new AutopilotAuditLogStore({
      logFilePath: path.join(dir, "logs", "autopilot-audit.jsonl"),
    });

    const count = recordStartupRecoveryTelemetry(store, {
      secureStoreRecovery: {
        recoveredFromCorruption: false,
        quarantinedPath: null,
        droppedMalformedEntries: 0,
      },
      sessionDbRecovery: null,
    });

    expect(count).toBe(0);
    expect(store.readRecent(10)).toEqual([]);
  });

  it("records structured storage.recovered entries when secureStore and sessionDb recover on startup", () => {
    const dir = makeTempDir();
    const store = new AutopilotAuditLogStore({
      logFilePath: path.join(dir, "logs", "autopilot-audit.jsonl"),
    });

    const count = recordStartupRecoveryTelemetry(store, {
      secureStoreRecovery: {
        recoveredFromCorruption: true,
        quarantinedPath: "/Users/example/Library/Application Support/OpenAgents/secure-store.v1.json.corrupt-1234",
        droppedMalformedEntries: 2,
      },
      sessionDbRecovery: {
        recoveredFromCorruptDb: true,
        quarantinedPath: "/Users/example/Library/Application Support/OpenAgents/openagents-desktop.sqlite.corrupt-5678",
        reason: "SQLITE_NOTADB: file is not a database",
        recoveredAt: Date.now(),
      },
    });

    expect(count).toBe(2);
    const entries = store.readRecent(10);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      action: "storage.recovered",
      targetId: "session-db",
      status: "ok",
    });
    expect(entries[0]!.summary).toContain("openagents-desktop.sqlite.corrupt-5678");
    expect(entries[0]!.summary).toContain("SQLITE_NOTADB");
    expect(entries[0]!.summary).not.toContain("/Users/example/");

    expect(entries[1]).toMatchObject({
      action: "storage.recovered",
      targetId: "secure-store",
      status: "ok",
    });
    expect(entries[1]!.summary).toContain("secure-store.v1.json.corrupt-1234");
    expect(entries[1]!.summary).toContain("dropped 2 malformed entries");
    expect(entries[1]!.summary).not.toContain("/Users/example/");
  });
});
