/**
 * Stateless `@openagentsinc/effect-acp` v1/v2 Stdio Adapter (`psionic-code acp`)
 * over `ServerConnection.resolve` + `PsionicClient` (`#14899` + `#14900`).
 */
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import type * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import { ServerConnection } from "@openagentsinc/agent/client/index.ts"
import type { PsionicSessionDriver } from "@openagentsinc/agent/server/index.ts"
import {
  asciiSafeLabel,
  makeAcpRpcConnection,
  type AcpRpcConnection,
  type AcpTransport
} from "@openagentsinc/effect-acp"
import { cloudCapabilities } from "#capabilities/cloud"
import { acquireLocalPsionicParentBinding } from "../runtime/parentBinding.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"
import {
  makeCustomAcpSessionDriver,
  registerAcpProtocolHandlers,
  type AcpPermissionMode,
  type CustomAcpSessionLike
} from "./acpProtocolHandlers.ts"
import {
  attachAcpSkillsService,
  installStdoutGuard,
  makeNodeStdioServerAcpTransport,
  type NodeStdioServerAcpTransportOptions
} from "./acpStdioTransport.ts"

export {
  asciiSafeLabel,
  makeNodeStdioServerAcpTransport,
  type CustomAcpSessionLike,
  type NodeStdioServerAcpTransportOptions
}

const DEFAULT_PERMISSION_TIMEOUT_MS = 60_000

export interface PsionicAcpServerOptions {
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly configDir?: string | undefined
  readonly adminSkillsDir?: string | null | undefined
  readonly managedSettingsPath?: string | null | undefined
  readonly skillsDebounceMs?: number | undefined
  readonly watchSkillsFs?: boolean | undefined
  readonly mode?: string | undefined
  readonly baseUrl?: string | undefined
  readonly model?: string | undefined
  readonly apiKey?: string | undefined
  readonly systemPrompt?: string | undefined
  readonly reasoningEffort?: string | undefined
  readonly permissionMode?: AcpPermissionMode | undefined
  readonly trustWorkspace?: boolean | undefined
  readonly enforceWorkspaceTrust?: boolean | undefined
  readonly decisionSettings?: Record<string, unknown> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly server?: string | undefined
  readonly token?: string | undefined
  readonly standalone?: boolean | undefined
  readonly serviceFile?: string | undefined
  readonly persistSession?: boolean | undefined
  readonly driver?: PsionicSessionDriver | undefined
  readonly permissionRequestTimeoutMs?: number | undefined
  readonly onTransportClosed?: (() => void) | undefined
  readonly createSession?:
    | ((input: {
        readonly cwd: string
        readonly systemPrompt?: string | undefined
        readonly model?: string | undefined
        readonly permissionMode?: AcpPermissionMode | undefined
      }) => Promise<CustomAcpSessionLike> | CustomAcpSessionLike)
    | undefined
}

export interface PsionicAcpServer<TSession = CustomAcpSessionLike> {
  readonly rpc: AcpRpcConnection
  readonly listManagedSessionIds: () => ReadonlyArray<string>
  readonly getSession: (sessionId: string) => TSession | undefined
  readonly close: Effect.Effect<void>
}

export const createPsionicAcpServer = <
  TSession extends CustomAcpSessionLike = CustomAcpSessionLike
>(
  transport: AcpTransport,
  options: PsionicAcpServerOptions = {}
): Effect.Effect<PsionicAcpServer<TSession>, never, Scope.Scope> =>
  Effect.gen(function* () {
    const defaultCwd = options.cwd ?? process.cwd()
    const normalizedMode =
      options.mode === "auto" || options.mode === "cloud" || options.mode === "local"
        ? options.mode
        : undefined
    const forceStandalone =
      options.standalone ??
      (options.server === undefined &&
        Boolean(options.createSession || options.fetchImpl || normalizedMode))

    const customDriver = options.createSession
      ? makeCustomAcpSessionDriver({
          createSession: options.createSession,
          systemPrompt: options.systemPrompt,
          model: options.model,
          permissionMode: options.permissionMode,
          fetchImpl: options.fetchImpl
        })
      : undefined
    const cloudDriver =
      !options.driver && !customDriver && cloudCapabilities.cloudEnabled
        ? cloudCapabilities.createAcpSessionDriver({
            homeDir: options.homeDir,
            mode: normalizedMode,
            baseUrl: options.baseUrl,
            model: options.model,
            apiKey: options.apiKey,
            systemPrompt: options.systemPrompt,
            reasoningEffort: options.reasoningEffort as any,
            permissionMode: options.permissionMode,
            trustWorkspace: options.trustWorkspace,
            enforceWorkspaceTrust: options.enforceWorkspaceTrust,
            decisionSettings: options.decisionSettings,
            fetchImpl: options.fetchImpl,
            persistSession: options.persistSession
          })
        : undefined
    const resolvedDriver = options.driver ?? customDriver ?? cloudDriver

    const connection = yield* ServerConnection.resolve({
      autostart: false,
      server: options.server,
      token: options.token,
      standalone: forceStandalone,
      serviceFile: options.serviceFile,
      directory: defaultCwd,
      version: PSIONIC_CODE_VERSION,
      ...(resolvedDriver
        ? { serverOptions: { driver: resolvedDriver as any } }
        : options.fetchImpl
          ? { serverOptions: { fetchImpl: options.fetchImpl } as any }
          : {})
    }).pipe(Effect.orDie)

    const releaseParentBinding =
      "fetchHandle" in connection && connection.fetchHandle !== undefined
        ? acquireLocalPsionicParentBinding()
        : undefined
    const serverScope = yield* Effect.scope

    let incomingRequests = 0
    let outgoingResponses = 0
    let activeAsyncTurns = 0
    let transportClosed = false
    let drainedNotified = false
    let skillsHandle: { readonly dispose: Effect.Effect<void> } | undefined

    const notifyIfDrained = (): void => {
      if (
        transportClosed &&
        outgoingResponses >= incomingRequests &&
        activeAsyncTurns === 0 &&
        !drainedNotified
      ) {
        drainedNotified = true
        options.onTransportClosed?.()
      }
    }

    const trackedTransport: AcpTransport = {
      ...transport,
      incoming: transport.incoming.pipe(
        Stream.tap((m) =>
          Effect.sync(() => {
            const r = m as unknown as Record<string, unknown>
            if (typeof r["method"] === "string" && r["id"] != null) incomingRequests += 1
          })
        )
      ),
      send: (m) =>
        transport.send(m).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              const r = m as unknown as Record<string, unknown>
              if (r["id"] != null && ("result" in r || "error" in r)) {
                outgoingResponses += 1
                notifyIfDrained()
              }
            })
          )
        )
    }

    const rpc = yield* makeAcpRpcConnection(trackedTransport, {
      defaultTimeoutMs: options.permissionRequestTimeoutMs ?? DEFAULT_PERMISSION_TIMEOUT_MS,
      onTransportClosed: () =>
        (skillsHandle ? skillsHandle.dispose : Effect.void).pipe(
          Effect.andThen(
            Effect.sync(() => {
              transportClosed = true
              notifyIfDrained()
            })
          )
        )
    })

    skillsHandle = yield* attachAcpSkillsService(
      rpc,
      {
        defaultCwd,
        homeDir: options.homeDir,
        configDir: options.configDir,
        adminSkillsDir: options.adminSkillsDir,
        managedSettingsPath: options.managedSettingsPath,
        skillsDebounceMs: options.skillsDebounceMs,
        watchSkillsFs: options.watchSkillsFs
      },
      () => transportClosed
    )

    const protocolHandle = yield* registerAcpProtocolHandlers({
      rpc,
      client: connection.client,
      serverScope,
      defaultCwd,
      model: options.model,
      baseUrl: options.baseUrl,
      systemPrompt: options.systemPrompt,
      reasoningEffort: options.reasoningEffort,
      permissionMode: options.permissionMode,
      permissionRequestTimeoutMs: options.permissionRequestTimeoutMs,
      cloudEnabled: cloudCapabilities.cloudEnabled,
      resolveDefaultModelOptions:
        cloudCapabilities.cloudEnabled && !options.createSession
          ? () =>
              Effect.promise(() =>
                cloudCapabilities.discoverAcpDefaultModels({
                  homeDir: options.homeDir,
                  mode: normalizedMode,
                  model: options.model,
                  baseUrl: options.baseUrl,
                  apiKey: options.apiKey,
                  fetchImpl: options.fetchImpl
                })
              ).pipe(Effect.orElseSucceed(() => undefined))
          : undefined,
      isTransportClosed: () => transportClosed,
      onAsyncTurnStarted: () => {
        activeAsyncTurns += 1
      },
      onAsyncTurnFinished: () => {
        activeAsyncTurns = Math.max(0, activeAsyncTurns - 1)
        notifyIfDrained()
      }
    })

    const cleanup = Effect.gen(function* () {
      yield* skillsHandle.dispose
      releaseParentBinding?.()
      yield* protocolHandle.cleanupSessions
    })
    yield* Effect.addFinalizer(() => cleanup)

    return {
      rpc,
      listManagedSessionIds: protocolHandle.listManagedSessionIds,
      getSession: (id: string) =>
        ("fetchHandle" in connection ? connection.fetchHandle : undefined)?.host.getRawSession(
          id
        ) as TSession | undefined,
      close: cleanup.pipe(Effect.andThen(rpc.close))
    }
  })

export interface RunAcpServerOptions extends PsionicAcpServerOptions {
  readonly input?: NodeJS.ReadableStream | undefined
  readonly output?: Pick<NodeJS.WritableStream, "write"> | undefined
  readonly installSignalHandlers?: boolean | undefined
  readonly enableStdoutGuard?: boolean | undefined
}

export async function runAcpServer(options: RunAcpServerOptions = {}): Promise<number> {
  const stdoutGuard =
    options.enableStdoutGuard !== false && options.output === undefined
      ? installStdoutGuard()
      : undefined
  try {
    return await Effect.runPromiseWith(Context.empty())(
      Effect.scoped(
        Effect.gen(function* () {
          const done = yield* Deferred.make<number>()
          const transport = yield* makeNodeStdioServerAcpTransport({
            input: options.input,
            output: options.output,
            writeLine: stdoutGuard?.writeProtocol
          })
          const server = yield* createPsionicAcpServer(transport, {
            ...options,
            onTransportClosed: () => {
              Deferred.doneUnsafe(done, Exit.succeed(0))
            }
          })
          const onSig = (): void => {
            Deferred.doneUnsafe(done, Exit.succeed(0))
          }
          if (options.installSignalHandlers !== false) {
            process.once("SIGINT", onSig)
            process.once("SIGTERM", onSig)
          }
          try {
            return yield* Deferred.await(done)
          } finally {
            if (options.installSignalHandlers !== false) {
              process.removeListener("SIGINT", onSig)
              process.removeListener("SIGTERM", onSig)
            }
            yield* server.close.pipe(Effect.ignore)
          }
        })
      )
    )
  } finally {
    stdoutGuard?.restore()
  }
}
