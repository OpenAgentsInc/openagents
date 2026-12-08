// Firm reason: 6 (Approved apps/web strict TypeScript standalone desktop-host-bridge module: relay-convex, #14322).
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  Clock,
  Data,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  FiberMap,
  Option,
  Schedule,
  Semaphore
} from "effect"
import type { DesktopChatsOptions } from "@openagentsinc/shared/node/desktop-chat-history.ts"
import { desktopBridgeRuntime } from "./bridge-runtime.ts"
import { asObj, isObj, type UnknownRecord } from "./bridge-types.ts"
import {
  DESKTOP_CHATS_CAPABILITY,
  INLINE_PREVIEW_BYTES,
  MAX_CONVEX_CAPTURE_BYTES,
  MAX_OUTPUT_BYTES,
  SYNC_TOKEN_REFRESH_LEEWAY_MS,
  buildSanitizedDesktopChildEnv,
  computeDefaultMaxRuns,
  createHostTelemetryCollector,
  isRealPathAllowed,
  sliceUtf8Bytes,
  utf8ByteLength,
  type DesktopBridgeParsedArgs
} from "./constants-and-env.ts"
import { acquireSyncToken, executeDesktopPreviewCommand } from "./preview.ts"
import {
  executeDesktopWorktreeCommand,
  resolveManagedWorktreeRoot,
  type WorktreeOptions
} from "./worktree.ts"
import { executeDesktopChatsCommand, probeLocalProviderClis } from "./cli-and-chats.ts"
import { executeDesktopWorkspaceCommand } from "./workspace-handler.ts"
import { executeDesktopHandoffCommand } from "./handoff.ts"
import { executeDesktopAcpRuntimeCommand } from "./acp-runtimes.ts"
import { executeDesktopProviderTurnCommand } from "./provider-turn.ts"

export interface BoundedCommandResult {
  readonly status: "completed" | "timeout" | "failed"
  readonly exitCode: number | null
  readonly signal: string | null
  readonly stdout: string
  readonly stderr: string
  readonly truncated: boolean
  readonly durationMs: number
  readonly error?: string
}

export interface RunCommandResult {
  readonly status: string
  readonly exitCode?: number | null | undefined
  readonly signal?: string | null | undefined
  readonly stdout: string
  readonly stderr: string
  readonly truncated?: boolean | undefined
  readonly durationMs: number
  readonly error?: string | undefined
}

export type RunCommandFn = (
  command: string,
  cwd: string,
  timeoutMs: number,
  maxCaptureBytes?: number
) => Promise<RunCommandResult>

export interface UploadDesktopBlobOptions {
  readonly convexUrl: string
  readonly generateUploadUrl: () => Promise<unknown>
  readonly payload: Buffer | string
  readonly contentType?: string | undefined
  readonly fetchImpl?: ((url: string, init?: RequestInit) => Promise<Response>) | undefined
}

export interface UploadDesktopBlobResult {
  readonly storageId: string
  readonly byteLength: number
}

export interface ExecResultInput {
  readonly status?: string | undefined
  readonly exitCode?: number | null | undefined
  readonly signal?: string | null | undefined
  readonly stdout?: string | undefined
  readonly stderr?: string | undefined
  readonly truncated?: boolean | undefined
  readonly durationMs?: number | undefined
  readonly error?: string | undefined
}

export interface PrepareCompleteExecPayloadOptions {
  readonly execId: string
  readonly result: ExecResultInput
  readonly convexUrl: string
  readonly generateUploadUrl: () => Promise<unknown>
  readonly fetchImpl?: ((url: string, init?: RequestInit) => Promise<Response>) | undefined
}

export interface CompleteExecPayload extends UnknownRecord {
  readonly execId: string
  readonly status: "completed" | "timeout" | "failed"
  readonly exitCode: number | null
  readonly signal: string | null
  readonly stdout: string
  readonly stdoutStorageId?: string
  readonly stderr: string
  readonly truncated: boolean
  readonly durationMs: number
  readonly error?: string
}

export interface ConvexSyncAuthInfo {
  readonly token: string
  readonly expiresAtMs: number
  readonly convexUrl: string
  readonly accountId?: string | undefined
  readonly sid?: string | undefined
}

export type ConvexUnsubscribeLike = (() => void) | { readonly unsubscribe: () => void }

export interface ConvexClientOptionsLike {
  readonly skipConvexDeploymentUrlCheck?: boolean
  readonly unsavedChangesWarning?: boolean
  readonly logger?: boolean
  readonly webSocketConstructor?: typeof WebSocket
}

export interface ConvexRelayClient<TFnRef = unknown> {
  setAuth(
    fetchToken: (args: { forceRefreshToken: boolean }) => Promise<string | null | undefined>,
    onChange?: (isAuthenticated: boolean) => void
  ): void
  mutation(fnRef: TFnRef, args: Record<string, unknown>): Promise<unknown>
  onUpdate(
    fnRef: TFnRef,
    args: Record<string, unknown>,
    callback: (items: Array<Record<string, unknown>>) => void,
    onError?: (err: Error) => void
  ): ConvexUnsubscribeLike
  close(): Promise<void>
}

export interface RunConvexRelayOptions<TFnRef = unknown> {
  readonly opts: DesktopBridgeParsedArgs
  readonly syncAuth: ConvexSyncAuthInfo
  readonly hostId: string
  readonly realRoots: ReadonlyArray<string>
  readonly generation: number
  readonly fetchImpl?: typeof fetch | undefined
  readonly createClientImpl?:
    | ((convexUrl: string, options: ConvexClientOptionsLike) => ConvexRelayClient<TFnRef>)
    | null
    | undefined
  readonly makeFunctionRefImpl?: ((name: string) => TFnRef) | null | undefined
  readonly runCommandImpl?: RunCommandFn | undefined
  readonly chatHistoryOpts?: DesktopChatsOptions | undefined
  readonly worktreeOpts?: WorktreeOptions | undefined
  readonly authTimeoutMs?: number | undefined
}

export type ConvexRelayOutcome =
  | {
      readonly started: false
      readonly reason: "convex_browser_unavailable" | "convex_auth_failed"
    }
  | {
      readonly started: true
      readonly hostId: string
      readonly grantId: string
      readonly epoch: number
    }

export class DesktopBridgeError extends Data.TaggedError("DesktopBridgeError")<{
  readonly message: string
  readonly cause?: unknown
  readonly status?: number | undefined
}> {}

const formatBridgeError = (err: unknown): string =>
  err instanceof Error ? err.message : String(err)

const toBridgeError = (err: unknown): DesktopBridgeError =>
  err instanceof DesktopBridgeError
    ? err
    : new DesktopBridgeError({ message: formatBridgeError(err), cause: err })

export const runBoundedCommandEffect = (
  command: string,
  cwd: string,
  timeoutMs: number,
  maxCaptureBytes = MAX_OUTPUT_BYTES
): Effect.Effect<BoundedCommandResult> =>
  Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis
    const isWin = process.platform === "win32"
    const shell = isWin ? process.env["COMSPEC"] || "cmd.exe" : "/bin/sh"
    const args = isWin ? ["/d", "/s", "/c", command] : ["-lc", command]

    let stdoutBytes = 0
    let stderrBytes = 0
    const stdoutChunks: Array<Buffer> = []
    const stderrChunks: Array<Buffer> = []
    let truncated = false
    let timedOut = false

    const child = spawn(shell, args, {
      cwd,
      detached: !isWin,
      stdio: ["ignore", "pipe", "pipe"],
      env: buildSanitizedDesktopChildEnv(process.env, {
        SSH_CONNECTION: "1"
      })
    })

    const killTreeEffect = (sig: NodeJS.Signals): Effect.Effect<void> =>
      Effect.try({
        try: () => {
          if (!isWin && child.pid) process.kill(-child.pid, sig)
          else child.kill(sig)
        },
        catch: (err) => formatBridgeError(err)
      }).pipe(
        Effect.catch((reason) =>
          Effect.logDebug(`[desktop-bridge] killTree(${sig}) ignored (process exited): ${reason}`)
        )
      )

    const timeoutFiber = yield* Effect.forkChild(
      Effect.sleep(Duration.millis(Math.max(0, timeoutMs))).pipe(
        Effect.andThen(
          Effect.sync(() => {
            timedOut = true
          })
        ),
        Effect.andThen(killTreeEffect("SIGTERM")),
        Effect.andThen(Effect.sleep(Duration.millis(2_000))),
        Effect.andThen(killTreeEffect("SIGKILL"))
      )
    )

    const outcome = yield* Effect.callback<{
      readonly kind: "error" | "close"
      readonly code: number | null
      readonly signal: NodeJS.Signals | null
      readonly errorMessage?: string
    }>((resume) => {
      let settled = false
      const cleanup = (): void => {
        child.stdout.off("data", onStdout)
        child.stderr.off("data", onStderr)
        child.off("error", onError)
        child.off("close", onClose)
      }

      const onStdout = (chunk: Buffer | string): void => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        if (stdoutBytes + buf.length <= maxCaptureBytes) {
          stdoutChunks.push(buf)
          stdoutBytes += buf.length
        } else {
          const remain = maxCaptureBytes - stdoutBytes
          if (remain > 0) {
            stdoutChunks.push(buf.subarray(0, remain))
            stdoutBytes += remain
          }
          truncated = true
        }
      }

      const onStderr = (chunk: Buffer | string): void => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        if (stderrBytes + buf.length <= maxCaptureBytes) {
          stderrChunks.push(buf)
          stderrBytes += buf.length
        } else {
          const remain = maxCaptureBytes - stderrBytes
          if (remain > 0) {
            stderrChunks.push(buf.subarray(0, remain))
            stderrBytes += remain
          }
          truncated = true
        }
      }

      const onError = (err: Error): void => {
        if (settled) return
        settled = true
        cleanup()
        resume(
          Effect.succeed({
            kind: "error",
            code: null,
            signal: null,
            errorMessage: err.message
          })
        )
      }

      const onClose = (code: number | null, signal: NodeJS.Signals | null): void => {
        if (settled) return
        settled = true
        cleanup()
        resume(
          Effect.succeed({
            kind: "close",
            code,
            signal
          })
        )
      }

      child.stdout.on("data", onStdout)
      child.stderr.on("data", onStderr)
      child.on("error", onError)
      child.on("close", onClose)

      return Effect.sync(() => {
        settled = true
        cleanup()
      }).pipe(Effect.andThen(killTreeEffect("SIGTERM")))
    }).pipe(Effect.ensuring(Fiber.interrupt(timeoutFiber)))

    const durationMs = Math.max(0, (yield* Clock.currentTimeMillis) - startedAt)
    const stdout = Buffer.concat(stdoutChunks).toString("utf8")
    const stderr = Buffer.concat(stderrChunks).toString("utf8")

    if (outcome.kind === "error") {
      const errorMessage = outcome.errorMessage ?? "spawn error"
      return {
        status: "failed" as const,
        exitCode: null,
        signal: null,
        stdout,
        stderr: `${stderr}\n${errorMessage}`.trim(),
        truncated,
        durationMs,
        error: errorMessage
      }
    }

    if (timedOut) {
      return {
        status: "timeout" as const,
        exitCode: outcome.code,
        signal: outcome.signal || "SIGTERM",
        stdout,
        stderr: `${stderr}\n[desktop-host-bridge: command timed out after ${timeoutMs}ms]`.trim(),
        truncated,
        durationMs,
        error: `Command timed out after ${timeoutMs}ms`
      }
    }

    return {
      status: "completed" as const,
      exitCode: outcome.code,
      signal: outcome.signal || null,
      stdout,
      stderr,
      truncated,
      durationMs
    }
  })

export const runBoundedCommand = (
  command: string,
  cwd: string,
  timeoutMs: number,
  maxCaptureBytes = MAX_OUTPUT_BYTES
): Promise<BoundedCommandResult> =>
  desktopBridgeRuntime.runPromise(runBoundedCommandEffect(command, cwd, timeoutMs, maxCaptureBytes))

export const uploadDesktopBlobToConvexEffect = ({
  convexUrl,
  generateUploadUrl,
  payload,
  contentType = "text/plain; charset=utf-8",
  fetchImpl = fetch
}: UploadDesktopBlobOptions): Effect.Effect<UploadDesktopBlobResult, DesktopBridgeError> =>
  Effect.gen(function* () {
    const rawUploadUrl = yield* Effect.tryPromise({
      try: () => generateUploadUrl(),
      catch: toBridgeError
    })
    if (typeof rawUploadUrl !== "string" || rawUploadUrl.trim().length === 0) {
      return yield* Effect.fail(
        new DesktopBridgeError({ message: "events:generateUploadUrl returned empty URL" })
      )
    }
    const uploadUrl =
      rawUploadUrl.startsWith("http://") || rawUploadUrl.startsWith("https://")
        ? rawUploadUrl
        : `${convexUrl.replace(/\/+$/, "")}${rawUploadUrl.startsWith("/") ? "" : "/"}${rawUploadUrl}`

    const bytes = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), "utf8")
    const res = yield* Effect.tryPromise({
      try: () =>
        fetchImpl(uploadUrl, {
          method: "POST",
          headers: { "content-type": contentType },
          body: new Uint8Array(bytes)
        }),
      catch: toBridgeError
    })
    if (!res.ok) {
      return yield* Effect.fail(
        new DesktopBridgeError({ message: `Convex storage upload failed (HTTP ${res.status})` })
      )
    }
    const body: unknown = yield* Effect.tryPromise({
      try: () => res.json(),
      catch: toBridgeError
    })
    const bodyObj = asObj(body)
    const storageId = bodyObj["storageId"]
    if (!isObj(body) || typeof storageId !== "string" || storageId.length === 0) {
      return yield* Effect.fail(
        new DesktopBridgeError({ message: "Convex storage upload response missing storageId" })
      )
    }
    return { storageId, byteLength: bytes.byteLength }
  })

export const uploadDesktopBlobToConvex = (
  options: UploadDesktopBlobOptions
): Promise<UploadDesktopBlobResult> =>
  desktopBridgeRuntime.runPromise(uploadDesktopBlobToConvexEffect(options))

export const prepareCompleteExecPayloadEffect = ({
  execId,
  result,
  convexUrl,
  generateUploadUrl,
  fetchImpl = fetch
}: PrepareCompleteExecPayloadOptions): Effect.Effect<CompleteExecPayload> =>
  Effect.gen(function* () {
    const rawStdout = String(result.stdout || "")
    const rawStderr = String(result.stderr || "")
    const stdoutBytes = utf8ByteLength(rawStdout)
    const stderrBytes = utf8ByteLength(rawStderr)

    let inlineStdout = rawStdout
    let inlineStderr = rawStderr
    let stdoutStorageId: string | undefined = undefined
    let truncated = Boolean(result.truncated)

    if (stdoutBytes > MAX_OUTPUT_BYTES || stderrBytes > MAX_OUTPUT_BYTES) {
      const uploadAsJson = stderrBytes > MAX_OUTPUT_BYTES
      const blobContent = uploadAsJson
        ? JSON.stringify({ stdout: rawStdout, stderr: rawStderr })
        : rawStdout
      const contentType = uploadAsJson
        ? "application/json; charset=utf-8"
        : "text/plain; charset=utf-8"

      const uploaded = yield* uploadDesktopBlobToConvexEffect({
        convexUrl,
        generateUploadUrl,
        payload: blobContent,
        contentType,
        fetchImpl
      }).pipe(
        Effect.matchEffect({
          onFailure: (err) =>
            Effect.logDebug(
              `[desktop-bridge] Convex storage offload failed; truncating inline output: ${err.message}`
            ).pipe(Effect.as(null as UploadDesktopBlobResult | null)),
          onSuccess: (res) => Effect.succeed<UploadDesktopBlobResult | null>(res)
        })
      )

      if (uploaded) {
        stdoutStorageId = uploaded.storageId
        if (stdoutBytes > MAX_OUTPUT_BYTES) {
          const notice = `\n[desktop-host-bridge: ${stdoutBytes} bytes offloaded to Convex storage ${uploaded.storageId}]`
          inlineStdout = `${sliceUtf8Bytes(rawStdout, Math.max(512, INLINE_PREVIEW_BYTES - utf8ByteLength(notice)))}${notice}`
        }
        if (stderrBytes > MAX_OUTPUT_BYTES) {
          const notice = `\n[desktop-host-bridge: ${stderrBytes} bytes offloaded to Convex storage ${uploaded.storageId}]`
          inlineStderr = `${sliceUtf8Bytes(rawStderr, Math.max(512, INLINE_PREVIEW_BYTES - utf8ByteLength(notice)))}${notice}`
        }
      } else {
        // If storage upload fails, fall back safely to strict 256 KiB truncation so mutation never rejects
        if (stdoutBytes > MAX_OUTPUT_BYTES) {
          inlineStdout = sliceUtf8Bytes(rawStdout, MAX_OUTPUT_BYTES)
          truncated = true
        }
        if (stderrBytes > MAX_OUTPUT_BYTES) {
          inlineStderr = sliceUtf8Bytes(rawStderr, MAX_OUTPUT_BYTES)
          truncated = true
        }
      }
    }

    return {
      execId,
      status:
        result.status === "timeout"
          ? ("timeout" as const)
          : result.status === "failed"
            ? ("failed" as const)
            : ("completed" as const),
      exitCode: typeof result.exitCode === "number" ? result.exitCode : null,
      signal: typeof result.signal === "string" ? result.signal : null,
      stdout: inlineStdout,
      ...(stdoutStorageId ? { stdoutStorageId } : {}),
      stderr: inlineStderr,
      truncated,
      durationMs: typeof result.durationMs === "number" ? result.durationMs : 0,
      ...(result.error ? { error: String(result.error) } : {})
    }
  })

export const prepareCompleteExecPayload = (
  options: PrepareCompleteExecPayloadOptions
): Promise<CompleteExecPayload> =>
  desktopBridgeRuntime.runPromise(prepareCompleteExecPayloadEffect(options))

interface LoadedConvexModules {
  readonly ConvexClient: typeof import("convex/browser").ConvexClient
  readonly makeFunctionReference: typeof import("convex/server").makeFunctionReference
}

const loadConvexModulesEffect = (): Effect.Effect<LoadedConvexModules | null> =>
  Effect.tryPromise({
    try: async () => {
      const [browserMod, serverMod] = await Promise.all([
        import("convex/browser"),
        import("convex/server")
      ])
      if (
        typeof browserMod.ConvexClient === "function" &&
        typeof serverMod.makeFunctionReference === "function"
      ) {
        return {
          ConvexClient: browserMod.ConvexClient,
          makeFunctionReference: serverMod.makeFunctionReference
        }
      }
      return null
    },
    catch: (err) => formatBridgeError(err)
  }).pipe(
    Effect.catch((reason) =>
      Effect.logDebug(`[desktop-bridge] convex/browser modules unavailable: ${reason}`).pipe(
        Effect.as(null as LoadedConvexModules | null)
      )
    )
  )

export const writeStateFileIfConfigured = (
  opts: { readonly stateFile?: string | undefined },
  payload: UnknownRecord
): void => {
  if (!opts.stateFile) return
  fs.writeFileSync(opts.stateFile, JSON.stringify(payload, null, 2), { mode: 0o600 })
}

export const runConvexRelayEffect = <TFnRef = unknown>({
  opts,
  syncAuth,
  hostId,
  realRoots,
  generation,
  fetchImpl = fetch,
  createClientImpl = null,
  makeFunctionRefImpl = null,
  runCommandImpl = runBoundedCommand,
  chatHistoryOpts = undefined,
  worktreeOpts = undefined,
  authTimeoutMs = 12_000
}: RunConvexRelayOptions<TFnRef>): Effect.Effect<ConvexRelayOutcome, DesktopBridgeError> =>
  Effect.scoped(
    Effect.gen(function* () {
      const ctx = yield* Effect.context<never>()
      const runFork = Effect.runForkWith(ctx)
      const runPromise = Effect.runPromiseWith(ctx)

      let ConvexClientCtor: typeof import("convex/browser").ConvexClient | null = null
      let makeFnRef: ((name: string) => TFnRef) | null = makeFunctionRefImpl
      if (!createClientImpl || !makeFnRef) {
        const loaded = yield* loadConvexModulesEffect()
        if (!loaded) {
          return { started: false as const, reason: "convex_browser_unavailable" as const }
        }
        ConvexClientCtor = loaded.ConvexClient
        if (!makeFnRef) {
          makeFnRef = loaded.makeFunctionReference as unknown as (name: string) => TFnRef
        }
      }
      if (!makeFnRef) {
        return { started: false as const, reason: "convex_browser_unavailable" as const }
      }

      let cachedToken = syncAuth.token
      let cachedExpiresAtMs = syncAuth.expiresAtMs
      let stopping = false

      const wsCtor = typeof globalThis.WebSocket === "function" ? globalThis.WebSocket : undefined
      const clientOpts: ConvexClientOptionsLike = {
        skipConvexDeploymentUrlCheck: true,
        unsavedChangesWarning: false,
        logger: false,
        ...(wsCtor ? { webSocketConstructor: wsCtor } : {})
      }
      let client: ConvexRelayClient<TFnRef>
      if (createClientImpl) {
        client = createClientImpl(syncAuth.convexUrl, clientOpts)
      } else if (ConvexClientCtor) {
        client = new ConvexClientCtor(
          syncAuth.convexUrl,
          clientOpts
        ) as unknown as ConvexRelayClient<TFnRef>
      } else {
        return { started: false as const, reason: "convex_browser_unavailable" as const }
      }

      const closeClientSafeEffect = (): Effect.Effect<void> =>
        Effect.tryPromise({
          try: () => client.close(),
          catch: (err) => formatBridgeError(err)
        }).pipe(
          Effect.catch((reason) =>
            Effect.logDebug(`[desktop-bridge] Convex client close ignored: ${reason}`)
          )
        )

      const mutateEffect = (
        fnRef: TFnRef,
        args: Record<string, unknown>
      ): Effect.Effect<unknown, DesktopBridgeError> =>
        Effect.tryPromise({
          try: () => client.mutation(fnRef, args),
          catch: toBridgeError
        })

      const fetchFreshTokenEffect = ({
        forceRefreshToken
      }: {
        forceRefreshToken?: boolean | undefined
      } = {}): Effect.Effect<string | null> =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis
          if (
            !forceRefreshToken &&
            cachedToken &&
            now < cachedExpiresAtMs - SYNC_TOKEN_REFRESH_LEEWAY_MS
          ) {
            return cachedToken
          }
          const refreshed = yield* Effect.tryPromise({
            try: () => acquireSyncToken(opts, fetchImpl),
            catch: (err) => formatBridgeError(err)
          }).pipe(
            Effect.catch((reason) =>
              Effect.succeed({ ok: false as const, reason } as const)
            )
          )
          if (!refreshed.ok || typeof refreshed.token !== "string") {
            const reason =
              "reason" in refreshed && typeof refreshed.reason === "string"
                ? refreshed.reason
                : "unknown"
            yield* Effect.logWarning(`[desktop-bridge] sync-token refresh failed (${reason})`)
            return null
          }
          cachedToken = refreshed.token
          const refreshedNow = yield* Clock.currentTimeMillis
          cachedExpiresAtMs =
            typeof refreshed.expiresAtMs === "number"
              ? refreshed.expiresAtMs
              : refreshedNow + 9 * 60_000
          return cachedToken
        })

      const fetchFreshToken = (args: { forceRefreshToken?: boolean | undefined } = {}) =>
        runPromise(fetchFreshTokenEffect(args))

      const authDeferred = yield* Deferred.make<boolean>()
      let authSettled = false
      client.setAuth(fetchFreshToken, (isAuthenticated: boolean) => {
        if (!authSettled) {
          authSettled = true
          Deferred.doneUnsafe(authDeferred, Exit.succeed(Boolean(isAuthenticated)))
        } else if (!isAuthenticated && !stopping) {
          runFork(Effect.logWarning("[desktop-bridge] Convex auth dropped; awaiting JWT refresh…"))
        }
      })

      const authOpt = yield* Deferred.await(authDeferred).pipe(
        Effect.timeoutOption(Duration.millis(Math.max(1, authTimeoutMs)))
      )
      const authOk = Option.getOrElse(authOpt, () => false)
      if (!authOk) {
        yield* closeClientSafeEffect()
        return { started: false as const, reason: "convex_auth_failed" as const }
      }

      const refRegisterHost = makeFnRef("desktop:registerHost")
      const refHeartbeatHost = makeFnRef("desktop:heartbeatHost")
      const refIssueGrant = makeFnRef("desktop:issueGrant")
      const refRevokeHost = makeFnRef("desktop:revokeHost")
      const refPendingForHost = makeFnRef("desktop:pendingForHost")
      const refClaimExec = makeFnRef("desktop:claimExec")
      const refCompleteExec = makeFnRef("desktop:completeExec")
      const refGenerateUploadUrl = makeFnRef("events:generateUploadUrl")
      const refSyncLocalDiscovered = makeFnRef("providerAccounts:syncLocalDiscovered")

      const maxRuns = Math.max(1, Math.min(16, Number(opts.maxRuns) || computeDefaultMaxRuns()))
      const collectCapabilities = createHostTelemetryCollector(realRoots, maxRuns, {
        allowChatHistory: Boolean(opts.allowChatHistory),
        hostId,
        hostLabel: opts.label
      })
      const managedWorktreeRoot = resolveManagedWorktreeRoot(worktreeOpts)
      const grantWorkspaceRoots = realRoots.includes(managedWorktreeRoot)
        ? [...realRoots]
        : [...realRoots, managedWorktreeRoot]
      const admittedWorktreeRoots = new Set<string>()
      let activeExecCount = 0
      let lastDiscoveredFingerprint = ""

      const refreshLocalModelsSafeEffect = (): Effect.Effect<void> => {
        const refresh = collectCapabilities.refreshLocalModels
        if (!refresh) return Effect.void
        return Effect.tryPromise({
          try: () => refresh(),
          catch: (err) => formatBridgeError(err)
        }).pipe(
          Effect.asVoid,
          Effect.catch((reason) =>
            Effect.logDebug(`[desktop-bridge] refreshLocalModels ignored: ${reason}`)
          )
        )
      }

      const syncDiscoveredLocalAccountsConvexEffect = (): Effect.Effect<void> =>
        Effect.gen(function* () {
          const discovered = probeLocalProviderClis({
            hostId,
            hostLabel: opts.label
          })
          const payloadAccounts = discovered.accounts.map((a) => ({
            providerAccountId: a.providerAccountId,
            provider: a.provider,
            label: a.label,
            identitySummary: a.identitySummary,
            availableModels: a.availableModels,
            status: a.status,
            ...(a.statusDetail ? { statusDetail: a.statusDetail } : {})
          }))
          const fingerprint = JSON.stringify(payloadAccounts)
          if (fingerprint === lastDiscoveredFingerprint) return
          yield* mutateEffect(refSyncLocalDiscovered, {
            desktopHostId: hostId,
            hostLabel: opts.label,
            accounts: payloadAccounts
          })
          lastDiscoveredFingerprint = fingerprint
        }).pipe(
          Effect.catch((err) =>
            Effect.logDebug(
              `[desktop-bridge] syncLocalDiscovered skipped (non-fatal): ${formatBridgeError(err)}`
            )
          )
        )

      const readLocalSwarmSummaryForRelay = (): UnknownRecord | undefined => {
        try {
          const modelsRoot =
            process.env["OPENAGENTS_MODELS_DIR"]?.trim() ||
            path.join(os.homedir(), ".openagents", "models")
          const summaryPath = path.join(modelsRoot, "swarm-summary.json")
          if (!fs.existsSync(summaryPath)) return undefined
          const st = fs.statSync(summaryPath)
          if (!st.isFile() || st.size <= 0 || st.size > 65_536) return undefined
          const raw: unknown = JSON.parse(fs.readFileSync(summaryPath, "utf8"))
          if (!isObj(raw) || typeof raw["enabled"] !== "boolean" || !Array.isArray(raw["torrents"])) {
            return undefined
          }
          return raw
        } catch {
          return undefined
        }
      }

      yield* refreshLocalModelsSafeEffect()
      const initialSwarmSummary = readLocalSwarmSummaryForRelay()
      const rawHostDoc = yield* mutateEffect(refRegisterHost, {
        hostId,
        label: opts.label,
        hostname: os.hostname(),
        platform: process.platform,
        arch: process.arch,
        generation,
        workspaceRoots: grantWorkspaceRoots,
        capabilities: collectCapabilities(0),
        ...(initialSwarmSummary !== undefined ? { swarmSummary: initialSwarmSummary } : {})
      })
      const hostDoc = asObj(rawHostDoc)

      const rawGrantDoc = yield* mutateEffect(refIssueGrant, {
        hostId,
        rights: opts.allowChatHistory ? ["consult_read", "terminal"] : ["terminal"],
        workspaceRoots: grantWorkspaceRoots,
        ttlSeconds: opts.ttlSeconds
      })
      const grantDoc = asObj(rawGrantDoc)

      yield* syncDiscoveredLocalAccountsConvexEffect()

      const fallbackEpoch = typeof hostDoc["epoch"] === "number" ? hostDoc["epoch"] : 1
      let currentEpoch = typeof grantDoc["epoch"] === "number" ? grantDoc["epoch"] : fallbackEpoch
      const activeGrantId =
        typeof grantDoc["grantId"] === "string"
          ? grantDoc["grantId"]
          : String(grantDoc["grantId"] ?? "")
      const activeGrantEpoch = grantDoc["epoch"]

      writeStateFileIfConfigured(opts, {
        transport: "convex",
        convexUrl: syncAuth.convexUrl,
        hostId,
        grantId: activeGrantId,
        epoch: currentEpoch,
        origin: opts.origin,
        workspaceRoots: realRoots,
        startedAtMs: yield* Clock.currentTimeMillis
      })

      yield* Effect.logInfo(
        `[desktop-bridge] connected (convex) url=${syncAuth.convexUrl} host=${hostId.slice(0, 16)}… grant=${activeGrantId} epoch=${currentEpoch}`
      )
      yield* Effect.logInfo(`[desktop-bridge] admitted NIP-WS roots: ${realRoots.join(", ")}`)
      if (opts.allowChatHistory) {
        yield* Effect.logInfo(
          `[desktop-bridge] opt-in read-only chat history enabled (${DESKTOP_CHATS_CAPABILITY})`
        )
      }

      let unsubPending: ConvexUnsubscribeLike | null = null
      const doneDeferred = yield* Deferred.make<void>()
      const execFibers = yield* FiberMap.make<string>()
      const execSemaphore = yield* Semaphore.make(maxRuns)

      const publishHeartbeatEffect = (): Effect.Effect<void> =>
        Effect.gen(function* () {
          if (stopping) return
          yield* refreshLocalModelsSafeEffect()
          const hbSwarmSummary = readLocalSwarmSummaryForRelay()
          const rawHb = yield* mutateEffect(refHeartbeatHost, {
            hostId,
            capabilities: collectCapabilities(activeExecCount),
            ...(hbSwarmSummary !== undefined ? { swarmSummary: hbSwarmSummary } : {})
          })
          const hb = asObj(rawHb)
          const hbEpoch = hb["epoch"]
          if (isObj(rawHb) && typeof hbEpoch === "number" && hbEpoch > currentEpoch) {
            yield* Effect.logInfo(
              `[desktop-bridge] host epoch bumped remotely (${currentEpoch} -> ${hbEpoch}); local grant ${activeGrantId} revoked.`
            )
            currentEpoch = hbEpoch
          }
          yield* syncDiscoveredLocalAccountsConvexEffect()
        }).pipe(
          Effect.catch((err) =>
            stopping
              ? Effect.void
              : Effect.logWarning(
                  `[desktop-bridge] heartbeatHost failed: ${formatBridgeError(err)}`
                )
          )
        )

      const heartbeatInterval = Duration.millis(Math.max(1, opts.heartbeatMs))
      const heartbeatFiber = yield* Effect.forkScoped(
        Effect.sleep(heartbeatInterval).pipe(
          Effect.andThen(
            Effect.repeat(publishHeartbeatEffect(), Schedule.spaced(heartbeatInterval))
          )
        )
      )

      const cleanupAndStopEffect = (reason: string, exitProcess = false): Effect.Effect<void> =>
        Effect.gen(function* () {
          if (stopping) return
          stopping = true
          yield* Fiber.interrupt(heartbeatFiber)
          yield* Effect.try({
            try: () => {
              if (typeof unsubPending === "function") unsubPending()
              else if (unsubPending && typeof unsubPending.unsubscribe === "function") {
                unsubPending.unsubscribe()
              }
            },
            catch: (err) => formatBridgeError(err)
          }).pipe(
            Effect.catch((errReason) =>
              Effect.logDebug(`[desktop-bridge] unsubscribe ignored: ${errReason}`)
            )
          )
          yield* mutateEffect(refRevokeHost, { hostId, reason }).pipe(
            Effect.asVoid,
            Effect.catch((err) =>
              Effect.logDebug(
                `[desktop-bridge] best-effort revokeHost failed on exit: ${formatBridgeError(err)}`
              )
            )
          )
          yield* closeClientSafeEffect()
          Deferred.doneUnsafe(doneDeferred, Exit.void)
          if (exitProcess) {
            process.exit(0)
          }
        })

      yield* Effect.addFinalizer(() =>
        stopping
          ? Effect.void
          : cleanupAndStopEffect("desktop-bridge scope closed", false)
      )

      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const onSigInt = (): void => {
            runFork(
              Effect.logInfo(
                "[desktop-bridge] SIGINT received — revoking NIP-HOST grant and closing Convex socket…"
              ).pipe(Effect.andThen(cleanupAndStopEffect("desktop-bridge shutdown (SIGINT)", true)))
            )
          }
          const onSigTerm = (): void => {
            runFork(
              Effect.logInfo(
                "[desktop-bridge] SIGTERM received — revoking NIP-HOST grant and closing Convex socket…"
              ).pipe(
                Effect.andThen(cleanupAndStopEffect("desktop-bridge shutdown (SIGTERM)", true))
              )
            )
          }
          process.on("SIGINT", onSigInt)
          process.on("SIGTERM", onSigTerm)
          return { onSigInt, onSigTerm }
        }),
        ({ onSigInt, onSigTerm }) =>
          Effect.sync(() => {
            process.removeListener("SIGINT", onSigInt)
            process.removeListener("SIGTERM", onSigTerm)
          })
      )

      const seenExecIds = new Set<string>()
      let pendingExecCount = 0

      const processExecEffect = (exec: UnknownRecord): Effect.Effect<void, DesktopBridgeError> =>
        Effect.gen(function* () {
          const rawExecId = exec["execId"]
          if (stopping || typeof rawExecId !== "string" || !rawExecId) return
          const execId = rawExecId

          const claimedOpt = yield* mutateEffect(refClaimExec, { execId, claimedBy: hostId }).pipe(
            Effect.matchEffect({
              onFailure: (err) =>
                Effect.logWarning(
                  `[desktop-bridge] claimExec skipped exec=${execId}: ${err.message}`
                ).pipe(Effect.as(Option.none<unknown>())),
              onSuccess: (val) => Effect.succeed(Option.some(val))
            })
          )
          if (Option.isNone(claimedOpt)) return

          const claimed = claimedOpt.value
          const req: UnknownRecord = isObj(claimed) ? claimed : exec
          // Independent desktop-side NIP-HOST + NIP-WS verification before executing anything
          if (
            req["grantId"] !== activeGrantId ||
            req["epoch"] !== activeGrantEpoch ||
            currentEpoch !== activeGrantEpoch
          ) {
            yield* mutateEffect(refCompleteExec, {
              execId,
              status: "refused",
              refusalCode: currentEpoch !== activeGrantEpoch ? "revoked" : "stale_epoch",
              error: "Desktop host refused request: grant or epoch mismatch."
            })
            return
          }

          const reqCommand = typeof req["command"] === "string" ? req["command"] : ""

          // Intercept opt-in read-only __oa_chats__ commands strictly in-process BEFORE NIP-WS cwd check and BEFORE any shell spawn
          const chatsOutcome = executeDesktopChatsCommand(reqCommand, {
            allowChatHistory: Boolean(opts.allowChatHistory),
            chatHistoryOpts
          })
          if (chatsOutcome !== null) {
            if (chatsOutcome.refused) {
              yield* Effect.logWarning(
                `[desktop-bridge] REFUSED ${chatsOutcome.refusalCode} exec=${execId}`
              )
              yield* mutateEffect(refCompleteExec, {
                execId,
                status: "refused",
                refusalCode: chatsOutcome.refusalCode,
                error: chatsOutcome.error
              }).pipe(
                Effect.catch(() =>
                  mutateEffect(refCompleteExec, {
                    execId,
                    status: "refused",
                    refusalCode: "forbidden",
                    error: chatsOutcome.error
                  })
                )
              )
              return
            }
            yield* Effect.logInfo(
              `[desktop-bridge] CHATS (convex) exec=${execId} exit=${String(chatsOutcome.exitCode)} duration=${chatsOutcome.durationMs}ms`
            )
            const payload = yield* prepareCompleteExecPayloadEffect({
              execId,
              result: chatsOutcome,
              convexUrl: syncAuth.convexUrl,
              generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
              fetchImpl
            })
            yield* mutateEffect(refCompleteExec, payload)
            return
          }

          // Intercept isolated per-thread __oa_worktree__ commands strictly in-process BEFORE NIP-WS cwd check and BEFORE any shell spawn
          const worktreeOutcome = yield* Effect.tryPromise({
            try: () =>
              executeDesktopWorktreeCommand(reqCommand, {
                realRoots,
                ...(worktreeOpts !== undefined ? { worktreeOpts } : {}),
                onAdmitWorktree: (wtRealPath: string) => {
                  admittedWorktreeRoots.add(wtRealPath)
                },
                onRevokeWorktree: (wtRealPath: string) => {
                  admittedWorktreeRoots.delete(wtRealPath)
                }
              }),
            catch: toBridgeError
          })
          if (worktreeOutcome !== null) {
            yield* Effect.logInfo(
              `[desktop-bridge] WORKTREE (convex) exec=${execId} exit=${String(worktreeOutcome.exitCode)} duration=${worktreeOutcome.durationMs}ms`
            )
            const payload = yield* prepareCompleteExecPayloadEffect({
              execId,
              result: worktreeOutcome,
              convexUrl: syncAuth.convexUrl,
              generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
              fetchImpl
            })
            yield* mutateEffect(refCompleteExec, payload)
            return
          }

          // Intercept read-only __oa_workspace__ commands strictly in-process BEFORE NIP-WS cwd check and BEFORE any shell spawn
          const workspaceOutcome = yield* Effect.tryPromise({
            try: () =>
              executeDesktopWorkspaceCommand(reqCommand, {
                realRoots: [...realRoots],
                admittedWorktreeRoots: Array.from(admittedWorktreeRoots),
                ...(worktreeOpts !== undefined ? { worktreeOpts } : {})
              }),
            catch: toBridgeError
          })
          if (workspaceOutcome !== null) {
            yield* Effect.logInfo(
              `[desktop-bridge] WORKSPACE (convex) exec=${execId} exit=${String(workspaceOutcome.exitCode)} duration=${workspaceOutcome.durationMs}ms`
            )
            const payload = yield* prepareCompleteExecPayloadEffect({
              execId,
              result: workspaceOutcome,
              convexUrl: syncAuth.convexUrl,
              generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
              fetchImpl
            })
            yield* mutateEffect(refCompleteExec, payload)
            return
          }

          // Intercept Cloud ↔ Local __oa_handoff__ git snapshot/apply commands strictly in-process BEFORE NIP-WS cwd check and BEFORE any shell spawn
          const handoffOutcome = yield* Effect.tryPromise({
            try: () =>
              executeDesktopHandoffCommand(reqCommand, {
                realRoots,
                admittedWorktreeRoots,
                ...(worktreeOpts !== undefined ? { worktreeOpts } : {}),
                onAdmitWorktree: (wtRealPath: string) => {
                  admittedWorktreeRoots.add(wtRealPath)
                }
              }),
            catch: toBridgeError
          })
          if (handoffOutcome !== null) {
            yield* Effect.logInfo(
              `[desktop-bridge] HANDOFF (convex) exec=${execId} exit=${String(handoffOutcome.exitCode)} duration=${handoffOutcome.durationMs}ms`
            )
            const payload = yield* prepareCompleteExecPayloadEffect({
              execId,
              result: handoffOutcome,
              convexUrl: syncAuth.convexUrl,
              generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
              fetchImpl
            })
            yield* mutateEffect(refCompleteExec, payload)
            return
          }

          // Intercept loopback-only __oa_preview__ commands strictly in-process BEFORE NIP-WS cwd check and BEFORE any shell spawn (#35)
          const previewOutcome = yield* Effect.tryPromise({
            try: () => executeDesktopPreviewCommand(reqCommand, { fetchImpl }),
            catch: toBridgeError
          })
          if (previewOutcome !== null) {
            yield* Effect.logInfo(
              `[desktop-bridge] PREVIEW (convex) exec=${execId} exit=${String(previewOutcome.exitCode)} duration=${previewOutcome.durationMs}ms`
            )
            const payload = yield* prepareCompleteExecPayloadEffect({
              execId,
              result: previewOutcome,
              convexUrl: syncAuth.convexUrl,
              generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
              fetchImpl
            })
            yield* mutateEffect(refCompleteExec, payload)
            return
          }

          // Intercept managed ACP Registry install/probe __oa_acp_runtime__ commands strictly in-process (#44)
          const acpRuntimeOutcome = yield* Effect.tryPromise({
            try: () => executeDesktopAcpRuntimeCommand(reqCommand, { fetchImpl }),
            catch: toBridgeError
          })
          if (acpRuntimeOutcome !== null) {
            yield* Effect.logInfo(
              `[desktop-bridge] ACP_RUNTIME (convex) exec=${execId} exit=${String(acpRuntimeOutcome.exitCode)} duration=${acpRuntimeOutcome.durationMs}ms`
            )
            const payload = yield* prepareCompleteExecPayloadEffect({
              execId,
              result: acpRuntimeOutcome,
              convexUrl: syncAuth.convexUrl,
              generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
              fetchImpl
            })
            yield* mutateEffect(refCompleteExec, payload)
            return
          }

          // Intercept multi-provider local __oa_provider_turn__ commands strictly in-process BEFORE shell spawn (#28)
          const providerTurnOutcome = yield* Effect.tryPromise({
            try: () =>
              executeDesktopProviderTurnCommand(reqCommand, {
                realRoots,
                admittedWorktreeRoots,
                ...(worktreeOpts !== undefined ? { worktreeOpts } : {}),
                onAdmitWorktree: (wtRealPath: string) => {
                  admittedWorktreeRoots.add(wtRealPath)
                },
                onRevokeWorktree: (wtRealPath: string) => {
                  admittedWorktreeRoots.delete(wtRealPath)
                },
                bridgeOpts: opts,
                fetchImpl
              }),
            catch: toBridgeError
          })
          if (providerTurnOutcome !== null) {
            if (providerTurnOutcome.refused) {
              yield* mutateEffect(refCompleteExec, {
                execId,
                status: "refused",
                refusalCode: providerTurnOutcome.refusalCode || "forbidden",
                error: providerTurnOutcome.error || "Refused local provider turn."
              })
              return
            }
            yield* Effect.logInfo(
              `[desktop-bridge] PROVIDER_TURN (convex) exec=${execId} exit=${String(providerTurnOutcome.exitCode)} duration=${providerTurnOutcome.durationMs}ms`
            )
            const payload = yield* prepareCompleteExecPayloadEffect({
              execId,
              result: providerTurnOutcome,
              convexUrl: syncAuth.convexUrl,
              generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
              fetchImpl
            })
            yield* mutateEffect(refCompleteExec, payload)
            return
          }

          const effectiveRoots =
            admittedWorktreeRoots.size > 0 ? [...realRoots, ...admittedWorktreeRoots] : realRoots
          const rawReqCwd = req["cwd"]
          const pathCheck =
            typeof rawReqCwd === "string"
              ? isRealPathAllowed(rawReqCwd, effectiveRoots)
              : { ok: false, realTarget: "" }
          if (!pathCheck.ok) {
            yield* Effect.logWarning(
              `[desktop-bridge] REFUSED outside_workspace exec=${execId} cwd=${String(rawReqCwd ?? "")}`
            )
            yield* mutateEffect(refCompleteExec, {
              execId,
              status: "refused",
              refusalCode: "outside_workspace",
              error: `Desktop host refused cwd outside admitted NIP-WS workspace roots: ${String(rawReqCwd ?? "")}`
            })
            return
          }

          const reqTimeoutMs =
            typeof req["timeoutMs"] === "number" && req["timeoutMs"] > 0 ? req["timeoutMs"] : 60_000

          const result = yield* Effect.acquireUseRelease(
            Effect.sync(() => {
              activeExecCount += 1
              if (!opts.once) runFork(publishHeartbeatEffect())
            }),
            () =>
              Effect.gen(function* () {
                yield* Effect.logInfo(
                  `[desktop-bridge] EXEC (convex) exec=${execId} active=${activeExecCount}/${maxRuns} cwd=${pathCheck.realTarget} cmd=${reqCommand.slice(0, 120)}`
                )
                const cmdResult: RunCommandResult =
                  runCommandImpl === runBoundedCommand
                    ? yield* runBoundedCommandEffect(
                        reqCommand,
                        pathCheck.realTarget,
                        reqTimeoutMs,
                        MAX_CONVEX_CAPTURE_BYTES
                      )
                    : yield* Effect.tryPromise({
                        try: () =>
                          runCommandImpl(
                            reqCommand,
                            pathCheck.realTarget,
                            reqTimeoutMs,
                            MAX_CONVEX_CAPTURE_BYTES
                          ),
                        catch: toBridgeError
                      })
                yield* Effect.logInfo(
                  `[desktop-bridge] DONE (convex) exec=${execId} status=${cmdResult.status} exit=${String(cmdResult.exitCode)} duration=${cmdResult.durationMs}ms`
                )
                return cmdResult
              }),
            () =>
              Effect.sync(() => {
                activeExecCount = Math.max(0, activeExecCount - 1)
                if (!opts.once) runFork(publishHeartbeatEffect())
              })
          )

          const payload = yield* prepareCompleteExecPayloadEffect({
            execId,
            result,
            convexUrl: syncAuth.convexUrl,
            generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
            fetchImpl
          })
          yield* mutateEffect(refCompleteExec, payload)
        })

      unsubPending = client.onUpdate(
        refPendingForHost,
        { hostId, limit: 20 },
        (pendingList: unknown) => {
          if (stopping) return
          const items = Array.isArray(pendingList) ? pendingList : []
          const newlyQueued: Array<{ readonly execId: string; readonly exec: UnknownRecord }> = []
          for (const exec of items) {
            if (!isObj(exec) || typeof exec["execId"] !== "string") continue
            const execId = exec["execId"]
            if (seenExecIds.has(execId)) continue
            seenExecIds.add(execId)
            pendingExecCount += 1
            newlyQueued.push({ execId, exec })
          }
          for (const { execId, exec } of newlyQueued) {
            runFork(
              FiberMap.run(
                execFibers,
                execId,
                execSemaphore
                  .withPermits(1)(processExecEffect(exec))
                  .pipe(
                    Effect.catch((err) =>
                      Effect.logError(
                        `[desktop-bridge] exec processing error: ${formatBridgeError(err)}`
                      )
                    ),
                    Effect.ensuring(
                      Effect.suspend(() => {
                        pendingExecCount = Math.max(0, pendingExecCount - 1)
                        if (opts.once && pendingExecCount === 0) {
                          return cleanupAndStopEffect("desktop-bridge --once completed", false)
                        }
                        return Effect.void
                      })
                    )
                  )
              )
            )
          }
          if (opts.once && items.length === 0 && pendingExecCount === 0) {
            runFork(cleanupAndStopEffect("desktop-bridge --once idle", false))
          }
        },
        (err: unknown) => {
          if (!stopping) {
            runFork(
              Effect.logError(
                `[desktop-bridge] pendingForHost subscription error: ${formatBridgeError(err)}`
              )
            )
          }
        }
      )

      yield* Deferred.await(doneDeferred)
      return { started: true as const, hostId, grantId: activeGrantId, epoch: currentEpoch }
    })
  )

export const runConvexRelay = <TFnRef = unknown>(
  options: RunConvexRelayOptions<TFnRef>
): Promise<ConvexRelayOutcome> => desktopBridgeRuntime.runPromise(runConvexRelayEffect(options))
