import { Context, Effect, Layer } from "effect"
import {
  HostPtyManager,
  PtyManagerError,
  type CreatePtyTerminalOptions,
  type HostPtyManagerOptions
} from "../sandbox/pty-manager.ts"
import type {
  PtyErrorCode,
  PtyPollResponse,
  PtyScrollbackSnapshot,
  PtyStreamEvent,
  PtyTerminalInfo,
  PtyTerminalListResponse
} from "@openagentsinc/shared/pty-protocol.ts"

export class TerminalError {
  readonly _tag = "TerminalError"
  readonly status: number
  readonly code: PtyErrorCode
  readonly message: string

  constructor(message: string, status = 500, code: PtyErrorCode = "upstream_error") {
    this.message = message
    this.status = status
    this.code = code
  }
}

const mapPtyError = (err: unknown, fallbackMessage: string): TerminalError => {
  if (err instanceof TerminalError) return err
  if (err instanceof PtyManagerError) {
    return new TerminalError(err.message, err.status, err.code)
  }
  return new TerminalError(`${fallbackMessage}: ${String(err)}`, 500, "upstream_error")
}

const UNATTACHED_PTY_MESSAGE =
  "No interactive terminal host attached. Configure OA_SANDBOX_BRIDGE_URL or connect a Desktop Host."

export interface TerminalServiceApi {
  readonly attached: boolean
  readonly root: string
  readonly listTerminals: (sessionId: string) => Effect.Effect<PtyTerminalListResponse, TerminalError>
  readonly createTerminal: (
    opts: Omit<CreatePtyTerminalOptions, "cwd"> & { readonly cwd?: string | undefined }
  ) => Effect.Effect<PtyTerminalInfo, TerminalError>
  readonly getSnapshot: (
    sessionId: string,
    terminalId: string
  ) => Effect.Effect<PtyScrollbackSnapshot, TerminalError>
  readonly writeInput: (
    sessionId: string,
    terminalId: string,
    data: string,
    encoding?: "utf8" | "base64" | undefined
  ) => Effect.Effect<PtyTerminalInfo, TerminalError>
  readonly resizeTerminal: (
    sessionId: string,
    terminalId: string,
    cols: number,
    rows: number
  ) => Effect.Effect<PtyTerminalInfo, TerminalError>
  readonly clearTerminal: (
    sessionId: string,
    terminalId: string
  ) => Effect.Effect<PtyTerminalInfo, TerminalError>
  readonly closeTerminal: (
    sessionId: string,
    terminalId: string
  ) => Effect.Effect<{ readonly closed: boolean }, TerminalError>
  readonly pollEvents: (
    sessionId: string,
    terminalId: string,
    opts?: { readonly afterSeq?: number | undefined; readonly waitMs?: number | undefined }
  ) => Effect.Effect<PtyPollResponse, TerminalError>
  readonly subscribe: (
    sessionId: string,
    terminalId: string,
    listener: (event: PtyStreamEvent) => void,
    opts?: { readonly afterSeq?: number | undefined }
  ) => Effect.Effect<() => void, TerminalError>
  readonly disposeAll: () => Effect.Effect<void>
}

export class TerminalService extends Context.Service<TerminalService, TerminalServiceApi>()(
  "openagents/TerminalService"
) {
  static readonly makeLocal = (
    root: string,
    opts?: Omit<HostPtyManagerOptions, "plane"> | undefined
  ): TerminalServiceApi => {
    const manager = new HostPtyManager({
      plane: "local",
      ...opts
    })

    return TerminalService.of({
      attached: true,
      root,
      listTerminals: (sessionId) =>
        Effect.try({
          try: () => manager.listTerminals(sessionId),
          catch: (err) => mapPtyError(err, "Failed to list terminals")
        }),
      createTerminal: (createOpts) =>
        Effect.tryPromise({
          try: () =>
            manager.createOrGetTerminal({
              ...createOpts,
              cwd: createOpts.cwd && createOpts.cwd.trim().length > 0 ? createOpts.cwd : root
            }),
          catch: (err) => mapPtyError(err, "Failed to create terminal")
        }),
      getSnapshot: (sessionId, terminalId) =>
        Effect.try({
          try: () => manager.getSnapshot(sessionId, terminalId),
          catch: (err) => mapPtyError(err, "Failed to snapshot terminal")
        }),
      writeInput: (sessionId, terminalId, data, encoding = "utf8") =>
        Effect.try({
          try: () => manager.writeInput(sessionId, terminalId, data, encoding),
          catch: (err) => mapPtyError(err, "Failed to write terminal input")
        }),
      resizeTerminal: (sessionId, terminalId, cols, rows) =>
        Effect.try({
          try: () => manager.resizeTerminal(sessionId, terminalId, cols, rows),
          catch: (err) => mapPtyError(err, "Failed to resize terminal")
        }),
      clearTerminal: (sessionId, terminalId) =>
        Effect.try({
          try: () => manager.clearTerminal(sessionId, terminalId),
          catch: (err) => mapPtyError(err, "Failed to clear terminal")
        }),
      closeTerminal: (sessionId, terminalId) =>
        Effect.tryPromise({
          try: () => manager.closeTerminal(sessionId, terminalId),
          catch: (err) => mapPtyError(err, "Failed to close terminal")
        }),
      pollEvents: (sessionId, terminalId, pollOpts) =>
        Effect.tryPromise({
          try: () => manager.pollEvents(sessionId, terminalId, pollOpts),
          catch: (err) => mapPtyError(err, "Failed to poll terminal")
        }),
      subscribe: (sessionId, terminalId, listener, subOpts) =>
        Effect.try({
          try: () => manager.subscribe(sessionId, terminalId, listener, subOpts),
          catch: (err) => mapPtyError(err, "Failed to subscribe to terminal")
        }),
      disposeAll: () => Effect.promise(() => manager.disposeAll())
    })
  }

  static readonly makeUnattached = (): TerminalServiceApi => {
    const fail = () => Effect.fail(new TerminalError(UNATTACHED_PTY_MESSAGE, 503, "pty_unattached"))
    return TerminalService.of({
      attached: false,
      root: "",
      listTerminals: fail,
      createTerminal: fail,
      getSnapshot: fail,
      writeInput: fail,
      resizeTerminal: fail,
      clearTerminal: fail,
      closeTerminal: fail,
      pollEvents: fail,
      subscribe: fail,
      disposeAll: () => Effect.void
    })
  }

  static readonly layerFromEnv = Layer.effect(
    TerminalService,
    Effect.acquireRelease(
      Effect.sync(() => {
        const explicitCwd = (process.env["OA_SPIKE_CWD"] ?? "").trim()
        if (explicitCwd.length > 0) {
          return TerminalService.makeLocal(explicitCwd)
        }
        // Never spawn local interactive shells inside Vercel Serverless Functions
        if (process.env["VERCEL"] === "1") {
          return TerminalService.makeUnattached()
        }
        return TerminalService.makeLocal(process.cwd())
      }),
      (svc) => svc.disposeAll()
    )
  )

  static readonly layerAt = (
    root: string,
    opts?: Omit<HostPtyManagerOptions, "plane"> | undefined
  ) =>
    Layer.effect(
      TerminalService,
      Effect.acquireRelease(
        Effect.sync(() => TerminalService.makeLocal(root, opts)),
        (svc) => svc.disposeAll()
      )
    )

  static readonly layerUnattached = Layer.succeed(TerminalService, TerminalService.makeUnattached())
}
