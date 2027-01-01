import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { makeAcpRpcConnection } from "@openagentsinc/effect-acp";
import * as Effect from "effect/Effect";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  makeUtilityProcessServerAcpTransport,
  type UtilityProcessMessageEvent,
  type UtilityProcessParentPort,
} from "../psionic-worker/index.ts";
import {
  AcpStdioConnection,
  DesktopAcpManager,
  getAcpAgentSpecs,
  makeAcpUtilityProcessTransport,
  resolveAcpLaunchTarget,
  resolveBundledPsionicAcpWorkerPath,
  resolveBundledPsionicBinDir,
  resolveExecutable,
  type UtilityProcessLike,
} from "./acpBridge.ts";

/**
 * In-process bidirectional mock connecting Electron's main-side `UtilityProcess`
 * (`child.postMessage` / `child.on("message")`) with worker-side `process.parentPort`
 * (`parentPort.postMessage` / `parentPort.on("message", { data })`).
 */
function createMockUtilityProcessPair() {
  const childEmitter = new EventEmitter();
  const parentPortEmitter = new EventEmitter();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let killed = false;

  const child: UtilityProcessLike = {
    pid: 424242,
    stdout,
    stderr,
    postMessage(message: unknown): void {
      queueMicrotask(() => {
        if (!killed) {
          parentPortEmitter.emit("message", { data: message } satisfies UtilityProcessMessageEvent);
        }
      });
    },
    kill(): boolean {
      if (killed) return false;
      killed = true;
      queueMicrotask(() => {
        parentPortEmitter.emit("close");
        stdout.end();
        stderr.end();
        childEmitter.emit("exit", 0);
      });
      return true;
    },
    on(event: string, listener: (...args: any[]) => void) {
      childEmitter.on(event, listener);
      return child;
    },
    once(event: string, listener: (...args: any[]) => void) {
      childEmitter.once(event, listener);
      return child;
    },
    removeListener(event: string, listener: (...args: any[]) => void) {
      childEmitter.removeListener(event, listener);
      return child;
    },
  };

  const parentPort: UtilityProcessParentPort = {
    on(event: "message", listener: (event: UtilityProcessMessageEvent) => void) {
      parentPortEmitter.on(event, listener);
      return parentPort;
    },
    once(event: "close", listener: () => void) {
      parentPortEmitter.once(event, listener);
      return parentPort;
    },
    removeListener(event: "message" | "close", listener: (...args: any[]) => void) {
      parentPortEmitter.removeListener(event, listener);
      return parentPort;
    },
    postMessage(message: unknown): void {
      queueMicrotask(() => {
        if (!killed) {
          childEmitter.emit("message", message);
        }
      });
    },
    start() {
      // No-op in mock.
    },
  };

  return {
    child,
    parentPort,
    stdout,
    stderr,
    isKilled: () => killed,
  };
}

describe("Bundled Psionic Code ACP worker & Electron utilityProcess transport", () => {
  let tmpDir = "";
  const origEnv: Record<string, string | undefined> = {};
  const activeConnections: AcpStdioConnection[] = [];
  const activeManagers: DesktopAcpManager[] = [];

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-bundled-psionic-test-"));
    for (const key of [
      "PATH",
      "HOME",
      "PSIONIC_CODE_BIN",
      "PSI_BIN",
      "OA_PSIONIC_BUNDLED_BIN_DIR",
      "OA_PSIONIC_BUNDLED_ACP_WORKER",
    ]) {
      origEnv[key] = process.env[key];
    }
  });

  afterEach(() => {
    while (activeConnections.length > 0) {
      activeConnections.pop()?.dispose();
    }
    while (activeManagers.length > 0) {
      activeManagers.pop()?.disposeAll();
    }
    for (const [key, val] of Object.entries(origEnv)) {
      if (val === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = val;
      }
    }
  });

  afterAll(() => {
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("resolves dist/psionic-acp/index.mjs and marks Psionic Code available even with empty PATH and empty HOME", () => {
    const emptyHome = path.join(tmpDir, "empty-home");
    fs.mkdirSync(emptyHome, { recursive: true });

    delete process.env.PSIONIC_CODE_BIN;
    delete process.env.PSI_BIN;
    process.env.PATH = "";
    process.env.HOME = emptyHome;

    const workerPath = resolveBundledPsionicAcpWorkerPath();
    expect(workerPath).not.toBeNull();
    expect(workerPath?.endsWith(path.join("dist", "psionic-acp", "index.mjs"))).toBe(true);
    expect(fs.existsSync(workerPath!)).toBe(true);

    const psionicSpec = getAcpAgentSpecs().find((s) => s.id === "psionic");
    expect(psionicSpec).toBeDefined();

    const resolved = resolveExecutable(psionicSpec!);
    expect(resolved).toBe(workerPath);

    const target = resolveAcpLaunchTarget(psionicSpec!, { binaryPath: resolved });
    expect(target).not.toBeNull();
    expect(target?.binaryPath).toBe(workerPath);
    expect(target?.args).toEqual([]);
    expect(target?.transportKind).toBe("utility-process");
  });

  it("prioritizes explicit PSIONIC_CODE_BIN override over the bundled worker", () => {
    const customBin = path.join(tmpDir, "custom-psionic-code");
    fs.writeFileSync(customBin, "#!/bin/sh\necho ok\n", { mode: 0o755 });
    process.env.PSIONIC_CODE_BIN = customBin;
    delete process.env.PSI_BIN;

    const psionicSpec = getAcpAgentSpecs().find((s) => s.id === "psionic")!;
    expect(resolveExecutable(psionicSpec)).toBe(customBin);

    const target = resolveAcpLaunchTarget(psionicSpec, { binaryPath: customBin });
    expect(target).toEqual({
      binaryPath: customBin,
      args: ["acp"],
      transportKind: "stdio",
    });
  });

  it("resolves OA_PSIONIC_BUNDLED_BIN_DIR and resourcesPath/psionic-bin for Metal sidecars", () => {
    const overrideBinDir = path.join(tmpDir, "override-psionic-bin");
    const resourcesRoot = path.join(tmpDir, "fake-resources");
    const resourcesBinDir = path.join(resourcesRoot, "psionic-bin");
    fs.mkdirSync(overrideBinDir, { recursive: true });
    fs.mkdirSync(resourcesBinDir, { recursive: true });

    expect(
      resolveBundledPsionicBinDir({
        env: { OA_PSIONIC_BUNDLED_BIN_DIR: overrideBinDir },
        resourcesPath: resourcesRoot,
      }),
    ).toBe(overrideBinDir);

    expect(
      resolveBundledPsionicBinDir({
        env: {},
        resourcesPath: resourcesRoot,
      }),
    ).toBe(resourcesBinDir);

    const psionicSpec = getAcpAgentSpecs().find((s) => s.id === "psionic")!;
    const workerPath = resolveBundledPsionicAcpWorkerPath()!;
    const target = resolveAcpLaunchTarget(psionicSpec, {
      binaryPath: workerPath,
      env: {},
      resourcesPath: resourcesRoot,
    });
    expect(target?.transportKind).toBe("utility-process");
    expect(target?.envOverrides).toEqual({
      OA_WALLET_DISABLE_KEYCHAIN: "1",
      OA_PSIONIC_BUNDLED_BIN_DIR: resourcesBinDir,
    });
  });

  it("round-trips JSON-RPC requests, responses, notifications, stderr pipes, and clean close over mock utilityProcess/parentPort pair", async () => {
    const pair = createMockUtilityProcessPair();
    const receivedNotifications: Array<{ readonly method: string; readonly params: unknown }> = [];
    const capturedStderr: string[] = [];

    const outcome = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const serverTransport = yield* makeUtilityProcessServerAcpTransport(pair.parentPort);
          const serverRpc = yield* makeAcpRpcConnection(serverTransport);

          yield* serverRpc.registerRequestHandler("initialize", (params) =>
            Effect.gen(function* () {
              yield* serverRpc.notify("session/update", {
                sessionId: "sess-1",
                update: {
                  sessionUpdate: "agent_message_chunk",
                  content: { type: "text", text: "booted" },
                },
              });
              return {
                protocolVersion: 1,
                echoClient: (params as Record<string, unknown>)?.clientInfo ?? null,
                agentInfo: { name: "psionic-code", version: "0.7.0-test" },
              };
            }),
          );

          const clientTransport = yield* makeAcpUtilityProcessTransport({
            modulePath: "/mock/dist/psionic-acp/index.mjs",
            cwd: tmpDir,
            serviceName: "Psionic Code",
            gracefulShutdownMs: 200,
            fork: () => pair.child,
            onStderr: (chunk) => {
              capturedStderr.push(chunk);
            },
          });

          const clientRpc = yield* makeAcpRpcConnection(clientTransport);
          clientRpc.addNotificationListener((n) => {
            receivedNotifications.push({ method: n.method, params: n.params });
          });

          pair.stderr.write("[worker] metal kernels ready\n");
          pair.stdout.write("[worker] stdout diagnostic\n");

          const initResult = (yield* clientRpc.request("initialize", {
            protocolVersion: 1,
            clientCapabilities: {},
            clientInfo: { name: "openagents-desktop", version: "1.0.0" },
          })) as Record<string, unknown>;

          return {
            initResult,
            stderrSnapshot: clientTransport.getStderr(),
          };
        }),
      ),
    );

    expect(outcome.initResult).toMatchObject({
      protocolVersion: 1,
      agentInfo: { name: "psionic-code", version: "0.7.0-test" },
      echoClient: { name: "openagents-desktop", version: "1.0.0" },
    });
    expect(receivedNotifications).toHaveLength(1);
    expect(receivedNotifications[0]?.method).toBe("session/update");
    expect(capturedStderr.join("")).toContain("metal kernels ready");
    expect(capturedStderr.join("")).toContain("stdout diagnostic");
    expect(outcome.stderrSnapshot).toContain("metal kernels ready");
    expect(pair.isKilled()).toBe(true);
  });

  it("spawns the real built dist/psionic-acp/index.mjs worker, completes live ACP initialize handshake, and reports Psionic Code installed with empty PATH/HOME", async () => {
    const emptyHome = path.join(tmpDir, "live-empty-home");
    fs.mkdirSync(emptyHome, { recursive: true });
    delete process.env.PSIONIC_CODE_BIN;
    delete process.env.PSI_BIN;
    process.env.PATH = "";
    process.env.HOME = emptyHome;

    const workerPath = resolveBundledPsionicAcpWorkerPath();
    expect(workerPath).not.toBeNull();
    expect(fs.existsSync(workerPath!)).toBe(true);

    // 1. Direct live ACP handshake over AcpStdioConnection (`transportKind: "utility-process"`
    //    auto-falls back to Node stdio over the real bundled `.mjs` outside Electron).
    const conn = new AcpStdioConnection(workerPath!, [], tmpDir, process.env, {
      killGraceMs: 500,
      transportKind: "utility-process",
      serviceName: "Psionic Code",
    });
    activeConnections.push(conn);

    const initRes = await conn.request(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: "openagents-desktop-test", version: "1.0.0" },
      },
      10_000,
    );

    expect(typeof initRes.protocolVersion).toBe("number");
    expect(initRes.protocolVersion).toBe(1);
    const agentInfo = (initRes.agentInfo ?? {}) as Record<string, unknown>;
    expect(agentInfo.name).toBe("psionic-code");
    expect(typeof agentInfo.version).toBe("string");
    expect((agentInfo.version as string).length).toBeGreaterThan(0);

    conn.dispose();
    expect(conn.isAlive()).toBe(false);

    // 2. DesktopAcpManager.listAgents() reports Psionic Code installed with zero external binaries.
    const psionicSpec = getAcpAgentSpecs().find((s) => s.id === "psionic")!;
    const manager = new DesktopAcpManager({
      specs: [psionicSpec],
      killGraceMs: 500,
    });
    activeManagers.push(manager);

    const probeStart = Date.now();
    const agents = await manager.listAgents(true);
    const probeMs = Date.now() - probeStart;
    expect(agents).toHaveLength(1);
    expect(agents[0]?.id).toBe("psionic");
    expect(agents[0]?.installed).toBe(true);
    expect(agents[0]?.binaryPath).toBe(workerPath);
    expect(agents[0]?.version).toBe(agentInfo.version);
    // Regression guard: bundled worker must never deadlock on @opentui/core async ESM
    // cycles or fail with HTTP 500 during cold-start session/new.
    expect(probeMs).toBeLessThan(8_000);
    expect(agents[0]?.diagnosticError ?? "").not.toContain("timed out");
    expect(agents[0]?.diagnosticError ?? "").not.toContain("HTTP 500");
  }, 20_000);
});
