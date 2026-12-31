import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DesktopLocalBridgeServer } from "./localBridgeServer.ts";
import { makeRoutineRunnerScoped } from "./routineRunner.ts";
import { DesktopSecureStore, type SafeStorageCipher } from "./secureStore.ts";
import { makeDesktopSessionDbScoped } from "./sessionDb.ts";

class HeadlessBootError extends Data.TaggedError("HeadlessBootError")<{
  readonly cause: unknown;
}> {}

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-headless-boot-"));
  tempDirs.push(dir);
  return dir;
}

function makeStubHandlers() {
  return {
    getAgyStatus: async () => ({
      installed: false,
      binaryPath: null,
      version: null,
      defaultCwd: os.tmpdir(),
      defaultModel: "gemini-4-neon-medium",
      models: [],
    }),
    listAcpAgents: async () => [],
    startAgyTurn: async () => ({ ok: true }),
    cancelAgyTurn: () => false,
    inspectWorkspace: async (cwd: string) => ({
      cwd,
      isGitRepo: false,
      repoRoot: null,
      isWorktree: false,
      branch: null,
      branches: [],
      dirtyCount: 0,
      aheadCount: 0,
      behindCount: 0,
      worktreeCount: 0,
    }),
    switchGitBranch: async () => ({ ok: false, error: "not a git repo" }),
    createGitWorktree: async () => ({ ok: false, error: "not a git repo" }),
  };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Headless Desktop main-process boot & teardown smoke test", () => {
  it("opens WAL SQLite SessionDb, keeps DesktopSecureStore lazy on init, serves /health on ephemeral port 0, and tears down cleanly with zero leaked handles/timers", async () => {
    const tmpDir = makeTempDir();
    const legacyThreads = path.join(tmpDir, "agy-threads.v1.json");
    const legacyProjects = path.join(tmpDir, "agy-projects.v1.json");
    fs.writeFileSync(legacyThreads, JSON.stringify([{ id: "t-boot", title: "Boot thread" }]));
    fs.writeFileSync(legacyProjects, JSON.stringify([{ id: "p-boot", cwd: tmpDir }]));

    // 1. Lazy DesktopSecureStore: 0 eager safeStorage calls on init or missing-key reads.
    const safeStorageSpy: SafeStorageCipher = {
      isEncryptionAvailable: vi.fn(() => true),
      encryptString: vi.fn((plainText: string) => Buffer.from(`enc:${plainText}`, "utf8")),
      decryptString: vi.fn((buf: Buffer) => buf.toString("utf8").replace(/^enc:/, "")),
    };
    const secureStore = new DesktopSecureStore(
      path.join(tmpDir, "secure-store.v1.json"),
      safeStorageSpy,
    );
    expect(safeStorageSpy.isEncryptionAvailable).not.toHaveBeenCalled();
    expect(safeStorageSpy.encryptString).not.toHaveBeenCalled();
    expect(safeStorageSpy.decryptString).not.toHaveBeenCalled();
    expect(secureStore.get("nonexistent.key")).toBeUndefined();
    expect(safeStorageSpy.isEncryptionAvailable).not.toHaveBeenCalled();

    // 2. Snapshot active resources before boot so we can verify leak-free teardown.
    const resourcesBefore = process.getActiveResourcesInfo().filter((r) => r === "TCPSERVERWRAP" || r === "Timeout");

    // 3. Boot WAL SQLite SessionDb + RoutineRunner + LocalBridgeServer inside a single Effect Scope.
    const scope = Effect.runSync(Scope.make());
    let boundPort = 0;
    let bridgeRef: DesktopLocalBridgeServer | null = null;

    try {
      const booted = await Effect.runPromise(
        Effect.gen(function* () {
          const db = yield* makeDesktopSessionDbScoped(
            path.join(tmpDir, "openagents-desktop.sqlite"),
            {
              threadsJsonPath: legacyThreads,
              projectsJsonPath: legacyProjects,
            },
          );

          const runner = yield* makeRoutineRunnerScoped({
            db,
            tickIntervalMs: 30_000,
            executeRoutine: async () => ({ status: "succeeded", summary: "smoke ok" }),
          });

          const bridge = yield* Effect.acquireRelease(
            Effect.tryPromise({
              try: async () => {
                const srv = new DesktopLocalBridgeServer({
                  bindHost: "127.0.0.1",
                  preferredPort: 0,
                  identityFilePath: path.join(tmpDir, "bridge-identity.v1.json"),
                  pairedDevicesFilePath: path.join(tmpDir, "paired-devices.v1.json"),
                  sessionDb: db,
                  handlers: makeStubHandlers(),
                });
                const info = await srv.start();
                return { srv, info };
              },
              catch: (cause) => new HeadlessBootError({ cause }),
            }),
            ({ srv }) => Effect.promise(() => srv.stop().catch(() => undefined)),
          );

          return { db, runner, bridge: bridge.srv, info: bridge.info };
        }).pipe(Scope.provide(scope)),
      );

      bridgeRef = booted.bridge;
      boundPort = booted.info.port;

      // Verify WAL SQLite migration & Schema-decoded persistence.
      expect(booted.db.getRecoveryInfo()).toBeNull();
      expect(booted.db.loadWorkspaceState().threadsJson).toContain("Boot thread");
      expect(booted.db.loadWorkspaceState().projectsJson).toContain(tmpDir);

      // Verify ephemeral port 0 bound and both /health and /api/health respond 200 with Ed25519 host proof.
      expect(booted.info.running).toBe(true);
      expect(boundPort).toBeGreaterThan(0);

      for (const healthPath of ["/health", "/api/health"]) {
        const res = await fetch(`http://127.0.0.1:${boundPort}${healthPath}`, {
          headers: { "X-Psionic-Challenge": "boot-smoke-nonce" },
        });
        expect(res.status).toBe(200);
        expect(res.headers.get("x-psionic-server-id")).toBe(booted.info.serverId);
        expect(res.headers.get("x-psionic-host-key")).toBe(booted.info.hostPublicKey);
        expect(res.headers.get("x-psionic-host-proof")).toContain("boot-smoke-nonce");
        const body = (await res.json()) as { id?: string; capabilities?: string[] };
        expect(body.id).toBe(booted.info.serverId);
        expect(body.capabilities).toContain("acp");
      }

      // RoutineRunner tick runs cleanly with zero routines due.
      const runs = await booted.runner.tick();
      expect(runs).toEqual([]);
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void));
    }

    // 4. Verify clean teardown: bridge stopped, port closed, and zero leaked TCP servers or timers.
    expect(bridgeRef?.getInfo().running).toBe(false);
    await expect(fetch(`http://127.0.0.1:${boundPort}/health`)).rejects.toThrow();

    // Allow closed sockets a tick to release handles.
    await new Promise((resolve) => setTimeout(resolve, 25));
    const resourcesAfter = process
      .getActiveResourcesInfo()
      .filter((r) => r === "TCPSERVERWRAP" || r === "Timeout");
    expect(resourcesAfter.length).toBeLessThanOrEqual(resourcesBefore.length);
  });
});
