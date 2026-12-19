/**
 * Typed Scope-managed Effect v4 `AcpClient` supporting ACP v1 & v2 over any `AcpTransport`.
 *
 * Covers:
 *   - `initialize` with v1/v2 version negotiation & normalized capabilities
 *   - `authenticate` / `logout` / `authStatus` (v1<->v2 method & env compat)
 *   - Full `session/*` lifecycle: `new`, `load`, `resume`, `list`, `fork`,
 *     `archive`, `unarchive`, `delete`, `close`, `setTitle`, `setConfigOption`,
 *     `setMode`, `prompt`, `promptUntilIdle`, `cancel`, `cancelToolCall`
 *   - Global & per-session Effect `Stream` of normalized `session/update` notifications
 *   - Extensible client request handler registry for #43 (`session/request_permission`,
 *     `elicitation/create`, `mcp/message`, `fs/*`, `terminal/*`, custom extensions)
 */
import * as Cause from "effect/Cause"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import type * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"

import { AGENT_METHODS, CLIENT_METHODS } from "./_generated/meta.gen.ts"
import {
  buildInitializeParams,
  encodeMcpServerForGeneration,
  encodeSetConfigOptionParams,
  normalizeConfigOptions,
  normalizeInitializeResponse,
  normalizePromptSuggestionsUpdate,
  normalizeSessionUpdateEnvelope,
  resolveAuthLoginMethod,
  resolveAuthLogoutMethod,
  resolveLoadSessionMethod,
  type AcpClientCapabilities,
  type AcpClientPromptSuggestionsCapabilities,
  type AcpInitializeInput,
  type AcpInitializeResult,
  type AcpMcpServer,
  type AcpMeta,
  type AcpPromptSuggestionsUpdate,
  type AcpProtocolGeneration,
  type AcpSessionConfigOption,
  type AcpSessionUpdateEnvelope,
  type AcpSetConfigOptionInput
} from "./compat.ts"
import {
  AcpAgentExitedBeforeInitError,
  AcpCancelledError,
  AcpProtocolError,
  AcpTransportError,
  type AcpError,
  type AcpRequestId
} from "./errors.ts"
import {
  makeAcpRpcConnection,
  type AcpRpcConnection,
  type AcpRpcFallbackRequestHandler,
  type AcpRpcRequestContext,
  type AcpRpcRequestHandler,
  type AcpRpcRequestOptions,
  type AcpTransport,
  type JsonRpcNotification
} from "./rpc.ts"
import {
  addAcpSkillsChangedListener,
  requestAcpSkillsConfigWrite,
  requestAcpSkillsExtraRootsSet,
  requestAcpSkillsList,
  skillsChangedStreamFromRpc,
  type AcpSkillsChangedNotification,
  type AcpSkillsConfigWriteRequest,
  type AcpSkillsConfigWriteResponse,
  type AcpSkillsExtraRootsSetRequest,
  type AcpSkillsExtraRootsSetResponse,
  type AcpSkillsListRequest,
  type AcpSkillsListResponse
} from "./skills.ts"

// ---- Typed Request / Response Shapes ----

export interface AcpAuthenticateInput {
  readonly methodId: string
  readonly _meta?: AcpMeta | undefined
}

export interface AcpAuthStatusResponse {
  readonly state: string
  readonly accounts?: ReadonlyArray<Readonly<Record<string, unknown>>> | undefined
  readonly _meta?: AcpMeta | null | undefined
  readonly raw: Readonly<Record<string, unknown>>
}

export interface AcpNewSessionInput {
  readonly cwd: string
  readonly mcpServers?: ReadonlyArray<AcpMcpServer> | undefined
  readonly additionalDirectories?: ReadonlyArray<string> | undefined
  readonly systemPrompt?: unknown
  readonly configOptions?: ReadonlyArray<Readonly<Record<string, unknown>>> | undefined
  readonly _meta?: AcpMeta | undefined
}

export interface AcpNewSessionResult {
  readonly sessionId: string
  readonly configOptions: ReadonlyArray<AcpSessionConfigOption>
  readonly availableCommands?: ReadonlyArray<Readonly<Record<string, unknown>>> | undefined
  readonly modes?: Readonly<Record<string, unknown>> | null | undefined
  readonly _meta?: AcpMeta | null | undefined
  readonly raw: Readonly<Record<string, unknown>>
}

export interface AcpLoadSessionInput {
  readonly sessionId: string
  readonly cwd: string
  readonly mcpServers?: ReadonlyArray<AcpMcpServer> | undefined
  readonly additionalDirectories?: ReadonlyArray<string> | undefined
  readonly replayFrom?: Readonly<Record<string, unknown>> | undefined
  readonly systemPrompt?: unknown
  readonly configOptions?: ReadonlyArray<Readonly<Record<string, unknown>>> | undefined
  readonly _meta?: AcpMeta | undefined
}

export interface AcpLoadSessionResult {
  readonly configOptions: ReadonlyArray<AcpSessionConfigOption>
  readonly availableCommands?: ReadonlyArray<Readonly<Record<string, unknown>>> | undefined
  readonly modes?: Readonly<Record<string, unknown>> | null | undefined
  readonly _meta?: AcpMeta | null | undefined
  readonly raw: Readonly<Record<string, unknown>>
}

export type AcpResumeSessionInput = AcpLoadSessionInput
export type AcpResumeSessionResult = AcpLoadSessionResult

export interface AcpListSessionsInput {
  readonly cwd?: string | undefined
  readonly cursor?: string | undefined
  readonly archived?: boolean | undefined
  readonly _meta?: AcpMeta | undefined
}

export interface AcpListSessionsResult {
  readonly sessions: ReadonlyArray<Readonly<Record<string, unknown>>>
  readonly nextCursor?: string | null | undefined
  readonly _meta?: AcpMeta | null | undefined
  readonly raw: Readonly<Record<string, unknown>>
}

export interface AcpForkSessionInput {
  readonly sessionId: string
  readonly cwd: string
  readonly cursorId?: string | undefined
  readonly mcpServers?: ReadonlyArray<AcpMcpServer> | undefined
  readonly additionalDirectories?: ReadonlyArray<string> | undefined
  readonly systemPrompt?: unknown
  readonly configOptions?: ReadonlyArray<Readonly<Record<string, unknown>>> | undefined
  readonly _meta?: AcpMeta | undefined
}

export type AcpForkSessionResult = AcpNewSessionResult

export interface AcpSessionIdInput {
  readonly sessionId: string
  readonly _meta?: AcpMeta | undefined
}

export interface AcpSetTitleInput {
  readonly sessionId: string
  readonly title: string
  readonly _meta?: AcpMeta | undefined
}

export interface AcpSetTitleResult {
  readonly title: string
  readonly _meta?: AcpMeta | null | undefined
  readonly raw: Readonly<Record<string, unknown>>
}

export interface AcpSetConfigOptionResult {
  readonly configOptions: ReadonlyArray<AcpSessionConfigOption>
  readonly _meta?: AcpMeta | null | undefined
  readonly raw: Readonly<Record<string, unknown>>
}

export interface AcpSetModeInput {
  readonly sessionId: string
  readonly modeId: string
  readonly _meta?: AcpMeta | undefined
}

export interface AcpPromptInput {
  readonly sessionId: string
  readonly prompt: ReadonlyArray<Readonly<Record<string, unknown>>>
  readonly idempotencyKey?: string | undefined
  readonly _meta?: AcpMeta | undefined
}

export interface AcpPromptResult {
  readonly stopReason?: string | undefined
  readonly messageId?: string | undefined
  readonly usage?: Readonly<Record<string, unknown>> | null | undefined
  readonly error?: Readonly<Record<string, unknown>> | null | undefined
  readonly _meta?: AcpMeta | null | undefined
  readonly raw: Readonly<Record<string, unknown>>
}

export interface AcpCancelToolCallInput {
  readonly sessionId: string
  readonly toolCallId: string
  readonly _meta?: AcpMeta | undefined
}

export interface AcpClientRequestHandlers {
  readonly requestPermission?: AcpRpcRequestHandler | undefined
  readonly elicitationCreate?: AcpRpcRequestHandler | undefined
  readonly mcpMessage?: AcpRpcRequestHandler | undefined
  readonly fsReadTextFile?: AcpRpcRequestHandler | undefined
  readonly fsWriteTextFile?: AcpRpcRequestHandler | undefined
  readonly terminalCreate?: AcpRpcRequestHandler | undefined
  readonly terminalOutput?: AcpRpcRequestHandler | undefined
  readonly terminalRelease?: AcpRpcRequestHandler | undefined
  readonly terminalWaitForExit?: AcpRpcRequestHandler | undefined
  readonly terminalKill?: AcpRpcRequestHandler | undefined
  readonly custom?: Readonly<Record<string, AcpRpcRequestHandler>> | undefined
  readonly fallback?: AcpRpcFallbackRequestHandler | undefined
}

export interface AcpClientOptions {
  readonly defaultTimeoutMs?: number | undefined
  readonly clientHandlers?: AcpClientRequestHandlers | undefined
  readonly promptSuggestions?: boolean | AcpClientPromptSuggestionsCapabilities | undefined
  readonly onSessionUpdate?: ((event: AcpSessionUpdateEnvelope) => void) | undefined
  readonly onSkillsChanged?: ((event: AcpSkillsChangedNotification) => void) | undefined
  readonly onTransportClosed?: ((error?: AcpTransportError) => Effect.Effect<void>) | undefined
}

export interface AcpInitializeOptions extends AcpRpcRequestOptions {
  readonly mode?: "negotiate" | 1 | 2 | undefined
}

export interface AcpClient {
  readonly rpc: AcpRpcConnection
  readonly transport: AcpTransport
  readonly initialize: (
    input?: AcpInitializeInput,
    options?: AcpInitializeOptions
  ) => Effect.Effect<AcpInitializeResult, AcpError>
  readonly getInitializeResult: () => AcpInitializeResult | undefined
  readonly getProtocolGeneration: () => AcpProtocolGeneration
  readonly authenticate: (
    input: AcpAuthenticateInput,
    options?: AcpRpcRequestOptions
  ) => Effect.Effect<Readonly<Record<string, unknown>>, AcpError>
  readonly logout: (
    input?: { readonly _meta?: AcpMeta | undefined },
    options?: AcpRpcRequestOptions
  ) => Effect.Effect<Readonly<Record<string, unknown>>, AcpError>
  readonly authStatus: (
    input?: { readonly _meta?: AcpMeta | undefined },
    options?: AcpRpcRequestOptions
  ) => Effect.Effect<AcpAuthStatusResponse, AcpError>
  readonly session: {
    readonly new: (
      input: AcpNewSessionInput,
      options?: AcpRpcRequestOptions
    ) => Effect.Effect<AcpNewSessionResult, AcpError>
    readonly load: (
      input: AcpLoadSessionInput,
      options?: AcpRpcRequestOptions
    ) => Effect.Effect<AcpLoadSessionResult, AcpError>
    readonly resume: (
      input: AcpResumeSessionInput,
      options?: AcpRpcRequestOptions
    ) => Effect.Effect<AcpResumeSessionResult, AcpError>
    readonly list: (
      input?: AcpListSessionsInput,
      options?: AcpRpcRequestOptions
    ) => Effect.Effect<AcpListSessionsResult, AcpError>
    readonly fork: (
      input: AcpForkSessionInput,
      options?: AcpRpcRequestOptions
    ) => Effect.Effect<AcpForkSessionResult, AcpError>
    readonly archive: (
      input: AcpSessionIdInput,
      options?: AcpRpcRequestOptions
    ) => Effect.Effect<Readonly<Record<string, unknown>>, AcpError>
    readonly unarchive: (
      input: AcpSessionIdInput,
      options?: AcpRpcRequestOptions
    ) => Effect.Effect<Readonly<Record<string, unknown>>, AcpError>
    readonly delete: (
      input: AcpSessionIdInput,
      options?: AcpRpcRequestOptions
    ) => Effect.Effect<Readonly<Record<string, unknown>>, AcpError>
    readonly close: (
      input: AcpSessionIdInput,
      options?: AcpRpcRequestOptions
    ) => Effect.Effect<Readonly<Record<string, unknown>>, AcpError>
    readonly setTitle: (
      input: AcpSetTitleInput,
      options?: AcpRpcRequestOptions
    ) => Effect.Effect<AcpSetTitleResult, AcpError>
    readonly setConfigOption: (
      input: AcpSetConfigOptionInput,
      options?: AcpRpcRequestOptions
    ) => Effect.Effect<AcpSetConfigOptionResult, AcpError>
    readonly setMode: (
      input: AcpSetModeInput,
      options?: AcpRpcRequestOptions
    ) => Effect.Effect<Readonly<Record<string, unknown>>, AcpError>
    readonly prompt: (
      input: AcpPromptInput,
      options?: AcpRpcRequestOptions
    ) => Effect.Effect<AcpPromptResult, AcpError>
    readonly promptUntilIdle: (
      input: AcpPromptInput,
      options?: AcpRpcRequestOptions
    ) => Effect.Effect<AcpPromptResult, AcpError>
    readonly cancel: (input: AcpSessionIdInput) => Effect.Effect<void, AcpError>
    readonly cancelToolCall: (
      input: AcpCancelToolCallInput,
      options?: AcpRpcRequestOptions
    ) => Effect.Effect<Readonly<Record<string, unknown>>, AcpError>
  }
  readonly skills: {
    readonly list: (
      input?: AcpSkillsListRequest,
      options?: AcpRpcRequestOptions
    ) => Effect.Effect<AcpSkillsListResponse, AcpError>
    readonly writeConfig: (
      input: AcpSkillsConfigWriteRequest,
      options?: AcpRpcRequestOptions
    ) => Effect.Effect<AcpSkillsConfigWriteResponse, AcpError>
    readonly setExtraRoots: (
      input: AcpSkillsExtraRootsSetRequest,
      options?: AcpRpcRequestOptions
    ) => Effect.Effect<AcpSkillsExtraRootsSetResponse, AcpError>
  }
  readonly sessionUpdates: Stream.Stream<AcpSessionUpdateEnvelope>
  readonly sessionUpdatesFor: (sessionId: string) => Stream.Stream<AcpSessionUpdateEnvelope>
  readonly skillsChangedUpdates: Stream.Stream<AcpSkillsChangedNotification>
  readonly promptSuggestionsUpdates: Stream.Stream<{
    readonly sessionId: string
    readonly update: AcpPromptSuggestionsUpdate
  }>
  readonly promptSuggestionsFor: (sessionId: string) => Stream.Stream<AcpPromptSuggestionsUpdate>
  readonly notifications: Stream.Stream<JsonRpcNotification>
  readonly onSessionUpdate: (listener: (event: AcpSessionUpdateEnvelope) => void) => () => void
  readonly onSkillsChanged: (listener: (event: AcpSkillsChangedNotification) => void) => () => void
  readonly registerRequestHandler: (
    method: string,
    handler: AcpRpcRequestHandler
  ) => Effect.Effect<() => void>
  readonly registerClientHandlers: (
    handlers: AcpClientRequestHandlers
  ) => Effect.Effect<void>
  readonly request: (
    method: string,
    params?: unknown,
    options?: AcpRpcRequestOptions
  ) => Effect.Effect<unknown, AcpError>
  readonly notify: (method: string, params?: unknown) => Effect.Effect<void, AcpError>
  readonly close: Effect.Effect<void>
}

// ---- Helpers ----

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

const normalizeNewSessionResult = (raw: unknown): AcpNewSessionResult => {
  const rec = asRecord(raw)
  const sessionId = typeof rec["sessionId"] === "string" ? rec["sessionId"] : ""
  return {
    sessionId,
    configOptions: normalizeConfigOptions(rec["configOptions"]),
    ...(Array.isArray(rec["availableCommands"])
      ? { availableCommands: rec["availableCommands"] as ReadonlyArray<Readonly<Record<string, unknown>>> }
      : {}),
    ...(rec["modes"] !== undefined
      ? { modes: rec["modes"] as Readonly<Record<string, unknown>> | null }
      : {}),
    ...(rec["_meta"] !== undefined ? { _meta: rec["_meta"] as AcpMeta | null } : {}),
    raw: rec
  }
}

const normalizeLoadSessionResult = (raw: unknown): AcpLoadSessionResult => {
  const rec = asRecord(raw)
  return {
    configOptions: normalizeConfigOptions(rec["configOptions"]),
    ...(Array.isArray(rec["availableCommands"])
      ? { availableCommands: rec["availableCommands"] as ReadonlyArray<Readonly<Record<string, unknown>>> }
      : {}),
    ...(rec["modes"] !== undefined
      ? { modes: rec["modes"] as Readonly<Record<string, unknown>> | null }
      : {}),
    ...(rec["_meta"] !== undefined ? { _meta: rec["_meta"] as AcpMeta | null } : {}),
    raw: rec
  }
}

const normalizePromptResult = (raw: unknown): AcpPromptResult => {
  const rec = asRecord(raw)
  return {
    ...(typeof rec["stopReason"] === "string" ? { stopReason: rec["stopReason"] } : {}),
    ...(typeof rec["messageId"] === "string" ? { messageId: rec["messageId"] } : {}),
    ...(rec["usage"] !== undefined
      ? { usage: rec["usage"] as Readonly<Record<string, unknown>> | null }
      : {}),
    ...(rec["error"] !== undefined
      ? { error: rec["error"] as Readonly<Record<string, unknown>> | null }
      : {}),
    ...(rec["_meta"] !== undefined ? { _meta: rec["_meta"] as AcpMeta | null } : {}),
    raw: rec
  }
}

// ---- Factory ----

export const makeAcpClient = (
  transport: AcpTransport,
  options: AcpClientOptions = {}
): Effect.Effect<AcpClient, never, Scope.Scope> =>
  Effect.gen(function* () {
    const rpc = yield* makeAcpRpcConnection(transport, {
      defaultTimeoutMs: options.defaultTimeoutMs,
      onTransportClosed: options.onTransportClosed
    })

    let initResult: AcpInitializeResult | undefined
    let generation: AcpProtocolGeneration = 2

    const sessionUpdateListeners = new Set<(event: AcpSessionUpdateEnvelope) => void>()
    if (options.onSessionUpdate) {
      sessionUpdateListeners.add(options.onSessionUpdate)
    }

    rpc.addNotificationListener((notification) => {
      if (notification.method !== CLIENT_METHODS.session_update) return
      const normalized = normalizeSessionUpdateEnvelope(notification.params)
      if (!normalized) return
      for (const listener of [...sessionUpdateListeners]) {
        try {
          listener(normalized)
        } catch {
          // Isolate listener errors
        }
      }
    })

    if (options.onSkillsChanged) {
      addAcpSkillsChangedListener(rpc, options.onSkillsChanged)
    }

    const registerClientHandlers = (
      handlers: AcpClientRequestHandlers
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (handlers.requestPermission) {
          yield* rpc.registerRequestHandler(
            CLIENT_METHODS.session_request_permission,
            handlers.requestPermission
          )
        }
        if (handlers.elicitationCreate) {
          yield* rpc.registerRequestHandler(
            CLIENT_METHODS.elicitation_create,
            handlers.elicitationCreate
          )
          // Legacy v1 elicitation method aliases
          yield* rpc.registerRequestHandler("session/elicitation", handlers.elicitationCreate)
          yield* rpc.registerRequestHandler("_session/elicitation", handlers.elicitationCreate)
        }
        if (handlers.mcpMessage) {
          yield* rpc.registerRequestHandler(CLIENT_METHODS.mcp_message, handlers.mcpMessage)
        }
        if (handlers.fsReadTextFile) {
          yield* rpc.registerRequestHandler(
            CLIENT_METHODS.fs_read_text_file,
            handlers.fsReadTextFile
          )
        }
        if (handlers.fsWriteTextFile) {
          yield* rpc.registerRequestHandler(
            CLIENT_METHODS.fs_write_text_file,
            handlers.fsWriteTextFile
          )
        }
        if (handlers.terminalCreate) {
          yield* rpc.registerRequestHandler(
            CLIENT_METHODS.terminal_create,
            handlers.terminalCreate
          )
        }
        if (handlers.terminalOutput) {
          yield* rpc.registerRequestHandler(
            CLIENT_METHODS.terminal_output,
            handlers.terminalOutput
          )
        }
        if (handlers.terminalRelease) {
          yield* rpc.registerRequestHandler(
            CLIENT_METHODS.terminal_release,
            handlers.terminalRelease
          )
        }
        if (handlers.terminalWaitForExit) {
          yield* rpc.registerRequestHandler(
            CLIENT_METHODS.terminal_wait_for_exit,
            handlers.terminalWaitForExit
          )
        }
        if (handlers.terminalKill) {
          yield* rpc.registerRequestHandler(CLIENT_METHODS.terminal_kill, handlers.terminalKill)
        }
        if (handlers.custom) {
          for (const [method, handler] of Object.entries(handlers.custom)) {
            yield* rpc.registerRequestHandler(method, handler)
          }
        }
        if (handlers.fallback !== undefined) {
          yield* rpc.setFallbackRequestHandler(handlers.fallback)
        }
      })

    if (options.clientHandlers) {
      yield* registerClientHandlers(options.clientHandlers)
    }

    const initialize = (
      input: AcpInitializeInput = {},
      reqOptions?: AcpInitializeOptions
    ): Effect.Effect<AcpInitializeResult, AcpError> =>
      Effect.gen(function* () {
        const mode = reqOptions?.mode ?? "negotiate"
        const hasExplicitPromptSuggestions =
          input.clientCapabilities?.promptSuggestions !== undefined ||
          (input.clientCapabilities?.session !== undefined &&
            input.clientCapabilities?.session !== null &&
            "promptSuggestions" in input.clientCapabilities.session)
        const effectiveClientCapabilities: AcpClientCapabilities | undefined =
          !hasExplicitPromptSuggestions && options.promptSuggestions !== undefined
            ? {
                ...(input.clientCapabilities ?? {}),
                session: {
                  ...(input.clientCapabilities?.session ?? {}),
                  promptSuggestions: options.promptSuggestions
                }
              }
            : input.clientCapabilities
        const effectiveInput: AcpInitializeInput =
          effectiveClientCapabilities !== undefined
            ? { ...input, clientCapabilities: effectiveClientCapabilities }
            : input
        const params = buildInitializeParams(effectiveInput, mode)
        const raw = yield* rpc.request(AGENT_METHODS.initialize, params, reqOptions).pipe(
          Effect.catchCause((cause) =>
            Effect.gen(function* () {
              if (Cause.hasInterruptsOnly(cause)) {
                const syncExitErr = transport.getExitError?.()
                if (syncExitErr) {
                  return yield* Effect.fail(
                    new AcpAgentExitedBeforeInitError({
                      detail: "ACP agent exited before initialize completed",
                      exitCode: syncExitErr.exitCode,
                      signal: syncExitErr.signal,
                      stderr: syncExitErr.stderr ?? transport.getStderr?.(),
                      cause: syncExitErr
                    })
                  )
                }
                return yield* Effect.failCause(cause)
              }
              const err = Cause.squash(cause)
              if (err instanceof AcpAgentExitedBeforeInitError) {
                return yield* Effect.fail(err)
              }
              if (err instanceof AcpTransportError) {
                const exitErr =
                  err.operation === "exit" || err.exitCode != null || err.signal != null
                    ? err
                    : transport.awaitExitError
                      ? yield* transport.awaitExitError(250)
                      : transport.getExitError?.()
                const isProcessExit =
                  exitErr !== undefined ||
                  err.operation === "exit" ||
                  err.detail.includes("stream closed before response arrived") ||
                  err.detail.includes("child process exited") ||
                  err.detail.includes("closed ACP child stdin")
                if (isProcessExit) {
                  const effective = exitErr ?? err
                  return yield* Effect.fail(
                    new AcpAgentExitedBeforeInitError({
                      detail: "ACP agent exited before initialize completed",
                      exitCode: effective.exitCode,
                      signal: effective.signal,
                      stderr: effective.stderr ?? transport.getStderr?.(),
                      cause: effective
                    })
                  )
                }
              }
              if (err instanceof AcpCancelledError) {
                const syncExitErr = transport.getExitError?.()
                if (syncExitErr) {
                  return yield* Effect.fail(
                    new AcpAgentExitedBeforeInitError({
                      detail: "ACP agent exited before initialize completed",
                      exitCode: syncExitErr.exitCode,
                      signal: syncExitErr.signal,
                      stderr: syncExitErr.stderr ?? transport.getStderr?.(),
                      cause: syncExitErr
                    })
                  )
                }
              }
              return yield* Effect.failCause(cause)
            })
          )
        )
        const normalized = normalizeInitializeResponse(raw)
        initResult = normalized
        generation = normalized.generation
        return normalized
      })

    const authenticate = (
      input: AcpAuthenticateInput,
      reqOptions?: AcpRpcRequestOptions
    ): Effect.Effect<Readonly<Record<string, unknown>>, AcpError> =>
      Effect.gen(function* () {
        const method = resolveAuthLoginMethod(generation)
        const raw = yield* rpc.request(
          method,
          {
            methodId: input.methodId,
            ...(input._meta !== undefined ? { _meta: input._meta } : {})
          },
          reqOptions
        )
        return asRecord(raw)
      })

    const logout = (
      input: { readonly _meta?: AcpMeta | undefined } = {},
      reqOptions?: AcpRpcRequestOptions
    ): Effect.Effect<Readonly<Record<string, unknown>>, AcpError> =>
      Effect.gen(function* () {
        const method = resolveAuthLogoutMethod(generation)
        const raw = yield* rpc.request(
          method,
          input._meta !== undefined ? { _meta: input._meta } : {},
          reqOptions
        )
        return asRecord(raw)
      })

    const authStatus = (
      input: { readonly _meta?: AcpMeta | undefined } = {},
      reqOptions?: AcpRpcRequestOptions
    ): Effect.Effect<AcpAuthStatusResponse, AcpError> =>
      Effect.gen(function* () {
        const raw = yield* rpc.request(
          AGENT_METHODS.auth_status,
          input._meta !== undefined ? { _meta: input._meta } : {},
          reqOptions
        )
        const rec = asRecord(raw)
        return {
          state: typeof rec["state"] === "string" ? rec["state"] : "unknown",
          ...(Array.isArray(rec["accounts"])
            ? { accounts: rec["accounts"] as ReadonlyArray<Readonly<Record<string, unknown>>> }
            : {}),
          ...(rec["_meta"] !== undefined ? { _meta: rec["_meta"] as AcpMeta | null } : {}),
          raw: rec
        }
      })

    const newSession = (
      input: AcpNewSessionInput,
      reqOptions?: AcpRpcRequestOptions
    ): Effect.Effect<AcpNewSessionResult, AcpError> =>
      Effect.gen(function* () {
        const encodedMcp = (input.mcpServers ?? []).map((s) =>
          encodeMcpServerForGeneration(s, generation)
        )
        const params: Record<string, unknown> = {
          cwd: input.cwd,
          ...(generation === 1 || input.mcpServers !== undefined ? { mcpServers: encodedMcp } : {}),
          ...(input.additionalDirectories !== undefined
            ? { additionalDirectories: input.additionalDirectories }
            : {}),
          ...(input.systemPrompt !== undefined ? { systemPrompt: input.systemPrompt } : {}),
          ...(input.configOptions !== undefined ? { configOptions: input.configOptions } : {}),
          ...(input._meta !== undefined ? { _meta: input._meta } : {})
        }
        const raw = yield* rpc.request(AGENT_METHODS.session_new, params, reqOptions)
        const result = normalizeNewSessionResult(raw)
        if (!result.sessionId) {
          return yield* Effect.fail(
            AcpProtocolError.internalError("session/new response missing non-empty sessionId", raw)
          )
        }
        if (transport.openSessionStream) {
          yield* transport.openSessionStream(result.sessionId)
        }
        return result
      })

    const loadSession = (
      input: AcpLoadSessionInput,
      reqOptions?: AcpRpcRequestOptions
    ): Effect.Effect<AcpLoadSessionResult, AcpError> =>
      Effect.gen(function* () {
        if (transport.openSessionStream) {
          yield* transport.openSessionStream(input.sessionId)
        }
        const method = resolveLoadSessionMethod(generation)
        const encodedMcp = (input.mcpServers ?? []).map((s) =>
          encodeMcpServerForGeneration(s, generation)
        )
        const params: Record<string, unknown> = {
          sessionId: input.sessionId,
          cwd: input.cwd,
          ...(generation === 1 || input.mcpServers !== undefined ? { mcpServers: encodedMcp } : {}),
          ...(input.additionalDirectories !== undefined
            ? { additionalDirectories: input.additionalDirectories }
            : {}),
          ...(generation === 2 && input.replayFrom !== undefined
            ? { replayFrom: input.replayFrom }
            : {}),
          ...(input.systemPrompt !== undefined ? { systemPrompt: input.systemPrompt } : {}),
          ...(input.configOptions !== undefined ? { configOptions: input.configOptions } : {}),
          ...(input._meta !== undefined ? { _meta: input._meta } : {})
        }
        const raw = yield* rpc.request(method, params, reqOptions)
        return normalizeLoadSessionResult(raw)
      })

    const resumeSession = (
      input: AcpResumeSessionInput,
      reqOptions?: AcpRpcRequestOptions
    ): Effect.Effect<AcpResumeSessionResult, AcpError> =>
      Effect.gen(function* () {
        if (transport.openSessionStream) {
          yield* transport.openSessionStream(input.sessionId)
        }
        const encodedMcp = (input.mcpServers ?? []).map((s) =>
          encodeMcpServerForGeneration(s, generation)
        )
        const params: Record<string, unknown> = {
          sessionId: input.sessionId,
          cwd: input.cwd,
          ...(input.mcpServers !== undefined ? { mcpServers: encodedMcp } : {}),
          ...(input.additionalDirectories !== undefined
            ? { additionalDirectories: input.additionalDirectories }
            : {}),
          ...(input.replayFrom !== undefined ? { replayFrom: input.replayFrom } : {}),
          ...(input.systemPrompt !== undefined ? { systemPrompt: input.systemPrompt } : {}),
          ...(input.configOptions !== undefined ? { configOptions: input.configOptions } : {}),
          ...(input._meta !== undefined ? { _meta: input._meta } : {})
        }
        const raw = yield* rpc.request(AGENT_METHODS.session_resume, params, reqOptions)
        return normalizeLoadSessionResult(raw)
      })

    const listSessions = (
      input: AcpListSessionsInput = {},
      reqOptions?: AcpRpcRequestOptions
    ): Effect.Effect<AcpListSessionsResult, AcpError> =>
      Effect.gen(function* () {
        const params: Record<string, unknown> = {
          ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
          ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
          ...(input.archived !== undefined ? { archived: input.archived } : {}),
          ...(input._meta !== undefined ? { _meta: input._meta } : {})
        }
        const raw = yield* rpc.request(AGENT_METHODS.session_list, params, reqOptions)
        const rec = asRecord(raw)
        return {
          sessions: Array.isArray(rec["sessions"])
            ? (rec["sessions"] as ReadonlyArray<Readonly<Record<string, unknown>>>)
            : [],
          ...(typeof rec["nextCursor"] === "string" || rec["nextCursor"] === null
            ? { nextCursor: rec["nextCursor"] as string | null }
            : {}),
          ...(rec["_meta"] !== undefined ? { _meta: rec["_meta"] as AcpMeta | null } : {}),
          raw: rec
        }
      })

    const forkSession = (
      input: AcpForkSessionInput,
      reqOptions?: AcpRpcRequestOptions
    ): Effect.Effect<AcpForkSessionResult, AcpError> =>
      Effect.gen(function* () {
        const encodedMcp = (input.mcpServers ?? []).map((s) =>
          encodeMcpServerForGeneration(s, generation)
        )
        const params: Record<string, unknown> = {
          sessionId: input.sessionId,
          cwd: input.cwd,
          ...(input.cursorId !== undefined ? { cursorId: input.cursorId } : {}),
          ...(input.mcpServers !== undefined ? { mcpServers: encodedMcp } : {}),
          ...(input.additionalDirectories !== undefined
            ? { additionalDirectories: input.additionalDirectories }
            : {}),
          ...(input.systemPrompt !== undefined ? { systemPrompt: input.systemPrompt } : {}),
          ...(input.configOptions !== undefined ? { configOptions: input.configOptions } : {}),
          ...(input._meta !== undefined ? { _meta: input._meta } : {})
        }
        const raw = yield* rpc.request(AGENT_METHODS.session_fork, params, reqOptions)
        const result = normalizeNewSessionResult(raw)
        if (result.sessionId && transport.openSessionStream) {
          yield* transport.openSessionStream(result.sessionId)
        }
        return result
      })

    const archiveSession = (
      input: AcpSessionIdInput,
      reqOptions?: AcpRpcRequestOptions
    ): Effect.Effect<Readonly<Record<string, unknown>>, AcpError> =>
      rpc
        .request(
          AGENT_METHODS.session_archive,
          {
            sessionId: input.sessionId,
            ...(input._meta !== undefined ? { _meta: input._meta } : {})
          },
          reqOptions
        )
        .pipe(Effect.map(asRecord))

    const unarchiveSession = (
      input: AcpSessionIdInput,
      reqOptions?: AcpRpcRequestOptions
    ): Effect.Effect<Readonly<Record<string, unknown>>, AcpError> =>
      rpc
        .request(
          AGENT_METHODS.session_unarchive,
          {
            sessionId: input.sessionId,
            ...(input._meta !== undefined ? { _meta: input._meta } : {})
          },
          reqOptions
        )
        .pipe(Effect.map(asRecord))

    const deleteSession = (
      input: AcpSessionIdInput,
      reqOptions?: AcpRpcRequestOptions
    ): Effect.Effect<Readonly<Record<string, unknown>>, AcpError> =>
      Effect.gen(function* () {
        const raw = yield* rpc.request(
          AGENT_METHODS.session_delete,
          {
            sessionId: input.sessionId,
            ...(input._meta !== undefined ? { _meta: input._meta } : {})
          },
          reqOptions
        )
        if (transport.closeSessionStream) {
          yield* transport.closeSessionStream(input.sessionId)
        }
        return asRecord(raw)
      })

    const closeSession = (
      input: AcpSessionIdInput,
      reqOptions?: AcpRpcRequestOptions
    ): Effect.Effect<Readonly<Record<string, unknown>>, AcpError> =>
      Effect.gen(function* () {
        const raw = yield* rpc.request(
          AGENT_METHODS.session_close,
          {
            sessionId: input.sessionId,
            ...(input._meta !== undefined ? { _meta: input._meta } : {})
          },
          reqOptions
        )
        if (transport.closeSessionStream) {
          yield* transport.closeSessionStream(input.sessionId)
        }
        return asRecord(raw)
      })

    const setTitle = (
      input: AcpSetTitleInput,
      reqOptions?: AcpRpcRequestOptions
    ): Effect.Effect<AcpSetTitleResult, AcpError> =>
      Effect.gen(function* () {
        const raw = yield* rpc.request(
          AGENT_METHODS.session_set_title,
          {
            sessionId: input.sessionId,
            title: input.title,
            ...(input._meta !== undefined ? { _meta: input._meta } : {})
          },
          reqOptions
        )
        const rec = asRecord(raw)
        return {
          title: typeof rec["title"] === "string" ? rec["title"] : input.title,
          ...(rec["_meta"] !== undefined ? { _meta: rec["_meta"] as AcpMeta | null } : {}),
          raw: rec
        }
      })

    const setConfigOption = (
      input: AcpSetConfigOptionInput,
      reqOptions?: AcpRpcRequestOptions
    ): Effect.Effect<AcpSetConfigOptionResult, AcpError> =>
      Effect.gen(function* () {
        const params = encodeSetConfigOptionParams(input, generation)
        const raw = yield* rpc.request(
          AGENT_METHODS.session_set_config_option,
          params,
          reqOptions
        )
        const rec = asRecord(raw)
        return {
          configOptions: normalizeConfigOptions(rec["configOptions"]),
          ...(rec["_meta"] !== undefined ? { _meta: rec["_meta"] as AcpMeta | null } : {}),
          raw: rec
        }
      })

    const setMode = (
      input: AcpSetModeInput,
      reqOptions?: AcpRpcRequestOptions
    ): Effect.Effect<Readonly<Record<string, unknown>>, AcpError> =>
      rpc
        .request(
          AGENT_METHODS.session_set_mode,
          {
            sessionId: input.sessionId,
            modeId: input.modeId,
            ...(input._meta !== undefined ? { _meta: input._meta } : {})
          },
          reqOptions
        )
        .pipe(Effect.map(asRecord))

    const prompt = (
      input: AcpPromptInput,
      reqOptions?: AcpRpcRequestOptions
    ): Effect.Effect<AcpPromptResult, AcpError> =>
      rpc
        .request(
          AGENT_METHODS.session_prompt,
          {
            sessionId: input.sessionId,
            prompt: input.prompt,
            ...(generation === 2 && input.idempotencyKey !== undefined
              ? { idempotencyKey: input.idempotencyKey }
              : {}),
            ...(input._meta !== undefined ? { _meta: input._meta } : {})
          },
          reqOptions
        )
        .pipe(Effect.map(normalizePromptResult))

    /**
     * Runs a prompt turn and awaits completion on both v1 (blocking `session/prompt` response)
     * and v2 (acceptance receipt followed by `state_update { state: "idle" }`).
     */
    const promptUntilIdle = (
      input: AcpPromptInput,
      reqOptions?: AcpRpcRequestOptions
    ): Effect.Effect<AcpPromptResult, AcpError> =>
      Effect.gen(function* () {
        const idleDeferred = yield* Deferred.make<AcpPromptResult>()
        const detach = onSessionUpdate((ev) => {
          if (ev.sessionId !== input.sessionId) return
          if (ev.update.sessionUpdate !== "state_update") return
          if (ev.update["state"] !== "idle") return
          Deferred.doneUnsafe(idleDeferred, Exit.succeed(normalizePromptResult(ev.update)))
        })

        return yield* Effect.ensuring(
          Effect.gen(function* () {
            const resp = yield* prompt(input, reqOptions)
            if (resp.stopReason !== undefined || generation === 1) {
              return resp
            }
            const idle = yield* Deferred.await(idleDeferred)
            return {
              ...idle,
              ...(resp.messageId !== undefined ? { messageId: resp.messageId } : {})
            }
          }),
          Effect.sync(() => {
            detach()
          })
        )
      })

    const cancel = (input: AcpSessionIdInput): Effect.Effect<void, AcpError> =>
      rpc.notify(AGENT_METHODS.session_cancel, {
        sessionId: input.sessionId,
        ...(input._meta !== undefined ? { _meta: input._meta } : {})
      })

    const cancelToolCall = (
      input: AcpCancelToolCallInput,
      reqOptions?: AcpRpcRequestOptions
    ): Effect.Effect<Readonly<Record<string, unknown>>, AcpError> =>
      rpc
        .request(
          AGENT_METHODS.tool_call_cancel,
          {
            sessionId: input.sessionId,
            toolCallId: input.toolCallId,
            ...(input._meta !== undefined ? { _meta: input._meta } : {})
          },
          reqOptions
        )
        .pipe(Effect.map(asRecord))

    const sessionUpdates: Stream.Stream<AcpSessionUpdateEnvelope> = rpc.notifications.pipe(
      Stream.filter((n) => n.method === CLIENT_METHODS.session_update),
      Stream.map((n) => normalizeSessionUpdateEnvelope(n.params)),
      Stream.filter((ev): ev is AcpSessionUpdateEnvelope => ev !== undefined)
    )

    const sessionUpdatesFor = (sessionId: string): Stream.Stream<AcpSessionUpdateEnvelope> =>
      sessionUpdates.pipe(Stream.filter((ev) => ev.sessionId === sessionId))

    const promptSuggestionsUpdates: Stream.Stream<{
      readonly sessionId: string
      readonly update: AcpPromptSuggestionsUpdate
    }> = sessionUpdates.pipe(
      Stream.map((ev) => {
        if (ev.update.sessionUpdate !== "prompt_suggestions_update") return undefined
        const normalized = normalizePromptSuggestionsUpdate(ev.update)
        return normalized ? { sessionId: ev.sessionId, update: normalized } : undefined
      }),
      Stream.filter(
        (
          item
        ): item is { readonly sessionId: string; readonly update: AcpPromptSuggestionsUpdate } =>
          item !== undefined
      )
    )

    const promptSuggestionsFor = (sessionId: string): Stream.Stream<AcpPromptSuggestionsUpdate> =>
      promptSuggestionsUpdates.pipe(
        Stream.filter((item) => item.sessionId === sessionId),
        Stream.map((item) => item.update)
      )

    const onSessionUpdate = (
      listener: (event: AcpSessionUpdateEnvelope) => void
    ): (() => void) => {
      sessionUpdateListeners.add(listener)
      return () => {
        sessionUpdateListeners.delete(listener)
      }
    }

    return {
      rpc,
      transport,
      initialize,
      getInitializeResult: () => initResult,
      getProtocolGeneration: () => generation,
      authenticate,
      logout,
      authStatus,
      session: {
        new: newSession,
        load: loadSession,
        resume: resumeSession,
        list: listSessions,
        fork: forkSession,
        archive: archiveSession,
        unarchive: unarchiveSession,
        delete: deleteSession,
        close: closeSession,
        setTitle,
        setConfigOption,
        setMode,
        prompt,
        promptUntilIdle,
        cancel,
        cancelToolCall
      },
      skills: {
        list: (input, reqOptions) => requestAcpSkillsList(rpc, input, reqOptions),
        writeConfig: (input, reqOptions) => requestAcpSkillsConfigWrite(rpc, input, reqOptions),
        setExtraRoots: (input, reqOptions) => requestAcpSkillsExtraRootsSet(rpc, input, reqOptions)
      },
      sessionUpdates,
      sessionUpdatesFor,
      skillsChangedUpdates: skillsChangedStreamFromRpc(rpc),
      promptSuggestionsUpdates,
      promptSuggestionsFor,
      notifications: rpc.notifications,
      onSessionUpdate,
      onSkillsChanged: (listener) => addAcpSkillsChangedListener(rpc, listener),
      registerRequestHandler: rpc.registerRequestHandler,
      registerClientHandlers,
      request: rpc.request,
      notify: rpc.notify,
      close: rpc.close
    }
  })

export * from "./skills.ts"
export type { AcpRequestId, AcpRpcRequestContext, AcpRpcRequestHandler, AcpRpcRequestOptions }
