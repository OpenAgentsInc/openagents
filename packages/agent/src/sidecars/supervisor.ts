// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
/**
 * Psionic Inkling 2 Mini HTTP Sidecar Supervisor (`psionic-inkling-serve`), backed by
 * `HttpSidecarSupervisor` (#14325).
 */
import os from "node:os";
import path from "node:path";
import { Context, Effect, Layer, PubSub, Stream } from "effect";
import { EffectPubSubEmitter } from "./effectEventBus.ts";
import {
  DEFAULT_SIDECAR_SIGTERM_TIMEOUT_MS,
  HttpSidecarSupervisor,
  extractSidecarResidencyTelemetry,
  isPortAvailable,
  isProcessAlive,
  parseValidPort,
  readLogTail,
  type SidecarDiagnosticsSnapshot,
  type SidecarResidencyTelemetry,
} from "./HttpSidecarSupervisor.ts";
import { SidecarSpawnError } from "./sidecarErrors.ts";
import { resolvePsionicBinary, resolvePsionicKernelsPath } from "./hardware.ts";

export { isPortAvailable, readLogTail };

export type PsionicSupervisorState = "idle" | "starting" | "ready" | "failed";

export interface PsionicHealthResponse {
  status: string;
  engine: string;
  ctx?: number | undefined;
  lora?: boolean | undefined;
  busy?: boolean | undefined;
  model?: string | undefined;
  lora_file?: string | undefined;
  in_flight_requests?: number | undefined;
  draining?: boolean | undefined;
  gpu_resident_bytes?: number | undefined;
  host_anon_bytes?: number | undefined;
  peak_footprint_bytes?: number | undefined;
  kernel_cache_hit?: boolean | undefined;
  compile_ms?: number | undefined;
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
  inFlightRequests?: number | undefined;
  draining?: boolean | undefined;
  gpuResidentBytes?: number | undefined;
  hostAnonBytes?: number | undefined;
  peakFootprintBytes?: number | undefined;
  kernelCacheHit?: boolean | undefined;
  compileMs?: number | undefined;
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
  abortTimeoutMs?: number;
  drainTimeoutMs?: number;
  drainPollMs?: number;
  sigtermTimeoutMs?: number;
  /** Optional prefix args before server flags (e.g. for running a Node mock script in tests). */
  spawnCommand?: { command: string; prefixArgs?: readonly string[] };
  /** When true (default), binds spawned sidecars to `parentPid ?? process.pid` via `--parent-pid` when supported. */
  bindToParentProcess?: boolean;
  parentPid?: number | null;
  probeBinaryHelp?: (binaryPath: string) => Promise<string | undefined>;
}

export const DEFAULT_INKLING_PORT = 18794;
export const DEFAULT_PORT_RANGE_START = 18794;
export const DEFAULT_PORT_RANGE_END = 18857;
const DEFAULT_HEALTH_POLL_MS = 200;
const DEFAULT_BOOT_TIMEOUT_MS = 60_000;
const DEFAULT_STOP_TIMEOUT_MS = DEFAULT_SIDECAR_SIGTERM_TIMEOUT_MS;
const ACCEPTED_ENGINES = new Set(["psionic-metal", "psionic-cuda"]);

export function isAcceptedPsionicEngine(engine: string | undefined): boolean {
  return typeof engine === "string" && ACCEPTED_ENGINES.has(engine);
}

function parsePsionicHealthPayload(raw: unknown): PsionicHealthResponse | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const body = raw as Partial<PsionicHealthResponse>;
  if (body.status !== "ok" || !isAcceptedPsionicEngine(body.engine)) {
    return null;
  }
  const residency = extractSidecarResidencyTelemetry(raw);
  return {
    status: body.status,
    engine: body.engine!,
    ctx: typeof body.ctx === "number" ? body.ctx : undefined,
    lora: typeof body.lora === "boolean" ? body.lora : undefined,
    busy: typeof body.busy === "boolean" ? body.busy : undefined,
    model: typeof body.model === "string" ? body.model : "",
    lora_file: typeof body.lora_file === "string" ? body.lora_file : "",
    ...(residency?.inFlightRequests !== undefined
      ? { in_flight_requests: residency.inFlightRequests }
      : {}),
    ...(residency?.draining !== undefined ? { draining: residency.draining } : {}),
    ...(residency?.gpuResidentBytes !== undefined
      ? { gpu_resident_bytes: residency.gpuResidentBytes }
      : {}),
    ...(residency?.hostAnonBytes !== undefined ? { host_anon_bytes: residency.hostAnonBytes } : {}),
    ...(residency?.peakFootprintBytes !== undefined
      ? { peak_footprint_bytes: residency.peakFootprintBytes }
      : {}),
    ...(residency?.kernelCacheHit !== undefined
      ? { kernel_cache_hit: residency.kernelCacheHit }
      : {}),
    ...(residency?.compileMs !== undefined ? { compile_ms: residency.compileMs } : {}),
  };
}

export class PsionicProcessSupervisor extends EffectPubSubEmitter {
  readonly runDir: string;
  readonly pidFilePath: string;
  readonly portFilePath: string;
  readonly logFilePath: string;

  private readonly homeDir: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly platform: NodeJS.Platform;
  private readonly explicitBinaryPath: string | null | undefined;
  private readonly explicitKernelsPath: string | null | undefined;
  private readonly resourcesPath: string | undefined;
  private readonly isPackaged: boolean | undefined;
  private readonly repoRoot: string | undefined;
  private readonly defaultPort: number;
  private readonly spawnCommand: { command: string; prefixArgs?: readonly string[] } | undefined;
  private readonly httpSupervisor: HttpSidecarSupervisor<PsionicHealthResponse>;

  private state: PsionicSupervisorState = "idle";
  private port: number | null = null;
  private pid: number | null = null;
  private modelId: string | null = null;
  private modelFile: string | null = null;
  private loraFile = "";
  private engine: string | null = null;
  private ctx: number | null = null;
  private dsparkActive = false;
  private launchedDsparkEnabled: boolean | null = null;
  private error: string | null = null;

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
    this.platform = opts.platform ?? process.platform;
    this.explicitBinaryPath = opts.binaryPath;
    this.explicitKernelsPath = opts.kernelsPath;
    this.resourcesPath = opts.resourcesPath;
    this.isPackaged = opts.isPackaged;
    this.repoRoot = opts.repoRoot;
    this.defaultPort = opts.defaultPort ?? DEFAULT_INKLING_PORT;
    this.spawnCommand = opts.spawnCommand;

    this.httpSupervisor = new HttpSidecarSupervisor<PsionicHealthResponse>({
      name: "psionic-inkling-serve",
      parseHealth: parsePsionicHealthPayload,
      fetchFn: opts.fetchFn,
      platform: this.platform,
      defaultPort: this.defaultPort,
      portRangeStart: opts.portRangeStart ?? DEFAULT_PORT_RANGE_START,
      portRangeEnd: opts.portRangeEnd ?? DEFAULT_PORT_RANGE_END,
      allowEphemeralPortFallback: false,
      healthPollMs: opts.healthPollMs ?? DEFAULT_HEALTH_POLL_MS,
      bootTimeoutMs: opts.bootTimeoutMs ?? DEFAULT_BOOT_TIMEOUT_MS,
      stopTimeoutMs: opts.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS,
      abortTimeoutMs: opts.abortTimeoutMs,
      drainTimeoutMs: opts.drainTimeoutMs,
      drainPollMs: opts.drainPollMs,
      sigtermTimeoutMs: opts.sigtermTimeoutMs,
      pidFilePath: this.pidFilePath,
      portFilePath: this.portFilePath,
      bindToParentProcess: opts.bindToParentProcess,
      parentPid: opts.parentPid,
      probeBinaryHelp: opts.probeBinaryHelp,
    });
  }

  getSnapshot(): PsionicSupervisorSnapshot {
    const residency: SidecarResidencyTelemetry | null =
      this.state === "ready" ? this.httpSupervisor.getDiagnosticsSnapshot().residency : null;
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
      ...(residency?.inFlightRequests !== undefined
        ? { inFlightRequests: residency.inFlightRequests }
        : {}),
      ...(residency?.draining !== undefined ? { draining: residency.draining } : {}),
      ...(residency?.gpuResidentBytes !== undefined
        ? { gpuResidentBytes: residency.gpuResidentBytes }
        : {}),
      ...(residency?.hostAnonBytes !== undefined ? { hostAnonBytes: residency.hostAnonBytes } : {}),
      ...(residency?.peakFootprintBytes !== undefined
        ? { peakFootprintBytes: residency.peakFootprintBytes }
        : {}),
      ...(residency?.kernelCacheHit !== undefined
        ? { kernelCacheHit: residency.kernelCacheHit }
        : {}),
      ...(residency?.compileMs !== undefined ? { compileMs: residency.compileMs } : {}),
    };
  }

  getDiagnosticsSnapshot(): SidecarDiagnosticsSnapshot {
    return this.httpSupervisor.getDiagnosticsSnapshot();
  }

  async probeDiagnostics(timeoutMs = 1_000): Promise<SidecarDiagnosticsSnapshot> {
    return await this.httpSupervisor.probeDiagnostics(this.port, timeoutMs);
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
    return await this.httpSupervisor.probeHealth(port, timeoutMs);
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
    add(this.httpSupervisor.readSavedPort());
    add(this.defaultPort);
    return out;
  }

  private buildSpawnArgs(
    request: PsionicLaunchRequest,
    port: number,
    kernelsPath: string | null,
  ): string[] {
    const args: string[] = ["--model", request.modelPath];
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
   * spawns `psionic-inkling-serve` and polls `/health` via `HttpSidecarSupervisor`.
   */
  async ensureReady(request: PsionicLaunchRequest): Promise<PsionicSupervisorSnapshot> {
    const key = this.requestKey(request);
    return await this.httpSupervisor.runSingleFlight(key, () => this.bootInternal(request));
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
          pid: this.httpSupervisor.readSavedPid(),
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
    if (mismatchedHealthyPort !== null || this.httpSupervisor.childProcess !== null) {
      const ownedPid = this.httpSupervisor.readSavedPid();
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
    const port = await this.httpSupervisor.findFreePort(preferredPort);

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

    try {
      const booted = await this.httpSupervisor.spawnAndWaitForHealth({
        command: spawnBin,
        args: spawnArgs,
        port,
        logFilePath: this.logFilePath,
        runDir: this.runDir,
        env: spawnEnv,
        logTailLines: 5,
        onSpawned: (child) => {
          this.pid = child.pid ?? null;
          this.launchedDsparkEnabled = wantDsparkEnabled;
        },
        onExitAfterReady: (code, sig) => {
          this.pid = null;
          this.launchedDsparkEnabled = null;
          if (this.state !== "ready") {
            return;
          }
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
        },
      });

      return this.setState("ready", {
        port: booted.port,
        pid: booted.pid,
        modelId: request.variantId,
        modelFile: wantModelFile,
        loraFile: wantLoraFile,
        engine: booted.health.engine,
        ctx: booted.health.ctx ?? request.ctxTokens,
        dsparkActive: wantDsparkActive,
        error: null,
      });
    } catch (err) {
      this.launchedDsparkEnabled = null;
      const msg = err instanceof Error ? err.message : String(err);
      this.setState("failed", {
        port: null,
        pid: null,
        engine: null,
        ctx: null,
        dsparkActive: false,
        error: msg,
      });
      throw err instanceof Error ? err : new Error(msg);
    }
  }

  /**
   * Cleanly drains active batches (`POST /v1/abort` -> `/health` `in_flight_requests == 0` -> `SIGTERM` -> `SIGKILL`)
   * and removes PID/port files.
   */
  async stop(): Promise<void> {
    const savedPid = this.httpSupervisor.readSavedPid();
    const ownedPort =
      this.port !== null && (this.httpSupervisor.childProcess !== null || savedPid !== null)
        ? this.port
        : undefined;
    await this.httpSupervisor.stopProcess({
      externalPid: savedPid,
      ...(ownedPort !== undefined ? { port: ownedPort } : {}),
    });
    this.launchedDsparkEnabled = null;
    this.setState("idle", {
      port: null,
      pid: null,
      engine: null,
      ctx: null,
      dsparkActive: false,
      error: null,
    });
  }

  readonly ensureReadyEffect = Effect.fn("PsionicProcessSupervisor.ensureReady")(
    function* (this: PsionicProcessSupervisor, request: PsionicLaunchRequest) {
      return yield* Effect.tryPromise({
        try: () => this.ensureReady(request),
        catch: (err) =>
          new SidecarSpawnError({
            sidecarName: "psionic-inkling-serve",
            command: "psionic-inkling-serve",
            message: err instanceof Error ? err.message : String(err),
            cause: err,
          }),
      });
    },
  );

  readonly stopEffect = Effect.fn("PsionicProcessSupervisor.stop")(function* (
    this: PsionicProcessSupervisor,
  ) {
    yield* Effect.tryPromise({
      try: () => this.stop(),
      catch: (err) => (err instanceof Error ? err.message : String(err)),
    }).pipe(
      Effect.catch((reason) =>
        Effect.logDebug("PsionicProcessSupervisor.stop ignored teardown error", {
          reason,
        }),
      ),
    );
  });
}

export class PsionicProcessSupervisorService extends Context.Service<
  PsionicProcessSupervisorService,
  PsionicProcessSupervisor
>()("@openagentsinc/agent/PsionicProcessSupervisorService") {}

/**
 * Builds a scoped Effect `Layer` providing `PsionicProcessSupervisorService`,
 * automatically stopping `psionic-inkling-serve` when the enclosing `Scope` closes.
 */
export const makePsionicProcessSupervisorLayer = (
  opts: PsionicSupervisorOptions = {},
): Layer.Layer<PsionicProcessSupervisorService> =>
  Layer.effect(
    PsionicProcessSupervisorService,
    Effect.acquireRelease(
      Effect.sync(() => new PsionicProcessSupervisor(opts)),
      (supervisor) => supervisor.stopEffect(),
    ),
  );

export const makePsionicSupervisorStateStream = (
  supervisor: PsionicProcessSupervisor,
): Stream.Stream<PsionicSupervisorSnapshot> =>
  Stream.unwrap(
    Effect.acquireRelease(
      Effect.gen(function* () {
        const pubsub = yield* PubSub.sliding<PsionicSupervisorSnapshot>(32);
        const listener = (snapshot: PsionicSupervisorSnapshot) => {
          PubSub.publishUnsafe(pubsub, snapshot);
        };
        supervisor.on("state", listener);
        return { pubsub, listener };
      }),
      ({ pubsub, listener }) =>
        Effect.gen(function* () {
          supervisor.off("state", listener);
          yield* PubSub.shutdown(pubsub);
        }),
    ).pipe(Effect.map(({ pubsub }) => Stream.fromPubSub(pubsub))),
  );
