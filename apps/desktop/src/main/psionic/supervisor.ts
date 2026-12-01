// Firm reason: 6 (Electron desktop main-process Psionic Inkling server process supervisor in Node.js)

import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import fsp from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { resolvePsionicBinary, resolvePsionicKernelsPath } from "./hardware.ts";

export type PsionicSupervisorState = "idle" | "starting" | "ready" | "failed";

export interface PsionicHealthResponse {
  status: string;
  engine: string;
  ctx?: number | undefined;
  lora?: boolean | undefined;
  busy?: boolean | undefined;
  model?: string | undefined;
  lora_file?: string | undefined;
}

export interface PsionicSupervisorSnapshot {
  state: PsionicSupervisorState;
  port: number | null;
  baseUrl: string | null;
  pid: number | null;
  modelId: string | null;
  modelFile: string | null;
  loraFile: string;
  engine: string | null;
  ctx: number | null;
  dsparkActive: boolean;
  error: string | null;
}

export interface PsionicLaunchRequest {
  variantId: string;
  modelPath: string;
  loraPath?: string | null;
  kernelsPath?: string | null;
  ctxTokens: number;
  idleExitSeconds?: number;
  maxBodyMB?: number;
  /** When false, passes `INK_DSPARK=0` in spawn env without deleting `mtp.safetensors`. */
  dsparkEnabled?: boolean;
  /** Absolute path to installed `mtp.safetensors` companion file, or null when absent. */
  dsparkMtpPath?: string | null;
}

export interface PsionicSupervisorOptions {
  homeDir?: string;
  runDir?: string;
  logFilePath?: string;
  binaryPath?: string | null;
  kernelsPath?: string | null;
  resourcesPath?: string;
  isPackaged?: boolean;
  repoRoot?: string;
  env?: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
  platform?: NodeJS.Platform;
  defaultPort?: number;
  portRangeStart?: number;
  portRangeEnd?: number;
  healthPollMs?: number;
  bootTimeoutMs?: number;
  stopTimeoutMs?: number;
  /** Optional prefix args before server flags (e.g. for running a Node mock script in tests). */
  spawnCommand?: { command: string; prefixArgs?: readonly string[] };
}

export const DEFAULT_INKLING_PORT = 18794;
export const DEFAULT_PORT_RANGE_START = 18794;
export const DEFAULT_PORT_RANGE_END = 18857;
const DEFAULT_HEALTH_POLL_MS = 200;
const DEFAULT_BOOT_TIMEOUT_MS = 60_000;
const DEFAULT_STOP_TIMEOUT_MS = 3_000;
const ACCEPTED_ENGINES = new Set(["psionic-metal", "psionic-cuda"]);

function parseValidPort(raw: string | undefined | null): number | null {
  if (!raw) return null;
  const n = Number.parseInt(raw.trim(), 10);
  if (!Number.isInteger(n) || n < 1 || n > 65535) return null;
  return n;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === "EPERM";
  }
}

export function isAcceptedPsionicEngine(engine: string | undefined): boolean {
  return typeof engine === "string" && ACCEPTED_ENGINES.has(engine);
}

/**
 * Checks whether `127.0.0.1:<port>` is free by attempting an ephemeral TCP bind.
 */
export function isPortAvailable(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once("error", () => {
      resolve(false);
    });
    server.listen(port, "127.0.0.1", () => {
      server.close(() => resolve(true));
    });
  });
}

/**
 * Reads the last `maxLines` non-empty lines from the supervisor log file.
 */
export async function readLogTail(logPath: string, maxLines = 5): Promise<string[]> {
  try {
    const content = await fsp.readFile(logPath, "utf8");
    const lines = content
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    return lines.slice(-maxLines);
  } catch {
    return [];
  }
}

export class PsionicProcessSupervisor extends EventEmitter {
  readonly runDir: string;
  readonly pidFilePath: string;
  readonly portFilePath: string;
  readonly logFilePath: string;

  private readonly homeDir: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly fetchFn: typeof fetch;
  private readonly platform: NodeJS.Platform;
  private readonly explicitBinaryPath: string | null | undefined;
  private readonly explicitKernelsPath: string | null | undefined;
  private readonly resourcesPath: string | undefined;
  private readonly isPackaged: boolean | undefined;
  private readonly repoRoot: string | undefined;
  private readonly defaultPort: number;
  private readonly portRangeStart: number;
  private readonly portRangeEnd: number;
  private readonly healthPollMs: number;
  private readonly bootTimeoutMs: number;
  private readonly stopTimeoutMs: number;
  private readonly spawnCommand: { command: string; prefixArgs?: readonly string[] } | undefined;

  private state: PsionicSupervisorState = "idle";
  private port: number | null = null;
  private child: ChildProcess | null = null;
  private pid: number | null = null;
  private modelId: string | null = null;
  private modelFile: string | null = null;
  private loraFile = "";
  private engine: string | null = null;
  private ctx: number | null = null;
  private dsparkActive = false;
  private launchedDsparkEnabled: boolean | null = null;
  private error: string | null = null;

  private inFlightBoot: Promise<PsionicSupervisorSnapshot> | null = null;
  private inFlightKey: string | null = null;
  private stopping = false;

  constructor(opts: PsionicSupervisorOptions = {}) {
    super();
    this.homeDir = opts.homeDir ?? os.homedir();
    this.runDir = opts.runDir ?? path.join(this.homeDir, ".openagents", "run");
    this.pidFilePath = path.join(this.runDir, "inkling-serve.pid");
    this.portFilePath = path.join(this.runDir, "inkling-serve.port");
    this.logFilePath =
      opts.logFilePath ??
      path.join(this.homeDir, ".openagents", "logs", "psionic-inkling-serve.log");

    this.env = opts.env ?? process.env;
    this.fetchFn = opts.fetchFn ?? fetch;
    this.platform = opts.platform ?? process.platform;
    this.explicitBinaryPath = opts.binaryPath;
    this.explicitKernelsPath = opts.kernelsPath;
    this.resourcesPath = opts.resourcesPath;
    this.isPackaged = opts.isPackaged;
    this.repoRoot = opts.repoRoot;
    this.defaultPort = opts.defaultPort ?? DEFAULT_INKLING_PORT;
    this.portRangeStart = opts.portRangeStart ?? DEFAULT_PORT_RANGE_START;
    this.portRangeEnd = opts.portRangeEnd ?? DEFAULT_PORT_RANGE_END;
    this.healthPollMs = opts.healthPollMs ?? DEFAULT_HEALTH_POLL_MS;
    this.bootTimeoutMs = opts.bootTimeoutMs ?? DEFAULT_BOOT_TIMEOUT_MS;
    this.stopTimeoutMs = opts.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS;
    this.spawnCommand = opts.spawnCommand;
  }

  getSnapshot(): PsionicSupervisorSnapshot {
    return {
      state: this.state,
      port: this.port,
      baseUrl: this.port !== null ? `http://127.0.0.1:${this.port}` : null,
      pid: this.pid,
      modelId: this.modelId,
      modelFile: this.modelFile,
      loraFile: this.loraFile,
      engine: this.engine,
      ctx: this.ctx,
      dsparkActive: this.dsparkActive,
      error: this.error,
    };
  }

  private setState(
    next: PsionicSupervisorState,
    patch: Partial<{
      port: number | null;
      pid: number | null;
      modelId: string | null;
      modelFile: string | null;
      loraFile: string;
      engine: string | null;
      ctx: number | null;
      dsparkActive: boolean;
      error: string | null;
    }> = {},
  ): PsionicSupervisorSnapshot {
    this.state = next;
    if ("port" in patch) this.port = patch.port ?? null;
    if ("pid" in patch) this.pid = patch.pid ?? null;
    if ("modelId" in patch) this.modelId = patch.modelId ?? null;
    if ("modelFile" in patch) this.modelFile = patch.modelFile ?? null;
    if ("loraFile" in patch) this.loraFile = patch.loraFile ?? "";
    if ("engine" in patch) this.engine = patch.engine ?? null;
    if ("ctx" in patch) this.ctx = patch.ctx ?? null;
    if ("dsparkActive" in patch) this.dsparkActive = patch.dsparkActive ?? false;
    if ("error" in patch) this.error = patch.error ?? null;
    const snap = this.getSnapshot();
    this.emit("state", snap);
    return snap;
  }

  async probeHealth(port: number, timeoutMs = 1500): Promise<PsionicHealthResponse | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await this.fetchFn(`http://127.0.0.1:${port}/health`, {
        method: "GET",
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const body = (await res.json()) as Partial<PsionicHealthResponse>;
      if (body.status !== "ok" || !isAcceptedPsionicEngine(body.engine)) {
        return null;
      }
      return {
        status: body.status,
        engine: body.engine!,
        ctx: typeof body.ctx === "number" ? body.ctx : undefined,
        lora: typeof body.lora === "boolean" ? body.lora : undefined,
        busy: typeof body.busy === "boolean" ? body.busy : undefined,
        model: typeof body.model === "string" ? body.model : "",
        lora_file: typeof body.lora_file === "string" ? body.lora_file : "",
      };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private readCandidatePorts(): number[] {
    const seen = new Set<number>();
    const out: number[] = [];
    const add = (p: number | null) => {
      if (p !== null && !seen.has(p)) {
        seen.add(p);
        out.push(p);
      }
    };

    if (this.port !== null) {
      add(this.port);
    }
    add(parseValidPort(this.env.OA_INKLING_PORT));
    try {
      add(parseValidPort(fs.readFileSync(this.portFilePath, "utf8")));
    } catch {
      // No saved port file.
    }
    add(this.defaultPort);
    return out;
  }

  private readOwnedPid(): number | null {
    if (this.child?.pid) {
      return this.child.pid;
    }
    try {
      const raw = fs.readFileSync(this.pidFilePath, "utf8").trim();
      const pid = Number.parseInt(raw, 10);
      return Number.isInteger(pid) && pid > 0 ? pid : null;
    } catch {
      return null;
    }
  }

  private async findFreePort(preferredPort: number | null): Promise<number> {
    if (preferredPort !== null && (await isPortAvailable(preferredPort))) {
      return preferredPort;
    }
    for (let port = this.portRangeStart; port <= this.portRangeEnd; port += 1) {
      if (await isPortAvailable(port)) {
        return port;
      }
    }
    throw new Error(
      `No free localhost port available in range ${this.portRangeStart}..${this.portRangeEnd} for psionic-inkling-serve.`,
    );
  }

  private buildSpawnArgs(
    request: PsionicLaunchRequest,
    port: number,
    kernelsPath: string | null,
  ): string[] {
    const args: string[] = [
      "--model",
      request.modelPath,
    ];
    if (kernelsPath) {
      args.push("--kernels", kernelsPath);
    }
    args.push(
      "--model-id",
      request.variantId,
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--ctx",
      String(request.ctxTokens),
      "--idle-exit-s",
      String(request.idleExitSeconds ?? 300),
      "--max-body-mb",
      String(request.maxBodyMB ?? 8),
    );
    if (request.loraPath) {
      args.push("--lora", request.loraPath);
    }
    return args;
  }

  private requestKey(request: PsionicLaunchRequest): string {
    const dsparkFlag = request.dsparkEnabled === false ? "0" : "1";
    return `${request.variantId}|${request.modelPath}|${request.loraPath ?? ""}|${request.ctxTokens}|${dsparkFlag}|${request.dsparkMtpPath ?? ""}`;
  }

  /**
   * Single-flight ensureReady: reuses a healthy server matching `(model, lora_file)` or
   * spawns `psionic-inkling-serve` and polls `/health` every 200 ms up to 60 s.
   */
  async ensureReady(request: PsionicLaunchRequest): Promise<PsionicSupervisorSnapshot> {
    const key = this.requestKey(request);
    if (this.inFlightBoot && this.inFlightKey === key) {
      return await this.inFlightBoot;
    }
    if (this.inFlightBoot) {
      await this.inFlightBoot.catch(() => {});
    }

    const promise = this.bootInternal(request).finally(() => {
      if (this.inFlightBoot === promise) {
        this.inFlightBoot = null;
        this.inFlightKey = null;
      }
    });
    this.inFlightBoot = promise;
    this.inFlightKey = key;
    return await promise;
  }

  prewarm(request: PsionicLaunchRequest): void {
    void this.ensureReady(request).catch(() => {
      // State is already transitioned to "failed" with diagnostic error.
    });
  }

  async restartForVariantChange(
    request: PsionicLaunchRequest,
  ): Promise<PsionicSupervisorSnapshot> {
    await this.stop();
    return await this.ensureReady(request);
  }

  private resolveOpts() {
    return {
      platform: this.platform,
      env: this.env,
      homeDir: this.homeDir,
      ...(this.resourcesPath !== undefined ? { resourcesPath: this.resourcesPath } : {}),
      ...(this.isPackaged !== undefined ? { isPackaged: this.isPackaged } : {}),
      ...(this.repoRoot !== undefined ? { repoRoot: this.repoRoot } : {}),
    };
  }

  private async bootInternal(
    request: PsionicLaunchRequest,
  ): Promise<PsionicSupervisorSnapshot> {
    const wantModelFile = path.basename(request.modelPath);
    const wantLoraFile = request.loraPath ? path.basename(request.loraPath) : "";
    const wantDsparkEnabled = request.dsparkEnabled !== false;
    const wantDsparkActive = wantDsparkEnabled && Boolean(request.dsparkMtpPath);

    // 1. Check candidate ports for an already-healthy server.
    const candidates = this.readCandidatePorts();
    let mismatchedHealthyPort: number | null = null;
    for (const candidatePort of candidates) {
      const health = await this.probeHealth(candidatePort);
      if (!health) continue;
      const gotModel = health.model ?? "";
      const gotLora = health.lora_file ?? "";
      const dsparkCompatible =
        this.launchedDsparkEnabled === null || this.launchedDsparkEnabled === wantDsparkEnabled;
      if (gotModel === wantModelFile && gotLora === wantLoraFile && dsparkCompatible) {
        return this.setState("ready", {
          port: candidatePort,
          pid: this.readOwnedPid(),
          modelId: request.variantId,
          modelFile: wantModelFile,
          loraFile: wantLoraFile,
          engine: health.engine,
          ctx: health.ctx ?? request.ctxTokens,
          dsparkActive: wantDsparkActive,
          error: null,
        });
      }
      mismatchedHealthyPort = candidatePort;
    }

    // 2. If a mismatched server is running and we own its PID, terminate it cleanly before spawning.
    if (mismatchedHealthyPort !== null || this.child !== null) {
      const ownedPid = this.readOwnedPid();
      if (ownedPid !== null && isProcessAlive(ownedPid)) {
        await this.stop();
      }
    }

    // 3. Resolve binary and kernels path.
    let spawnBin: string;
    let prefixArgs: readonly string[] = [];
    let resolvedBinaryPath: string | null = null;

    if (this.spawnCommand) {
      spawnBin = this.spawnCommand.command;
      prefixArgs = this.spawnCommand.prefixArgs ?? [];
    } else {
      resolvedBinaryPath =
        this.explicitBinaryPath !== undefined
          ? this.explicitBinaryPath
          : resolvePsionicBinary(this.resolveOpts());
      if (!resolvedBinaryPath) {
        const msg = "psionic-inkling-serve binary not found.";
        this.setState("failed", { dsparkActive: false, error: msg });
        throw new Error(msg);
      }
      spawnBin = resolvedBinaryPath;
    }

    const kernelsPath =
      request.kernelsPath !== undefined
        ? request.kernelsPath
        : this.explicitKernelsPath !== undefined
          ? this.explicitKernelsPath
          : resolvePsionicKernelsPath(resolvedBinaryPath, this.resolveOpts());

    const preferredPort = parseValidPort(this.env.OA_INKLING_PORT) ?? this.defaultPort;
    const port = await this.findFreePort(preferredPort);

    this.setState("starting", {
      port,
      pid: null,
      modelId: request.variantId,
      modelFile: wantModelFile,
      loraFile: wantLoraFile,
      engine: null,
      ctx: request.ctxTokens,
      dsparkActive: false,
      error: null,
    });

    await fsp.mkdir(this.runDir, { recursive: true });
    await fsp.mkdir(path.dirname(this.logFilePath), { recursive: true });

    const logFd = fs.openSync(this.logFilePath, "a");
    const spawnArgs = [...prefixArgs, ...this.buildSpawnArgs(request, port, kernelsPath)];
    const spawnEnv: NodeJS.ProcessEnv = { ...this.env };
    if (!wantDsparkEnabled) {
      spawnEnv.INK_DSPARK = "0";
      delete spawnEnv.INK_MTP_PATH;
    } else {
      delete spawnEnv.INK_DSPARK;
      if (
        request.dsparkMtpPath &&
        path.dirname(request.dsparkMtpPath) !== path.dirname(request.modelPath)
      ) {
        spawnEnv.INK_MTP_PATH = request.dsparkMtpPath;
      } else {
        delete spawnEnv.INK_MTP_PATH;
      }
    }

    let child: ChildProcess;
    try {
      child = spawn(spawnBin, spawnArgs, {
        stdio: ["ignore", logFd, logFd],
        windowsHide: true,
        env: spawnEnv,
      });
    } catch (err) {
      fs.closeSync(logFd);
      const msg = `Failed to spawn psionic-inkling-serve: ${err instanceof Error ? err.message : String(err)}`;
      this.setState("failed", { port: null, pid: null, dsparkActive: false, error: msg });
      throw new Error(msg);
    }

    fs.closeSync(logFd);
    this.child = child;
    this.pid = child.pid ?? null;
    this.launchedDsparkEnabled = wantDsparkEnabled;

    if (this.pid !== null) {
      await fsp.writeFile(this.pidFilePath, `${this.pid}\n`, "utf8").catch(() => {});
      await fsp.writeFile(this.portFilePath, `${port}\n`, "utf8").catch(() => {});
    }

    let exitedEarly = false;
    let exitCode: number | null = null;
    let exitSignal: NodeJS.Signals | null = null;
    let spawnErrMessage: string | null = null;

    child.once("error", (err: Error) => {
      spawnErrMessage = err.message;
      exitedEarly = true;
    });

    child.once("exit", (code, sig) => {
      exitedEarly = true;
      exitCode = code;
      exitSignal = sig;

      if (this.child === child) {
        this.child = null;
        this.pid = null;
      }

      if (this.stopping) {
        return;
      }

      if (this.state === "ready") {
        void this.cleanupRunFiles();
        this.launchedDsparkEnabled = null;
        if (code === 0) {
          // Clean idle exit (--idle-exit-s) transitions back to idle.
          this.setState("idle", {
            port: null,
            pid: null,
            engine: null,
            ctx: null,
            dsparkActive: false,
            error: null,
          });
        } else {
          this.setState("failed", {
            port: null,
            pid: null,
            engine: null,
            ctx: null,
            dsparkActive: false,
            error: `psionic-inkling-serve exited unexpectedly (code=${code ?? "null"}, signal=${sig ?? "none"}).`,
          });
        }
      }
    });

    const deadline = Date.now() + this.bootTimeoutMs;
    while (Date.now() < deadline) {
      if (exitedEarly) {
        await this.cleanupRunFiles();
        this.launchedDsparkEnabled = null;
        const tail = await readLogTail(this.logFilePath, 5);
        const detail =
          spawnErrMessage ??
          `exited with code=${exitCode ?? "null"}, signal=${exitSignal ?? "none"}`;
        const logSummary = tail.length > 0 ? `\nLast log lines:\n${tail.join("\n")}` : "";
        const msg = `psionic-inkling-serve failed during startup (${detail}).${logSummary}`;
        this.setState("failed", {
          port: null,
          pid: null,
          engine: null,
          ctx: null,
          dsparkActive: false,
          error: msg,
        });
        throw new Error(msg);
      }

      const health = await this.probeHealth(port, Math.min(1500, this.healthPollMs * 5));
      if (health) {
        return this.setState("ready", {
          port,
          pid: child.pid ?? null,
          modelId: request.variantId,
          modelFile: wantModelFile,
          loraFile: wantLoraFile,
          engine: health.engine,
          ctx: health.ctx ?? request.ctxTokens,
          dsparkActive: wantDsparkActive,
          error: null,
        });
      }

      await sleep(this.healthPollMs);
    }

    // Boot timeout expired: kill child and surface log tail.
    await this.stop();
    const tail = await readLogTail(this.logFilePath, 5);
    const logSummary = tail.length > 0 ? `\nLast log lines:\n${tail.join("\n")}` : "";
    const msg = `psionic-inkling-serve did not become healthy within ${this.bootTimeoutMs} ms.${logSummary}`;
    this.setState("failed", {
      port: null,
      pid: null,
      engine: null,
      ctx: null,
      dsparkActive: false,
      error: msg,
    });
    throw new Error(msg);
  }

  /**
   * Cleanly terminates the owned server process (SIGTERM -> 3 s -> SIGKILL) and removes PID/port files.
   */
  async stop(): Promise<void> {
    this.stopping = true;
    try {
      const child = this.child;
      const pid = child?.pid ?? this.readOwnedPid();
      this.child = null;

      if (pid !== null && isProcessAlive(pid)) {
        const exitPromise = child
          ? new Promise<void>((resolve) => {
              if (child.exitCode !== null || child.signalCode !== null) {
                resolve();
              } else {
                child.once("exit", () => resolve());
              }
            })
          : null;

        try {
          if (this.platform === "win32") {
            process.kill(pid);
          } else {
            process.kill(pid, "SIGTERM");
          }
        } catch {
          // Already exited.
        }

        const deadline = Date.now() + this.stopTimeoutMs;
        while (Date.now() < deadline && isProcessAlive(pid)) {
          if (exitPromise) {
            await Promise.race([exitPromise, sleep(50)]);
          } else {
            await sleep(50);
          }
        }

        if (isProcessAlive(pid)) {
          try {
            process.kill(pid, "SIGKILL");
          } catch {
            // Already exited.
          }
          if (exitPromise) {
            await Promise.race([exitPromise, sleep(500)]);
          }
        }
      }

      await this.cleanupRunFiles();
      this.launchedDsparkEnabled = null;
      this.setState("idle", {
        port: null,
        pid: null,
        engine: null,
        ctx: null,
        dsparkActive: false,
        error: null,
      });
    } finally {
      this.stopping = false;
    }
  }

  private async cleanupRunFiles(): Promise<void> {
    await fsp.rm(this.pidFilePath, { force: true }).catch(() => {});
    await fsp.rm(this.portFilePath, { force: true }).catch(() => {});
  }
}
