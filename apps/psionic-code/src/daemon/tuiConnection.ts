/**
 * `tuiConnection.ts` — Dedicated TUI connection & `ServerConnection.resolve` bridge
 * (`Wave 4A` / `#14808`), isolated from `src/tui/chatApp.ts` so concurrent TUI controller
 * work merges with zero conflicts.
 */
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Scope from "effect/Scope"
import {
  ServerConnection,
  makeSharedEvents,
  type PsionicClientShape,
  type ResolvedConnectionMode,
  type SharedEventsHandle
} from "@openagentsinc/agent/client/index.ts"
import type { SessionSummaryInfo } from "@openagentsinc/agent/protocol/index.ts"
import { waitForStdinClose } from "@openagentsinc/agent/server/index.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"
import { getDaemonStateFilePath, resolveDefaultDaemonDir } from "./server.ts"
import { makeChatSessionDriver, type ChatSessionDriverOptions } from "./sessionDriver.ts"

export interface ResolveTuiConnectionOptions extends ChatSessionDriverOptions {
  readonly server?: string | boolean | undefined
  readonly token?: string | undefined
  readonly standalone?: boolean | undefined
  readonly autostart?: boolean | undefined
  readonly daemonDir?: string | undefined
  readonly daemonPort?: number | undefined
  readonly directory?: string | undefined
  readonly onParentStdinClosed?: (() => void) | undefined
}

export interface TuiServerBridge {
  readonly mode: ResolvedConnectionMode
  readonly url: string
  readonly inProcess: boolean
  readonly standalone: boolean
  readonly client: PsionicClientShape
  readonly sharedEvents: SharedEventsHandle
  readonly ensureSession: (input?: {
    readonly sessionID?: string | undefined
    readonly cwd?: string | undefined
    readonly model?: string | undefined
    readonly permissionMode?: string | undefined
  }) => Promise<SessionSummaryInfo>
  readonly close: () => Promise<void>
}

export async function resolveTuiServerConnection(
  options: ResolveTuiConnectionOptions = {}
): Promise<TuiServerBridge> {
  const scope = Effect.runSync(Scope.make())
  try {
    const serverUrl = typeof options.server === "string" ? options.server : undefined
    const autostart =
      options.autostart ??
      (options.standalone === true
        ? false
        : options.server === true
          ? true
          : false)
    const serviceFile = getDaemonStateFilePath(options.daemonDir ?? resolveDefaultDaemonDir())
    const driver = makeChatSessionDriver(options)

    const resolved = await Effect.runPromise(
      ServerConnection.resolve({
        server: serverUrl,
        token: options.token,
        standalone: options.standalone,
        autostart,
        mismatch: "replace",
        strictLoopback: true,
        version: PSIONIC_CODE_VERSION,
        directory: options.directory ?? process.cwd(),
        serviceFile,
        serverOptions: {
          port: options.daemonPort ?? 0,
          driver
        }
      }).pipe(Scope.provide(scope))
    )

    const sharedEvents = await Effect.runPromise(
      makeSharedEvents(resolved.client).pipe(Scope.provide(scope))
    )

    if (options.standalone === true && process.stdin.isTTY !== true && options.onParentStdinClosed) {
      Effect.runFork(
        waitForStdinClose().pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              options.onParentStdinClosed?.()
            })
          ),
          Scope.provide(scope)
        )
      )
    }

    return createTuiServerBridge(resolved, sharedEvents, scope)
  } catch (err) {
    await Effect.runPromise(Scope.close(scope, Exit.void).pipe(Effect.ignore))
    throw err
  }
}

export function createTuiServerBridge(
  resolved: {
    readonly mode: ResolvedConnectionMode
    readonly url: string
    readonly inProcess: boolean
    readonly standalone: boolean
    readonly client: PsionicClientShape
  },
  sharedEvents: SharedEventsHandle,
  scope: Scope.Closeable
): TuiServerBridge {
  let closed = false
  return {
    mode: resolved.mode,
    url: resolved.url,
    inProcess: resolved.inProcess,
    standalone: resolved.standalone,
    client: resolved.client,
    sharedEvents,
    ensureSession: async (input = {}) =>
      Effect.runPromise(
        resolved.client.createSession({
          sessionID: input.sessionID,
          cwd: input.cwd,
          model: input.model,
          permissionMode: input.permissionMode
        })
      ),
    close: async () => {
      if (closed) return
      closed = true
      await Effect.runPromise(Scope.close(scope, Exit.void).pipe(Effect.ignore))
    }
  }
}
