/**
 * Effect-scoped Electron `utilityProcess.fork()` client `AcpTransport`.
 *
 * Launches the bundled Psionic Code ACP ESM worker inside Electron's Node 22
 * utility process while preserving all 8 Electron V1 security fuses
 * (`RunAsNode: false`, `OnlyLoadAppFromAsar: true`, etc.):
 *   - Sends/receives JSON-RPC 2.0 messages via `child.postMessage` / `child.on("message")`.
 *   - Drains child `stdout` and `stderr` into a bounded ring + `onStderr` callback
 *     to prevent pipe deadlocks and keep crash diagnostics intact.
 *   - Tears down gracefully on Effect `Scope` close (`child.kill()` with grace period)
 *     and surfaces unexpected exits via `getExitError` / `awaitExitError` + incoming stream failure.
 */
import {
  AcpTransportError,
  type AcpTransport,
  type JsonRpcMessage,
  makeBatchRejectedErrorResponse,
  parseJsonRpcText,
  validateJsonRpcValue,
} from "@openagentsinc/effect-acp";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

export const DEFAULT_UTILITY_MAX_STDERR_BYTES = 64 * 1024;
export const DEFAULT_UTILITY_GRACEFUL_SHUTDOWN_MS = 2_000;

export interface UtilityProcessForkOptions {
  readonly cwd?: string | undefined;
  readonly env?: Record<string, string | undefined> | undefined;
  readonly stdio?: "pipe" | "ignore" | "inherit" | readonly ("pipe" | "ignore" | "inherit")[];
  readonly serviceName?: string | undefined;
}

export interface UtilityProcessLike {
  readonly pid?: number | undefined;
  readonly stdout: NodeJS.ReadableStream | null;
  readonly stderr: NodeJS.ReadableStream | null;
  postMessage(message: unknown): void;
  kill(): boolean;
  on(event: "message", listener: (message: unknown) => void): unknown;
  on(event: "exit", listener: (code: number) => void): unknown;
  on(event: "error", listener: (type: string, location: string, report: string) => void): unknown;
  once(event: "exit", listener: (code: number) => void): unknown;
  removeListener(event: "message", listener: (message: unknown) => void): unknown;
  removeListener(event: "exit", listener: (code: number) => void): unknown;
  removeListener(
    event: "error",
    listener: (type: string, location: string, report: string) => void,
  ): unknown;
}

export type UtilityProcessForkFn = (
  modulePath: string,
  args?: string[],
  options?: UtilityProcessForkOptions,
) => UtilityProcessLike;

export interface AcpUtilityProcessTransportOptions {
  readonly modulePath: string;
  readonly args?: readonly string[] | undefined;
  readonly cwd?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly exactEnv?: boolean | undefined;
  readonly serviceName?: string | undefined;
  readonly maxStderrBytes?: number | undefined;
  readonly gracefulShutdownMs?: number | undefined;
  readonly onStderr?: ((chunk: string) => void) | undefined;
  /** Optional fork override for deterministic unit testing without Electron. */
  readonly fork?: UtilityProcessForkFn | undefined;
}

export interface AcpUtilityProcessTransport extends AcpTransport {
  readonly transportType: "utility-process";
  readonly pid: number | undefined;
  readonly getStderr: () => string;
}

const createBoundedOutputRing = (maxBytes: number) => {
  let chunks: Buffer[] = [];
  let totalBytes = 0;

  return {
    push: (chunk: Buffer): void => {
      if (maxBytes <= 0 || chunk.byteLength === 0) return;
      if (chunk.byteLength >= maxBytes) {
        chunks = [chunk.subarray(chunk.byteLength - maxBytes)];
        totalBytes = maxBytes;
        return;
      }
      chunks.push(chunk);
      totalBytes += chunk.byteLength;
      while (totalBytes > maxBytes && chunks.length > 0) {
        const overflow = totalBytes - maxBytes;
        const head = chunks[0]!;
        if (head.byteLength <= overflow) {
          chunks.shift();
          totalBytes -= head.byteLength;
        } else {
          chunks[0] = head.subarray(overflow);
          totalBytes -= overflow;
        }
      }
    },
    read: (): string => (chunks.length === 0 ? "" : Buffer.concat(chunks).toString("utf8")),
  };
};

let cachedElectronFork: UtilityProcessForkFn | null | undefined;

/**
 * Resolves `electron.utilityProcess.fork` when running inside an Electron main process.
 * Returns `null` in plain Node / Vitest so callers can fall back cleanly to stdio Node spawn.
 */
export async function resolveElectronUtilityProcessFork(): Promise<UtilityProcessForkFn | null> {
  if (cachedElectronFork !== undefined) {
    return cachedElectronFork;
  }
  if (!process.versions?.electron) {
    cachedElectronFork = null;
    return null;
  }
  try {
    const electronMod = (await import("electron")) as {
      readonly utilityProcess?: { readonly fork?: UtilityProcessForkFn };
      readonly default?: { readonly utilityProcess?: { readonly fork?: UtilityProcessForkFn } };
    };
    const up = electronMod.utilityProcess ?? electronMod.default?.utilityProcess;
    if (up && typeof up.fork === "function") {
      cachedElectronFork = up.fork.bind(up);
      return cachedElectronFork;
    }
  } catch {
    // Electron runtime unavailable.
  }
  cachedElectronFork = null;
  return null;
}

const waitForUtilityExit = (
  child: UtilityProcessLike,
  graceMs: number,
  isExited: () => boolean,
): Effect.Effect<void> =>
  Effect.suspend(() => {
    if (isExited()) return Effect.void;
    return Effect.callback<void>((resume) => {
      const onExit = () => resume(Effect.void);
      child.once("exit", onExit);
      return Effect.sync(() => {
        child.removeListener("exit", onExit);
      });
    }).pipe(Effect.timeoutOption(Duration.millis(Math.max(20, graceMs))), Effect.asVoid);
  });

export const makeAcpUtilityProcessTransport = (
  options: AcpUtilityProcessTransportOptions,
): Effect.Effect<AcpUtilityProcessTransport, AcpTransportError, Scope.Scope> =>
  Effect.gen(function* () {
    const maxStderrBytes = options.maxStderrBytes ?? DEFAULT_UTILITY_MAX_STDERR_BYTES;
    const gracefulShutdownMs = options.gracefulShutdownMs ?? DEFAULT_UTILITY_GRACEFUL_SHUTDOWN_MS;
    const outputRing = createBoundedOutputRing(maxStderrBytes);
    const incomingQueue = yield* Queue.unbounded<JsonRpcMessage, AcpTransportError | Cause.Done>();

    let runtimeDisposed = false;
    const transportRuntime = yield* Effect.acquireRelease(
      Effect.sync(() => ManagedRuntime.make(Layer.empty)),
      (rt) =>
        Effect.suspend(() => {
          runtimeDisposed = true;
          return Effect.promise(() => rt.dispose().catch(() => undefined));
        }),
    );

    const forkFn =
      options.fork ??
      (yield* Effect.tryPromise({
        try: () => resolveElectronUtilityProcessFork(),
        catch: (cause) =>
          new AcpTransportError({
            transport: "stdio",
            operation: "spawn",
            detail: "Failed to load Electron utilityProcess module",
            cause,
          }),
      }));

    if (!forkFn) {
      return yield* Effect.fail(
        new AcpTransportError({
          transport: "stdio",
          operation: "spawn",
          detail: "Electron utilityProcess.fork is unavailable in this runtime",
        }),
      );
    }

    const childEnv: Record<string, string | undefined> = options.env
      ? options.exactEnv
        ? { ...options.env }
        : { ...process.env, ...options.env }
      : { ...process.env };

    let closed = false;
    let exited = false;
    let queueTerminated = false;
    let lastExitError: AcpTransportError | undefined;
    let closeWaiters: Array<() => void> = [];

    const buildExitError = (code: number): AcpTransportError =>
      new AcpTransportError({
        transport: "stdio",
        operation: "exit",
        detail:
          code === 0
            ? "ACP utilityProcess exited"
            : "ACP utilityProcess exited unexpectedly",
        exitCode: code,
        signal: null,
        stderr: outputRing.read(),
      });

    const getExitError = (): AcpTransportError | undefined => {
      if (closed) return undefined;
      if (lastExitError) {
        const latestStderr = outputRing.read();
        return latestStderr !== (lastExitError.stderr ?? "")
          ? new AcpTransportError({
              transport: "stdio",
              operation: "exit",
              detail: lastExitError.detail,
              exitCode: lastExitError.exitCode,
              signal: lastExitError.signal,
              stderr: latestStderr,
              cause: lastExitError.cause,
            })
          : lastExitError;
      }
      return undefined;
    };

    const awaitExitError = (graceMs = 250): Effect.Effect<AcpTransportError | undefined> =>
      Effect.suspend(() => {
        const immediate = getExitError();
        if (immediate) return Effect.succeed(immediate);
        if (closed) return Effect.succeed(undefined);
        return Effect.callback<void>((resume) => {
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            closeWaiters = closeWaiters.filter((w) => w !== finish);
            resume(Effect.void);
          };
          closeWaiters.push(finish);
          return Effect.sync(() => {
            settled = true;
            closeWaiters = closeWaiters.filter((w) => w !== finish);
          });
        }).pipe(
          Effect.timeoutOption(Duration.millis(Math.max(1, graceMs))),
          Effect.map(() => getExitError()),
        );
      });

    const failQueue = (error: AcpTransportError): void => {
      if (queueTerminated) return;
      queueTerminated = true;
      if (!runtimeDisposed) {
        transportRuntime.runSync(Queue.failCause(incomingQueue, Cause.fail(error)));
      }
    };

    const endQueue = (): void => {
      if (queueTerminated) return;
      queueTerminated = true;
      if (!runtimeDisposed) {
        transportRuntime.runSync(Queue.end(incomingQueue));
      }
    };

    const pipeOutput = (chunk: Buffer | string): void => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      outputRing.push(buf);
      if (options.onStderr) {
        try {
          options.onStderr(buf.toString("utf8"));
        } catch {
          // Isolate stderr listener errors.
        }
      }
    };

    let closeImpl: Effect.Effect<void> = Effect.void;

    const child = yield* Effect.acquireRelease(
      Effect.try({
        try: () =>
          forkFn(options.modulePath, [...(options.args ?? [])], {
            cwd: options.cwd,
            env: childEnv,
            stdio: "pipe",
            serviceName: options.serviceName ?? "Psionic Code",
          }),
        catch: (cause) =>
          new AcpTransportError({
            transport: "stdio",
            operation: "spawn",
            detail: `Failed to fork ACP utilityProcess '${options.modulePath}'`,
            cause,
          }),
      }),
      () => Effect.suspend(() => closeImpl),
    );

    const onStdoutData = (chunk: Buffer | string): void => {
      pipeOutput(chunk);
    };
    const onStderrData = (chunk: Buffer | string): void => {
      pipeOutput(chunk);
    };

    child.stdout?.on("data", onStdoutData);
    child.stderr?.on("data", onStderrData);

    const onMessage = (rawMessage: unknown): void => {
      if (queueTerminated || closed) return;
      const parsed =
        typeof rawMessage === "string"
          ? parseJsonRpcText(rawMessage)
          : validateJsonRpcValue(rawMessage);

      if (parsed.kind === "message") {
        if (!runtimeDisposed) {
          transportRuntime.runSync(Queue.offer(incomingQueue, parsed.message));
        }
        return;
      }

      if (parsed.kind === "batch") {
        if (!closed && !exited) {
          try {
            child.postMessage(makeBatchRejectedErrorResponse());
          } catch {
            // ignore
          }
        }
        failQueue(
          new AcpTransportError({
            transport: "stdio",
            operation: "read",
            detail: "Received disallowed JSON-RPC batch array on ACP utilityProcess channel",
            stderr: outputRing.read(),
          }),
        );
        return;
      }

      failQueue(
        new AcpTransportError({
          transport: "stdio",
          operation: "read",
          detail: `Malformed JSON-RPC message on ACP utilityProcess channel: ${parsed.reason}`,
          stderr: outputRing.read(),
          cause: parsed.kind === "parse_error" ? parsed.cause : undefined,
        }),
      );
    };

    const onError = (type: string, location: string, report: string): void => {
      const detailText = `${type} at ${location}${report ? `: ${report.slice(0, 512)}` : ""}`;
      pipeOutput(`[utilityProcess error] ${detailText}\n`);
      failQueue(
        new AcpTransportError({
          transport: "stdio",
          operation: "process",
          detail: `ACP utilityProcess fatal error: ${detailText}`,
          stderr: outputRing.read(),
        }),
      );
    };

    const onExit = (code: number): void => {
      exited = true;
      if (!closed) {
        lastExitError = buildExitError(code);
      }
      const waiters = closeWaiters.splice(0);
      for (const waiter of waiters) {
        waiter();
      }
      if (closed || code === 0) {
        endQueue();
        return;
      }
      failQueue(lastExitError!);
    };

    child.on("message", onMessage);
    child.on("error", onError);
    child.on("exit", onExit);

    const close: Effect.Effect<void> = Effect.suspend(() => {
      if (closed) return Effect.void;
      closed = true;
      const waiters = closeWaiters.splice(0);
      for (const waiter of waiters) {
        waiter();
      }
      child.removeListener("message", onMessage);
      child.removeListener("error", onError);
      child.stdout?.removeListener("data", onStdoutData);
      child.stderr?.removeListener("data", onStderrData);

      return Effect.gen(function* () {
        if (!exited) {
          yield* Effect.sync(() => {
            try {
              child.kill();
            } catch {
              // ignore already-exited child
            }
          });
          yield* waitForUtilityExit(child, gracefulShutdownMs, () => exited);
        }
        child.removeListener("exit", onExit);
      }).pipe(
        Effect.ensuring(
          Effect.suspend(() => {
            if (queueTerminated) return Effect.void;
            queueTerminated = true;
            return Queue.end(incomingQueue).pipe(Effect.asVoid);
          }),
        ),
      );
    });
    closeImpl = close;

    const send = (message: JsonRpcMessage): Effect.Effect<void, AcpTransportError> =>
      Effect.suspend(() => {
        if (closed) {
          return Effect.fail(
            new AcpTransportError({
              transport: "stdio",
              operation: "send",
              detail: "Cannot post message to closed ACP utilityProcess",
              stderr: outputRing.read(),
            }),
          );
        }
        if (exited) {
          return Effect.fail(
            getExitError() ??
              new AcpTransportError({
                transport: "stdio",
                operation: "send",
                detail: "Cannot post message to exited ACP utilityProcess",
                stderr: outputRing.read(),
              }),
          );
        }
        try {
          child.postMessage(message);
          return Effect.void;
        } catch (cause) {
          return awaitExitError(250).pipe(
            Effect.flatMap((exitErr) =>
              Effect.fail(
                exitErr ??
                  new AcpTransportError({
                    transport: "stdio",
                    operation: "send",
                    detail: "Failed to post JSON-RPC message to ACP utilityProcess",
                    stderr: outputRing.read(),
                    cause,
                  }),
              ),
            ),
          );
        }
      });

    return {
      kind: "stdio",
      transportType: "utility-process",
      pid: child.pid,
      send,
      incoming: Stream.fromQueue(incomingQueue),
      close,
      getStderr: () => outputRing.read(),
      getExitError,
      awaitExitError,
    };
  });
