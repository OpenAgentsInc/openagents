/**
 * TUI `ServerConnection.resolve` + `makeSharedEvents` bridge (`src/server/tuiConnection.ts`),
 * defaulting to shared `~/.openagents/psionic-code/service.json` with forward-only semver
 * eviction (`mismatch: "evict-older"`) and `--standalone` `stdin`-EOF lease.
 */
import * as Context from "effect/Context"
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
import type { SessionSummaryInfo } from "@openagentsinc/agent/protocol/session.ts"
import type { ServerFetchHandle } from "@openagentsinc/agent/server/fetch.ts"
import { waitForStdinClose } from "@openagentsinc/agent/server/standaloneLease.ts"
import { stopManagedDragoonServer } from "@openagentsinc/agent/sidecars/dragoonStack.ts"
import {
  inspectLiveS2RuntimeOnLoopback,
  isLocalRuntimeStoppedByUserFence,
  releaseHeavyMetalLockHolderInfo
} from "@openagentsinc/agent/sidecars/localModelQuickstartHelpers.ts"
import { stopManagedZealotGateServer } from "@openagentsinc/agent/sidecars/zeratulZealotStack.ts"
import { cloudCapabilities } from "#capabilities/cloud"
import {
  getSharedHostMemoryGuard,
  makeHostMemoryGuardScoped
} from "../runtime/hostMemoryGuard.ts"
import { stopLocalPsionicServerOnPort } from "../runtime/localPsionicProcessControl.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"
import { getDaemonStateFilePath, resolveDefaultDaemonDir } from "./server.ts"
import {
  ensureDaemonZeratulStack,
  makeChatSessionDriver,
  type ChatSessionDriverOptions
} from "./sessionDriver.ts"

const runBoundary = Effect.runPromiseWith(Context.empty())

export interface ResolveTuiConnectionOptions extends ChatSessionDriverOptions {
  readonly server?: string | boolean | undefined
  readonly token?: string | undefined
  readonly standalone?: boolean | undefined
  readonly autostart?: boolean | undefined
  readonly mismatch?: "evict-older" | "replace" | "ignore" | "error" | undefined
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
  readonly getRawSession?: ((sessionID: string) => unknown) | undefined
  readonly ensureSession: (input?: {
    readonly sessionID?: string | undefined
    readonly cwd?: string | undefined
    readonly model?: string | undefined
    readonly provider?: string | undefined
    readonly baseUrl?: string | undefined
    readonly protocol?: string | undefined
    readonly executionStrategy?: "kv-append" | "zeratul-crafted" | undefined
    readonly contextLimit?: number | undefined
    readonly systemPrompt?: string | undefined
    readonly permissionMode?: string | undefined
    readonly reasoningEffort?: string | undefined
  }) => Promise<SessionSummaryInfo>
  readonly close: () => Promise<void>
}

export async function resolveTuiServerConnection(
  options: ResolveTuiConnectionOptions = {}
): Promise<TuiServerBridge> {
  return runBoundary(
    Effect.gen(function* () {
      const scope = yield* Scope.make()
      const serverUrl = typeof options.server === "string" ? options.server : undefined
      const autostart =
        options.autostart ??
        (options.standalone === true || serverUrl !== undefined ? false : true)
      const serviceFile = getDaemonStateFilePath(options.daemonDir ?? resolveDefaultDaemonDir())
      const driver = makeChatSessionDriver({
        ...options,
        defaultSessionOptions: {
          headless: false,
          ...options.defaultSessionOptions
        }
      })

      let startedAuthService: ServerFetchHandle["authService"] | undefined
      let startedSetupService: ServerFetchHandle["setupService"] | undefined
      const setupAuthAdapter = cloudCapabilities.createSetupAuthControlAdapter({
        ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
        ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
        onAttemptUpdated: (attempt) =>
          startedAuthService ? startedAuthService.notifyAttemptTransition(attempt) : Effect.void,
        onAuthMutated: () =>
          startedSetupService
            ? startedSetupService.emitSetupUpdated().pipe(Effect.asVoid, Effect.ignore)
            : Effect.void
      })
      if (setupAuthAdapter) {
        yield* Scope.addFinalizer(scope, setupAuthAdapter.disposeAttemptsEffect().pipe(Effect.ignore))
      }

      const resolved = yield* ServerConnection.resolve({
        server: serverUrl,
        token: options.token,
        standalone: options.standalone,
        autostart,
        mismatch: options.mismatch ?? "evict-older",
        strictLoopback: true,
        version: PSIONIC_CODE_VERSION,
        directory: options.directory ?? process.cwd(),
        serviceFile,
        serverOptions: {
          port: options.daemonPort ?? 0,
          driver,
          ...(setupAuthAdapter ? { setupAuthAdapter } : {}),
          localModelsOptions: {
            ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
            inspectS2RuntimeFn: async () =>
              inspectLiveS2RuntimeOnLoopback({
                port: 8093,
                probeHttp: options.fetchImpl === undefined
              }),
            ejectS2Fn: async () => {
              await stopLocalPsionicServerOnPort(8093, options.homeDir)
            },
            stopStackFn: async () => {
              await stopLocalPsionicServerOnPort(8093, options.homeDir)
              await stopManagedZealotGateServer()
              await stopManagedDragoonServer()
            },
            bootStackFn: async () => {
              if (isLocalRuntimeStoppedByUserFence(options.homeDir)) return
              await ensureDaemonZeratulStack({
                homeDir: options.homeDir,
                mode: options.mode,
                action: "check"
              })
            },
            resolveContentionFn: async (holderPid) => {
              await releaseHeavyMetalLockHolderInfo(holderPid)
            }
          }
        }
      }).pipe(
        Scope.provide(scope),
        Effect.onError(() => Scope.close(scope, Exit.void).pipe(Effect.ignore))
      )
      if ("fetchHandle" in resolved && resolved.fetchHandle !== undefined) {
        startedAuthService = resolved.fetchHandle.authService
        startedSetupService = resolved.fetchHandle.setupService
      } else if ("startedProcess" in resolved && resolved.startedProcess !== undefined) {
        startedAuthService = resolved.startedProcess.handle.authService
        startedSetupService = resolved.startedProcess.handle.setupService
      }

      const sharedEvents = yield* makeSharedEvents(resolved.client).pipe(
        Scope.provide(scope),
        Effect.onError(() => Scope.close(scope, Exit.void).pipe(Effect.ignore))
      )

      if (options.standalone === true && process.stdin.isTTY !== true && options.onParentStdinClosed) {
        yield* Effect.forkIn(
          waitForStdinClose().pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                options.onParentStdinClosed?.()
              })
            )
          ),
          scope
        )
      }

      if (resolved.inProcess && !getSharedHostMemoryGuard()) {
        yield* makeHostMemoryGuardScoped({
          homeDir: options.homeDir,
          bindGlobalPolicies: true
        }).pipe(Scope.provide(scope))
      }

      const getRawSession =
        "fetchHandle" in resolved && resolved.fetchHandle !== undefined
          ? (sessionID: string) => resolved.fetchHandle!.host.getRawSession(sessionID)
          : undefined

      return createTuiServerBridge(resolved, sharedEvents, scope, getRawSession)
    })
  )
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
  scope: Scope.Closeable,
  getRawSession?: ((sessionID: string) => unknown) | undefined
): TuiServerBridge {
  let closed = false
  return {
    mode: resolved.mode,
    url: resolved.url,
    inProcess: resolved.inProcess,
    standalone: resolved.standalone,
    client: resolved.client,
    sharedEvents,
    ...(getRawSession !== undefined ? { getRawSession } : {}),
    ensureSession: (input = {}) =>
      runBoundary(
        resolved.client.createSession({
          sessionID: input.sessionID,
          cwd: input.cwd,
          model: input.model,
          provider: input.provider,
          baseUrl: input.baseUrl,
          protocol: input.protocol,
          executionStrategy: input.executionStrategy,
          contextLimit: input.contextLimit,
          systemPrompt: input.systemPrompt,
          permissionMode: input.permissionMode,
          reasoningEffort: input.reasoningEffort,
          headless: false
        })
      ),
    close: async () => {
      if (closed) return
      closed = true
      await runBoundary(Scope.close(scope, Exit.void).pipe(Effect.ignore))
    }
  }
}

export async function bootLocalPsionicModelForTui(
  spec: {
    readonly id: string
    readonly label: string
    readonly port: number
    readonly kind: string
  },
  options?: { readonly onProgress?: ((msg: string) => void) | undefined }
): Promise<{
  readonly provider: string
  readonly baseUrl: string
  readonly model: string
  readonly contextWindowTokens?: number | undefined
}> {
  const { discoverInstalledLocalPsionicModels, ensureLocalPsionicServer, localPsionicProviderName, probePsionicServerProps } =
    await import("../chat/localPsionic.ts")
  const matched =
    discoverInstalledLocalPsionicModels().find((s) => s.id === spec.id || s.port === spec.port)
  if (!matched) {
    throw new Error(`Local Psionic model '${spec.id}' is not installed.`)
  }
  const baseUrl = await ensureLocalPsionicServer(matched, { onProgress: options?.onProgress })
  const bootedProps = await probePsionicServerProps(matched.port)
  return {
    provider: localPsionicProviderName(matched.kind),
    baseUrl,
    model: matched.id,
    ...(bootedProps?.contextWindowTokens !== undefined
      ? { contextWindowTokens: bootedProps.contextWindowTokens }
      : {})
  }
}

export async function ensureLocalPsionicPortForTui(
  port: number,
  options?: { readonly onProgress?: ((msg: string) => void) | undefined }
): Promise<
  | {
      readonly id: string
      readonly label: string
      readonly baseUrl: string
      readonly contextWindowTokens?: number | undefined
    }
  | undefined
> {
  const { discoverInstalledLocalPsionicModels, ensureLocalPsionicServer, probePsionicServerProps } =
    await import("../chat/localPsionic.ts")
  const spec = discoverInstalledLocalPsionicModels().find((s) => s.port === port)
  if (!spec) return undefined
  const baseUrl = await ensureLocalPsionicServer(spec, { onProgress: options?.onProgress })
  const bootedProps = await probePsionicServerProps(spec.port)
  return {
    id: spec.id,
    label: spec.label,
    baseUrl,
    ...(bootedProps?.contextWindowTokens !== undefined
      ? { contextWindowTokens: bootedProps.contextWindowTokens }
      : {})
  }
}
