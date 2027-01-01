/**
 * Bundled Psionic Code headless ACP worker entrypoint for OpenAgents Desktop.
 *
 * Dual-mode transport:
 *   1. Electron `utilityProcess.fork()` (`process.parentPort` present):
 *      Speaks ACP JSON-RPC 2.0 directly over `parentPort` structured-clone IPC
 *      with zero external binary downloads and all 8 Electron security fuses intact.
 *   2. Direct Node execution (`node dist/psionic-acp/index.mjs`):
 *      Falls back cleanly to newline-delimited JSON-RPC 2.0 over Node `stdin`/`stdout`
 *      via `runAcpServer` so local headless/Vitest verification runs the exact same bundle.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  AcpTransportError,
  type AcpTransport,
  type JsonRpcMessage,
  makeBatchRejectedErrorResponse,
  parseJsonRpcText,
  validateJsonRpcValue,
} from "@openagentsinc/effect-acp";
import { createPsionicAcpServer, runAcpServer } from "@openagentsinc/psionic-code/acp";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

export interface UtilityProcessMessageEvent {
  readonly data: unknown;
}

export interface UtilityProcessParentPort {
  on(event: "message", listener: (event: UtilityProcessMessageEvent) => void): unknown;
  once(event: "close", listener: () => void): unknown;
  removeListener(event: "message", listener: (event: UtilityProcessMessageEvent) => void): unknown;
  removeListener(event: "close", listener: () => void): unknown;
  postMessage(message: unknown): void;
  start?(): void;
}

export interface UtilityProcessServerAcpTransportOptions {
  readonly onClose?: (() => void) | undefined;
}

/**
 * Effect-scoped server-side `AcpTransport` backed by Electron's `process.parentPort`.
 */
export const makeUtilityProcessServerAcpTransport = (
  parentPort: UtilityProcessParentPort,
  options: UtilityProcessServerAcpTransportOptions = {},
): Effect.Effect<AcpTransport, never, Scope.Scope> =>
  Effect.gen(function* () {
    const incomingQueue = yield* Queue.unbounded<JsonRpcMessage, AcpTransportError | Cause.Done>();

    let runtimeDisposed = false;
    const runtime = yield* Effect.acquireRelease(
      Effect.sync(() => ManagedRuntime.make(Layer.empty)),
      (rt) =>
        Effect.suspend(() => {
          runtimeDisposed = true;
          return Effect.promise(() => rt.dispose().catch(() => undefined));
        }),
    );

    let closed = false;
    let queueTerminated = false;

    const endQueue = (): void => {
      if (queueTerminated) return;
      queueTerminated = true;
      if (!runtimeDisposed) {
        runtime.runSync(Queue.end(incomingQueue));
      }
    };

    const postErrorResponse = (code: number, message: string): void => {
      if (closed) return;
      try {
        parentPort.postMessage({
          jsonrpc: "2.0",
          id: null,
          error: { code, message },
        });
      } catch {
        // Parent port already closed.
      }
    };

    const onMessage = (event: UtilityProcessMessageEvent): void => {
      if (closed || queueTerminated) return;
      const payload =
        event && typeof event === "object" && "data" in event ? event.data : (event as unknown);
      const parsed =
        typeof payload === "string" ? parseJsonRpcText(payload) : validateJsonRpcValue(payload);

      if (parsed.kind === "message") {
        if (!runtimeDisposed) {
          runtime.runSync(Queue.offer(incomingQueue, parsed.message));
        }
        return;
      }
      if (parsed.kind === "batch") {
        if (!closed) {
          try {
            parentPort.postMessage(makeBatchRejectedErrorResponse());
          } catch {
            // Parent port already closed.
          }
        }
        return;
      }
      postErrorResponse(parsed.kind === "parse_error" ? -32700 : -32600, parsed.reason);
    };

    const onClose = (): void => {
      if (closed) return;
      closed = true;
      parentPort.removeListener("message", onMessage);
      endQueue();
      options.onClose?.();
    };

    parentPort.on("message", onMessage);
    parentPort.once("close", onClose);
    parentPort.start?.();

    const close: Effect.Effect<void> = Effect.sync(() => {
      if (closed) return;
      closed = true;
      parentPort.removeListener("message", onMessage);
      parentPort.removeListener("close", onClose);
      endQueue();
    });

    yield* Effect.addFinalizer(() => close);

    const send = (message: JsonRpcMessage): Effect.Effect<void, AcpTransportError> =>
      Effect.suspend(() => {
        if (closed) {
          return Effect.fail(
            new AcpTransportError({
              transport: "stdio",
              operation: "send",
              detail: "Cannot send ACP message on closed utilityProcess server transport",
            }),
          );
        }
        try {
          parentPort.postMessage(message);
          return Effect.void;
        } catch (cause) {
          return Effect.fail(
            new AcpTransportError({
              transport: "stdio",
              operation: "send",
              detail: "Failed to post ACP JSON-RPC message to utilityProcess parentPort",
              cause,
            }),
          );
        }
      });

    return {
      kind: "stdio",
      send,
      incoming: Stream.fromQueue(incomingQueue),
      close,
    };
  });

export interface BundledPsionicWorkerConfig {
  readonly cwd: string;
  readonly permissionMode:
    | "auto"
    | "ask"
    | "manual"
    | "acceptEdits"
    | "dontAsk"
    | "plan"
    | "bypassPermissions";
  readonly bundledBinDir?: string | undefined;
}

const VALID_PERMISSION_MODES = new Set<BundledPsionicWorkerConfig["permissionMode"]>([
  "auto",
  "ask",
  "manual",
  "acceptEdits",
  "dontAsk",
  "plan",
  "bypassPermissions",
]);

export function parseWorkerConfig(
  argv: readonly string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
): BundledPsionicWorkerConfig {
  let cwd = env.OA_PSIONIC_WORKER_CWD?.trim() || process.cwd();
  let rawPermissionMode = env.OA_PSIONIC_PERMISSION_MODE?.trim() || "bypassPermissions";
  let bundledBinDir = env.OA_PSIONIC_BUNDLED_BIN_DIR?.trim() || undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--cwd" && argv[i + 1]) {
      cwd = argv[i + 1]!;
      i += 1;
    } else if (arg?.startsWith("--cwd=")) {
      cwd = arg.slice("--cwd=".length);
    } else if (arg === "--permission-mode" && argv[i + 1]) {
      rawPermissionMode = argv[i + 1]!;
      i += 1;
    } else if (arg?.startsWith("--permission-mode=")) {
      rawPermissionMode = arg.slice("--permission-mode=".length);
    } else if (arg === "--bundled-bin-dir" && argv[i + 1]) {
      bundledBinDir = argv[i + 1]!;
      i += 1;
    } else if (arg?.startsWith("--bundled-bin-dir=")) {
      bundledBinDir = arg.slice("--bundled-bin-dir=".length);
    }
  }

  const permissionMode = VALID_PERMISSION_MODES.has(
    rawPermissionMode as BundledPsionicWorkerConfig["permissionMode"],
  )
    ? (rawPermissionMode as BundledPsionicWorkerConfig["permissionMode"])
    : "bypassPermissions";

  return {
    cwd,
    permissionMode,
    bundledBinDir,
  };
}

export async function runBundledPsionicAcpWorker(
  options?: Partial<BundledPsionicWorkerConfig>,
): Promise<number> {
  // Never spawn interactive macOS `/usr/bin/security` Keychain prompts from the
  // bundled Electron ACP worker; encrypted `0600` AES-256-GCM file custody is used instead.
  if (process.env.OA_WALLET_DISABLE_KEYCHAIN === undefined) {
    process.env.OA_WALLET_DISABLE_KEYCHAIN = "1";
  }

  const parsed = parseWorkerConfig();
  const cwd = options?.cwd ?? parsed.cwd;
  const permissionMode = options?.permissionMode ?? parsed.permissionMode;
  const bundledBinDir = options?.bundledBinDir ?? parsed.bundledBinDir;

  if (bundledBinDir && !process.env.OA_PSIONIC_BUNDLED_BIN_DIR) {
    process.env.OA_PSIONIC_BUNDLED_BIN_DIR = bundledBinDir;
  }

  const parentPort = (
    process as NodeJS.Process & { readonly parentPort?: UtilityProcessParentPort | undefined }
  ).parentPort;

  if (parentPort) {
    return Effect.runPromiseWith(Context.empty())(
      Effect.scoped(
        Effect.gen(function* () {
          const done = yield* Deferred.make<number>();
          const signalDone = (): void => {
            Deferred.doneUnsafe(done, Exit.succeed(0));
          };

          const transport = yield* makeUtilityProcessServerAcpTransport(parentPort, {
            onClose: signalDone,
          });

          const server = yield* createPsionicAcpServer(transport, {
            cwd,
            permissionMode,
            onTransportClosed: signalDone,
          });

          process.once("SIGINT", signalDone);
          process.once("SIGTERM", signalDone);
          process.once("disconnect", signalDone);

          return yield* Deferred.await(done).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                process.removeListener("SIGINT", signalDone);
                process.removeListener("SIGTERM", signalDone);
                process.removeListener("disconnect", signalDone);
              }).pipe(Effect.andThen(server.close.pipe(Effect.ignore))),
            ),
          );
        }),
      ),
    );
  }

  return runAcpServer({
    cwd,
    permissionMode,
  });
}

function isDirectWorkerExecution(): boolean {
  if (typeof process === "undefined") return false;
  const parentPort = (process as NodeJS.Process & { readonly parentPort?: unknown }).parentPort;
  if (parentPort) return true;
  const entryArg = process.argv[1];
  if (!entryArg) return false;
  try {
    return fs.realpathSync(entryArg) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectWorkerExecution()) {
  runBundledPsionicAcpWorker()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      const msg = err instanceof Error ? err.stack ?? err.message : String(err);
      process.stderr.write(`[psionic-acp-worker] fatal: ${msg}\n`);
      process.exitCode = 1;
    });
}
