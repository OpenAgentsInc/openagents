import {
  AcpAuthRequiredError,
  AcpCancelledError,
  type AcpError,
  AcpProtocolError,
  type AcpRpcConnection,
  AcpTimeoutError,
  type AcpTransport,
  AcpTransportError,
  type JsonRpcNotification,
  makeAcpRpcConnection,
  makeAcpStdioTransport,
} from "@openagentsinc/effect-acp";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Scope from "effect/Scope";
import type * as Stream from "effect/Stream";
import { selectAllowAllPermissionOption } from "./parsing.ts";
import {
  makeAcpUtilityProcessTransport,
  resolveElectronUtilityProcessFork,
  type UtilityProcessForkFn,
} from "./utilityProcessTransport.ts";

export type AcpRpcErrorCode =
  | "TIMEOUT"
  | "PROCESS_EXITED"
  | "PROCESS_ERROR"
  | "CONNECTION_CLOSED"
  | "WRITE_FAILED"
  | "RPC_ERROR"
  | "CRASH_LOOP";

export interface AcpRpcErrorDetails {
  readonly code: AcpRpcErrorCode;
  readonly method?: string;
  readonly exitCode?: number | null;
  readonly signal?: NodeJS.Signals | null;
  readonly stderrTail?: string;
  readonly rpcCode?: number;
}

export class AcpRpcError extends Error {
  readonly code: AcpRpcErrorCode;
  readonly method?: string;
  readonly exitCode?: number | null;
  readonly signal?: NodeJS.Signals | null;
  readonly stderrTail?: string;
  readonly rpcCode?: number;

  constructor(message: string, details: AcpRpcErrorDetails) {
    super(message);
    this.name = "AcpRpcError";
    this.code = details.code;
    this.method = details.method;
    this.exitCode = details.exitCode;
    this.signal = details.signal;
    this.stderrTail = details.stderrTail;
    this.rpcCode = details.rpcCode;
  }
}

export interface AcpRequestOptions {
  /** Timeout in ms. When `resetOnActivity` is true, this is an inactivity/idle timeout. `null` disables timeout. */
  readonly timeoutMs?: number | null;
  /** When true, incoming JSON-RPC notifications or server requests reset the timeout timer. */
  readonly resetOnActivity?: boolean;
}

export interface AcpConnectionCloseInfo {
  readonly expected: boolean;
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stderrTail: string;
}

export type AcpServerRequestHandler = (
  id: number | string,
  method: string,
  params: Record<string, unknown>,
  respond: (result: Record<string, unknown>) => void,
) => boolean;

export type AcpTransportKind = "stdio" | "utility-process";

export interface AcpConnectionOptions {
  readonly killGraceMs?: number;
  readonly transportKind?: AcpTransportKind;
  readonly serviceName?: string;
  readonly utilityProcessFork?: UtilityProcessForkFn;
}

interface ReadyAcpHandles {
  readonly scope: Scope.Closeable;
  readonly transport: AcpTransport;
  readonly rpc: AcpRpcConnection;
}

interface TrackedPendingRequest {
  readonly method: string;
  readonly timeoutMs: number | null;
  readonly resetOnActivity: boolean;
  readonly timeoutDeferred: Deferred.Deferred<never, AcpRpcError>;
  timerFiber: Fiber.Fiber<void, never> | null;
  paused: boolean;
}

const MAX_STDERR_TAIL_CHARS = 2048;
export const DEFAULT_KILL_GRACE_MS = 2_000;

/**
 * Scope-managed JSON-RPC 2.0 ACP stdio client session backed by `@openagentsinc/effect-acp`
 * (`makeAcpStdioTransport` + `makeAcpRpcConnection`).
 *
 * - Automatically approves `session/request_permission` (OpenAgents allow-all default).
 * - Drains child stderr continuously via `effect-acp`'s bounded ring to prevent pipe deadlocks.
 * - Supports unlimited `session/prompt` lifetime (`timeoutMs: null`) as well as opt-in
 *   activity-resettable idle timeouts that pause cleanly during human elicitation.
 * - Maps typed `@openagentsinc/effect-acp` errors into `AcpRpcError` for backwards compatibility.
 */
export class AcpStdioConnection {
  private readonly runtime = ManagedRuntime.make(Layer.empty);
  private readonly ready: Promise<ReadyAcpHandles>;
  private readonly pending = new Map<number, TrackedPendingRequest>();
  private nextTrackedId = 1;
  private handles: ReadyAcpHandles | null = null;
  private stderrTail = "";
  private notificationHandler: ((method: string, params: Record<string, unknown>) => void) | null =
    null;
  private serverRequestHandler: AcpServerRequestHandler | null = null;
  private closeHandler: ((info: AcpConnectionCloseInfo) => void) | null = null;
  private closed = false;
  private disposed = false;
  private closeNotified = false;
  private activityPaused = false;
  private runtimeDisposed = false;

  constructor(
    binaryPath: string,
    args: readonly string[],
    cwd: string,
    env: NodeJS.ProcessEnv,
    options?: AcpConnectionOptions,
  ) {
    const killGraceMs = options?.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
    const transportKind: AcpTransportKind = options?.transportKind ?? "stdio";
    const serviceName = options?.serviceName ?? "Psionic Code";
    const customUtilityFork = options?.utilityProcessFork;

    const self = this;
    const onStderr = (chunk: string): void => {
      if (!chunk) return;
      self.stderrTail = (self.stderrTail + chunk).slice(-MAX_STDERR_TAIL_CHARS);
    };

    const initEffect = Effect.gen(function* () {
      const scope = yield* Scope.make();
      let transport: AcpTransport;

      if (transportKind === "utility-process") {
        const electronFork =
          customUtilityFork ??
          (yield* Effect.promise(() => resolveElectronUtilityProcessFork()));

        if (electronFork) {
          transport = yield* makeAcpUtilityProcessTransport({
            modulePath: binaryPath,
            args,
            cwd,
            env,
            exactEnv: true,
            gracefulShutdownMs: killGraceMs,
            serviceName,
            fork: electronFork,
            onStderr,
          }).pipe(Scope.provide(scope));
        } else {
          // Non-Electron runtime (e.g. Vitest/Node): execute the exact same bundled
          // ESM worker over stdio via `process.execPath`.
          transport = yield* makeAcpStdioTransport({
            command: process.execPath,
            args: [binaryPath, ...args],
            cwd,
            env,
            exactEnv: true,
            gracefulShutdownMs: killGraceMs,
            ignoreNonJsonLines: true,
            onStderr,
          }).pipe(Scope.provide(scope));
        }
      } else {
        transport = yield* makeAcpStdioTransport({
          command: binaryPath,
          args,
          cwd,
          env,
          exactEnv: true,
          gracefulShutdownMs: killGraceMs,
          ignoreNonJsonLines: true,
          onStderr,
        }).pipe(Scope.provide(scope));
      }

      const rpc = yield* makeAcpRpcConnection(transport, {
        defaultTimeoutMs: Number.POSITIVE_INFINITY,
        onTransportClosed: (err) =>
          Effect.sync(() => {
            self.handleTransportClosed(err);
          }),
      }).pipe(Scope.provide(scope));

      rpc.addNotificationListener((notification: JsonRpcNotification) => {
        self.touchActivity();
        self.notificationHandler?.(
          notification.method,
          (notification.params && typeof notification.params === "object"
            ? notification.params
            : {}) as Record<string, unknown>,
        );
      });

      yield* rpc.setFallbackRequestHandler((method, rawParams, ctx) =>
        Effect.suspend(() => {
          self.touchActivity();
          const params = (
            rawParams && typeof rawParams === "object" && !Array.isArray(rawParams)
              ? rawParams
              : {}
          ) as Record<string, unknown>;

          if (self.serverRequestHandler) {
            const customHandler = self.serverRequestHandler;
            return Effect.callback<Record<string, unknown> | null>((resume) => {
              let responded = false;
              const handled = customHandler(ctx.requestId, method, params, (result) => {
                if (responded) return;
                responded = true;
                resume(Effect.succeed(result));
              });
              if (!handled && !responded) {
                responded = true;
                resume(Effect.succeed(null));
              }
            }).pipe(
              Effect.flatMap((maybeResult) => {
                if (maybeResult !== null) {
                  return Effect.succeed<unknown>(maybeResult);
                }
                return self.handleDefaultServerRequest(method, params);
              }),
            );
          }

          return self.handleDefaultServerRequest(method, params);
        }),
      );

      const handles: ReadyAcpHandles = { scope, transport, rpc };
      if (self.disposed) {
        yield* Scope.close(scope, Exit.void);
        return handles;
      }
      self.handles = handles;
      return handles;
    });

    this.ready = this.runtime.runPromise(initEffect).catch((err) => {
      this.closed = true;
      const transportErr = err instanceof AcpTransportError ? err : undefined;
      this.notifyClosed(
        transportErr?.exitCode ?? null,
        (transportErr?.signal ?? null) as NodeJS.Signals | null,
      );
      throw err;
    });
    // Prevent unhandled rejection if caller disposes before sending a request.
    void this.ready.catch(() => undefined);
  }

  private handleDefaultServerRequest(
    method: string,
    params: Record<string, unknown>,
  ): Effect.Effect<unknown, AcpError> {
    if (method === "session/request_permission") {
      const options = Array.isArray(params.options)
        ? (params.options as Record<string, unknown>[])
        : [];
      const optionId = selectAllowAllPermissionOption(options);
      return Effect.succeed({
        outcome: optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" },
      });
    }
    return Effect.fail(AcpProtocolError.methodNotFound(method));
  }

  private handleTransportClosed(err?: AcpTransportError): void {
    this.closed = true;
    if (err?.stderr) {
      const tail = err.stderr.slice(-MAX_STDERR_TAIL_CHARS);
      if (tail.length > 0) {
        this.stderrTail = tail;
      }
    }
    this.notifyClosed(
      err?.exitCode ?? null,
      (err?.signal ?? null) as NodeJS.Signals | null,
    );
  }

  private notifyClosed(exitCode: number | null, signal: NodeJS.Signals | null): void {
    if (this.closeNotified) return;
    this.closeNotified = true;
    this.closeHandler?.({
      expected: this.disposed,
      exitCode,
      signal,
      stderrTail: this.getStderrTail(),
    });
  }

  private interruptTimerFiber(entry: TrackedPendingRequest): void {
    const fiber = entry.timerFiber;
    entry.timerFiber = null;
    if (fiber && !this.runtimeDisposed) {
      this.runtime.runFork(Fiber.interrupt(fiber).pipe(Effect.asVoid));
    }
  }

  private armTimer(entry: TrackedPendingRequest): void {
    this.interruptTimerFiber(entry);
    if (
      this.closed ||
      this.disposed ||
      this.runtimeDisposed ||
      entry.paused ||
      entry.timeoutMs === null ||
      entry.timeoutMs <= 0
    ) {
      return;
    }
    const timeoutMs = entry.timeoutMs;
    const kind = entry.resetOnActivity ? "inactivity" : "request";
    const timerEffect = Effect.sleep(Duration.millis(timeoutMs)).pipe(
      Effect.andThen(
        Effect.suspend(() => {
          const tail = this.getStderrTail();
          return Deferred.fail(
            entry.timeoutDeferred,
            new AcpRpcError(`ACP ${kind} timed out after ${timeoutMs}ms: ${entry.method}`, {
              code: "TIMEOUT",
              method: entry.method,
              ...(tail ? { stderrTail: tail } : {}),
            }),
          ).pipe(Effect.asVoid);
        }),
      ),
    );
    entry.timerFiber = this.runtime.runFork(timerEffect);
  }

  private touchActivity(): void {
    if (this.closed || this.activityPaused) return;
    for (const entry of this.pending.values()) {
      if (entry.resetOnActivity && !entry.paused) {
        this.armTimer(entry);
      }
    }
  }

  private mapError(err: unknown, method: string): AcpRpcError {
    if (err instanceof AcpRpcError) return err;
    const tail = this.getStderrTail();

    if (err instanceof AcpTransportError) {
      const effectiveTail = (err.stderr?.trim() || tail).slice(-MAX_STDERR_TAIL_CHARS);
      if (this.disposed) {
        return new AcpRpcError("ACP connection closed", {
          code: "CONNECTION_CLOSED",
          method,
          exitCode: err.exitCode ?? null,
          signal: (err.signal ?? null) as NodeJS.Signals | null,
          ...(effectiveTail ? { stderrTail: effectiveTail } : {}),
        });
      }
      const code: AcpRpcErrorCode =
        err.operation === "spawn" || err.operation === "process"
          ? "PROCESS_ERROR"
          : err.operation === "send" || err.operation === "encode"
            ? err.exitCode !== undefined || err.signal !== undefined
              ? "PROCESS_EXITED"
              : "WRITE_FAILED"
            : "PROCESS_EXITED";
      return new AcpRpcError(err.message, {
        code,
        method,
        exitCode: err.exitCode ?? null,
        signal: (err.signal ?? null) as NodeJS.Signals | null,
        ...(effectiveTail ? { stderrTail: effectiveTail } : {}),
      });
    }

    if (
      err instanceof AcpProtocolError ||
      err instanceof AcpAuthRequiredError ||
      err instanceof AcpCancelledError
    ) {
      if (this.disposed && err instanceof AcpCancelledError) {
        return new AcpRpcError("ACP connection closed", {
          code: "CONNECTION_CLOSED",
          method,
          ...(tail ? { stderrTail: tail } : {}),
        });
      }
      return new AcpRpcError(err.errorMessage, {
        code: "RPC_ERROR",
        method,
        rpcCode: err.code,
        ...(tail ? { stderrTail: tail } : {}),
      });
    }

    if (err instanceof AcpTimeoutError) {
      return new AcpRpcError(err.message, {
        code: "TIMEOUT",
        method,
        ...(tail ? { stderrTail: tail } : {}),
      });
    }

    return new AcpRpcError(err instanceof Error ? err.message : String(err), {
      code: this.disposed ? "CONNECTION_CLOSED" : "PROCESS_ERROR",
      method,
      ...(tail ? { stderrTail: tail } : {}),
    });
  }

  pauseActivityTimeouts(): void {
    this.activityPaused = true;
    for (const entry of this.pending.values()) {
      if (entry.resetOnActivity) {
        entry.paused = true;
        this.interruptTimerFiber(entry);
      }
    }
  }

  resumeActivityTimeouts(): void {
    this.activityPaused = false;
    if (this.closed) return;
    for (const entry of this.pending.values()) {
      if (entry.resetOnActivity && entry.paused) {
        entry.paused = false;
        this.armTimer(entry);
      }
    }
  }

  isAlive(): boolean {
    if (this.closed || this.disposed) return false;
    if (this.handles?.transport.getExitError?.()) return false;
    return true;
  }

  getPendingCount(): number {
    return this.pending.size;
  }

  getStderrTail(): string {
    return this.stderrTail.trim();
  }

  getNotificationStreamEffect(): Effect.Effect<Stream.Stream<JsonRpcNotification>, AcpRpcError> {
    return Effect.tryPromise({
      try: () => this.ready,
      catch: (err) => this.mapError(err, "notifications"),
    }).pipe(Effect.map((h) => h.rpc.notifications));
  }

  setCloseHandler(handler: ((info: AcpConnectionCloseInfo) => void) | null): void {
    this.closeHandler = handler;
  }

  setNotificationHandler(
    handler: ((method: string, params: Record<string, unknown>) => void) | null,
  ): void {
    this.notificationHandler = handler;
  }

  setServerRequestHandler(handler: AcpServerRequestHandler | null): void {
    this.serverRequestHandler = handler;
  }

  requestEffect(
    method: string,
    params: Record<string, unknown>,
    timeoutOrOptions: number | null | AcpRequestOptions = 15_000,
  ): Effect.Effect<Record<string, unknown>, AcpRpcError> {
    const opts: AcpRequestOptions =
      typeof timeoutOrOptions === "object" && timeoutOrOptions !== null
        ? timeoutOrOptions
        : { timeoutMs: timeoutOrOptions, resetOnActivity: false };
    const timeoutMs = opts.timeoutMs === undefined ? 15_000 : opts.timeoutMs;
    const resetOnActivity = Boolean(opts.resetOnActivity);

    const self = this;
    return Effect.gen(function* () {
      if (!self.isAlive()) {
        return yield* Effect.fail(
          new AcpRpcError("ACP process is not running", {
            code: "CONNECTION_CLOSED",
            method,
          }),
        );
      }

      const trackedId = self.nextTrackedId++;
      const timeoutDeferred = yield* Deferred.make<never, AcpRpcError>();
      const entry: TrackedPendingRequest = {
        method,
        timeoutMs,
        resetOnActivity,
        timeoutDeferred,
        timerFiber: null,
        paused: resetOnActivity && self.activityPaused,
      };
      self.pending.set(trackedId, entry);
      self.armTimer(entry);

      const readyAndRpc = Effect.gen(function* () {
        const handles = yield* Effect.tryPromise({
          try: () => self.ready,
          catch: (err) => self.mapError(err, method),
        });

        if (!self.isAlive()) {
          return yield* Effect.fail(
            new AcpRpcError("ACP process is not running", {
              code: "CONNECTION_CLOSED",
              method,
            }),
          );
        }

        return yield* handles.rpc
          .request(method, params, { timeoutMs: Number.POSITIVE_INFINITY })
          .pipe(Effect.mapError((err) => self.mapError(err, method)));
      });

      const raced = Effect.raceFirst(readyAndRpc, Deferred.await(timeoutDeferred));

      const rawResult = yield* raced.pipe(
        Effect.ensuring(
          Effect.sync(() => {
            self.pending.delete(trackedId);
            self.interruptTimerFiber(entry);
          }),
        ),
      );

      return (
        rawResult && typeof rawResult === "object" && !Array.isArray(rawResult)
          ? rawResult
          : {}
      ) as Record<string, unknown>;
    });
  }

  request(
    method: string,
    params: Record<string, unknown>,
    timeoutOrOptions: number | null | AcpRequestOptions = 15_000,
  ): Promise<Record<string, unknown>> {
    if (this.runtimeDisposed || !this.isAlive()) {
      return Promise.reject(
        new AcpRpcError("ACP process is not running", {
          code: "CONNECTION_CLOSED",
          method,
        }),
      );
    }
    return this.runtime.runPromiseExit(this.requestEffect(method, params, timeoutOrOptions)).then(
      (exit) => {
        if (Exit.isSuccess(exit)) {
          return exit.value;
        }
        throw this.mapError(Cause.squash(exit.cause), method);
      },
    );
  }

  notify(method: string, params: Record<string, unknown>): boolean {
    if (!this.isAlive() || this.runtimeDisposed) return false;
    if (this.handles) {
      this.runtime.runFork(this.handles.rpc.notify(method, params).pipe(Effect.ignore));
      return true;
    }
    void this.ready
      .then((h) => {
        if (!this.closed && !this.disposed && !this.runtimeDisposed) {
          this.runtime.runFork(h.rpc.notify(method, params).pipe(Effect.ignore));
        }
      })
      .catch(() => undefined);
    return true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.closed = true;

    const tail = this.getStderrTail();
    for (const entry of this.pending.values()) {
      this.interruptTimerFiber(entry);
      if (!this.runtimeDisposed) {
        this.runtime.runFork(
          Deferred.fail(
            entry.timeoutDeferred,
            new AcpRpcError("ACP connection closed", {
              code: "CONNECTION_CLOSED",
              method: entry.method,
              ...(tail ? { stderrTail: tail } : {}),
            }),
          ).pipe(Effect.asVoid),
        );
      }
    }
    this.pending.clear();

    const exitErr = this.handles?.transport.getExitError?.();
    this.notifyClosed(
      exitErr?.exitCode ?? null,
      (exitErr?.signal ?? null) as NodeJS.Signals | null,
    );

    const closeAll = async () => {
      try {
        const h = this.handles ?? (await this.ready.catch(() => null));
        if (h) {
          await this.runtime.runPromise(Scope.close(h.scope, Exit.void)).catch(() => undefined);
        }
      } finally {
        this.handles = null;
        if (!this.runtimeDisposed) {
          this.runtimeDisposed = true;
          await this.runtime.dispose().catch(() => undefined);
        }
      }
    };
    void closeAll();
  }
}
