// Firm reason: 6 (Approved apps/web strict TypeScript standalone desktop-host-bridge module: relay-effuse, #15136).
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  Clock,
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
import type { EffuseWebSocketLike } from "@openagentsinc/server-core/liveClient.ts"
import type { DesktopChatsOptions } from "@openagentsinc/shared/node/desktop-chat-history.ts"
import { desktopBridgeRuntime } from "./bridge-runtime.ts"
import { asObj, isObj, type UnknownRecord } from "./bridge-types.ts"
import {
  DESKTOP_CHATS_CAPABILITY,
  MAX_OUTPUT_BYTES,
  MAX_SYNC_CAPTURE_BYTES,
  SYNC_TOKEN_REFRESH_LEEWAY_MS,
  buildSanitizedDesktopChildEnv,
  computeDefaultMaxRuns,
  createHostTelemetryCollector,
  isRealPathAllowed,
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
import {
  createDefaultEffuseRelayClient,
  DesktopBridgeError,
  formatBridgeError,
  prepareCompleteExecPayloadEffect,
  toBridgeError,
  type BoundedCommandResult,
  type EffuseClientOptionsLike,
  type EffuseRelayClient,
  type EffuseSyncAuthInfo,
  type EffuseUnsubscribeLike,
  type ExecResultInput,
  type RunCommandFn,
  type RunCommandResult
} from "./relay-effuse-client.ts"

export * from "./relay-effuse-client.ts"

export interface RunEffuseRelayOptions<TFnRef = string> {
  readonly opts: DesktopBridgeParsedArgs
  readonly syncAuth: EffuseSyncAuthInfo
  readonly hostId: string
  readonly realRoots: ReadonlyArray<string>
  readonly generation: number
  readonly fetchImpl?: typeof fetch | undefined
  readonly webSocketFactory?:
    | ((url: string, headers: Readonly<Record<string, string>>) => EffuseWebSocketLike)
    | undefined
  readonly createClientImpl?:
    | ((syncUrl: string, options: EffuseClientOptionsLike) => EffuseRelayClient<TFnRef>)
    | null
    | undefined
  readonly makeFunctionRefImpl?: ((name: string) => TFnRef) | null | undefined
  readonly runCommandImpl?: RunCommandFn | undefined
  readonly chatHistoryOpts?: DesktopChatsOptions | undefined
  readonly worktreeOpts?: WorktreeOptions | undefined
  readonly authTimeoutMs?: number | undefined
}
export type RunConvexRelayOptions<TFnRef = string> = RunEffuseRelayOptions<TFnRef>

export type EffuseRelayOutcome =
  | {
      readonly started: false
      readonly reason: "websocket_unavailable" | "effuse_auth_failed"
    }
  | {
      readonly started: true
      readonly hostId: string
      readonly grantId: string
      readonly epoch: number
    }
export type ConvexRelayOutcome = EffuseRelayOutcome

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

export const writeStateFileIfConfigured = (
  opts: { readonly stateFile?: string | undefined },
  payload: UnknownRecord
): void => {
  if (!opts.stateFile) return
  fs.writeFileSync(opts.stateFile, JSON.stringify(payload, null, 2), { mode: 0o600 })
}

export const runEffuseRelayEffect = <TFnRef = string>({
  opts,
  syncAuth,
  hostId,
  realRoots,
  generation,
  fetchImpl = fetch,
  webSocketFactory = undefined,
  createClientImpl = null,
  makeFunctionRefImpl = null,
  runCommandImpl = runBoundedCommand,
  chatHistoryOpts = undefined,
  worktreeOpts = undefined,
  authTimeoutMs = 12_000
}: RunEffuseRelayOptions<TFnRef>): Effect.Effect<EffuseRelayOutcome, DesktopBridgeError> =>
  Effect.scoped(
    Effect.gen(function* () {
      const ctx = yield* Effect.context<never>()
      const runFork = Effect.runForkWith(ctx)
      const runPromise = Effect.runPromiseWith(ctx)

      const effectiveSyncUrl = (
        syncAuth.syncUrl ||
        syncAuth.convexUrl ||
        opts.syncUrl ||
        opts.convexUrl ||
        opts.origin ||
        "https://openagents.com"
      )
        .trim()
        .replace(/\/+$/, "")

      if (
        !createClientImpl &&
        !webSocketFactory &&
        typeof globalThis.WebSocket !== "function"
      ) {
        return { started: false as const, reason: "websocket_unavailable" as const }
      }

      const makeFnRef: (name: string) => TFnRef =
        makeFunctionRefImpl ?? ((name: string) => name as unknown as TFnRef)

      let cachedToken = syncAuth.token
      let cachedExpiresAtMs = syncAuth.expiresAtMs
      let stopping = false

      const clientOpts: EffuseClientOptionsLike = {
        fetchImpl,
        ...(webSocketFactory ? { webSocketFactory } : {}),
        ...(opts.cookie ? { cookie: opts.cookie } : {})
      }
      const client: EffuseRelayClient<TFnRef> = createClientImpl
        ? createClientImpl(effectiveSyncUrl, clientOpts)
        : createDefaultEffuseRelayClient<TFnRef>(effectiveSyncUrl, clientOpts)

      const closeClientSafeEffect = (): Effect.Effect<void> =>
        Effect.tryPromise({
          try: () => client.close(),
          catch: (err) => formatBridgeError(err)
        }).pipe(
          Effect.catch((reason) =>
            Effect.logDebug(`[desktop-bridge] Effuse client close ignored: ${reason}`)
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
          runFork(Effect.logWarning("[desktop-bridge] Effuse WS auth dropped; refreshing…"))
        }
      })

      const authOpt = yield* Deferred.await(authDeferred).pipe(
        Effect.timeoutOption(Duration.millis(Math.max(1, authTimeoutMs)))
      )
      const authOk = Option.getOrElse(authOpt, () => false)
      if (!authOk) {
        yield* closeClientSafeEffect()
        return { started: false as const, reason: "effuse_auth_failed" as const }
      }

      const refRegisterHost = makeFnRef("desktop:registerHost")
      const refHeartbeatHost = makeFnRef("desktop:heartbeatHost")
      const refIssueGrant = makeFnRef("desktop:issueGrant")
      const refRevokeHost = makeFnRef("desktop:revokeHost")
      const refPendingExecs = makeFnRef("desktop:pendingExecs")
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

      const syncDiscoveredLocalAccountsEffect = (): Effect.Effect<void> =>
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

      yield* syncDiscoveredLocalAccountsEffect()

      const fallbackEpoch = typeof hostDoc["epoch"] === "number" ? hostDoc["epoch"] : 1
      let currentEpoch = typeof grantDoc["epoch"] === "number" ? grantDoc["epoch"] : fallbackEpoch
      const activeGrantId =
        typeof grantDoc["grantId"] === "string"
          ? grantDoc["grantId"]
          : String(grantDoc["grantId"] ?? "")
      const activeGrantEpoch = grantDoc["epoch"]

      writeStateFileIfConfigured(opts, {
        transport: "effuse",
        syncUrl: effectiveSyncUrl,
        hostId,
        grantId: activeGrantId,
        epoch: currentEpoch,
        origin: opts.origin,
        workspaceRoots: realRoots,
        startedAtMs: yield* Clock.currentTimeMillis
      })

      yield* Effect.logInfo(
        `[desktop-bridge] connected (effuse) url=${effectiveSyncUrl} host=${hostId.slice(0, 16)}… grant=${activeGrantId} epoch=${currentEpoch}`
      )
      yield* Effect.logInfo(`[desktop-bridge] admitted NIP-WS roots: ${realRoots.join(", ")}`)
      if (opts.allowChatHistory) {
        yield* Effect.logInfo(
          `[desktop-bridge] opt-in read-only chat history enabled (${DESKTOP_CHATS_CAPABILITY})`
        )
      }

      let unsubPending: EffuseUnsubscribeLike | null = null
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
          yield* syncDiscoveredLocalAccountsEffect()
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
                "[desktop-bridge] SIGINT received — revoking NIP-HOST grant and closing Effuse socket…"
              ).pipe(Effect.andThen(cleanupAndStopEffect("desktop-bridge shutdown (SIGINT)", true)))
            )
          }
          const onSigTerm = (): void => {
            runFork(
              Effect.logInfo(
                "[desktop-bridge] SIGTERM received — revoking NIP-HOST grant and closing Effuse socket…"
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

      const completeWithPreparedEffect = (
        execId: string,
        result: ExecResultInput
      ): Effect.Effect<void, DesktopBridgeError> =>
        prepareCompleteExecPayloadEffect({
          execId,
          result,
          syncUrl: effectiveSyncUrl,
          generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
          fetchImpl
        }).pipe(Effect.flatMap((payload) => mutateEffect(refCompleteExec, payload)), Effect.asVoid)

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
              `[desktop-bridge] CHATS (effuse) exec=${execId} exit=${String(chatsOutcome.exitCode)} duration=${chatsOutcome.durationMs}ms`
            )
            yield* completeWithPreparedEffect(execId, chatsOutcome)
            return
          }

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
              `[desktop-bridge] WORKTREE (effuse) exec=${execId} exit=${String(worktreeOutcome.exitCode)} duration=${worktreeOutcome.durationMs}ms`
            )
            yield* completeWithPreparedEffect(execId, worktreeOutcome)
            return
          }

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
              `[desktop-bridge] WORKSPACE (effuse) exec=${execId} exit=${String(workspaceOutcome.exitCode)} duration=${workspaceOutcome.durationMs}ms`
            )
            yield* completeWithPreparedEffect(execId, workspaceOutcome)
            return
          }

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
              `[desktop-bridge] HANDOFF (effuse) exec=${execId} exit=${String(handoffOutcome.exitCode)} duration=${handoffOutcome.durationMs}ms`
            )
            yield* completeWithPreparedEffect(execId, handoffOutcome)
            return
          }

          const previewOutcome = yield* Effect.tryPromise({
            try: () => executeDesktopPreviewCommand(reqCommand, { fetchImpl }),
            catch: toBridgeError
          })
          if (previewOutcome !== null) {
            yield* Effect.logInfo(
              `[desktop-bridge] PREVIEW (effuse) exec=${execId} exit=${String(previewOutcome.exitCode)} duration=${previewOutcome.durationMs}ms`
            )
            yield* completeWithPreparedEffect(execId, previewOutcome)
            return
          }

          const acpRuntimeOutcome = yield* Effect.tryPromise({
            try: () => executeDesktopAcpRuntimeCommand(reqCommand, { fetchImpl }),
            catch: toBridgeError
          })
          if (acpRuntimeOutcome !== null) {
            yield* Effect.logInfo(
              `[desktop-bridge] ACP_RUNTIME (effuse) exec=${execId} exit=${String(acpRuntimeOutcome.exitCode)} duration=${acpRuntimeOutcome.durationMs}ms`
            )
            yield* completeWithPreparedEffect(execId, acpRuntimeOutcome)
            return
          }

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
              `[desktop-bridge] PROVIDER_TURN (effuse) exec=${execId} exit=${String(providerTurnOutcome.exitCode)} duration=${providerTurnOutcome.durationMs}ms`
            )
            yield* completeWithPreparedEffect(execId, providerTurnOutcome)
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
                  `[desktop-bridge] EXEC (effuse) exec=${execId} active=${activeExecCount}/${maxRuns} cwd=${pathCheck.realTarget} cmd=${reqCommand.slice(0, 120)}`
                )
                const cmdResult: RunCommandResult =
                  runCommandImpl === runBoundedCommand
                    ? yield* runBoundedCommandEffect(
                        reqCommand,
                        pathCheck.realTarget,
                        reqTimeoutMs,
                        MAX_SYNC_CAPTURE_BYTES
                      )
                    : yield* Effect.tryPromise({
                        try: () =>
                          runCommandImpl(
                            reqCommand,
                            pathCheck.realTarget,
                            reqTimeoutMs,
                            MAX_SYNC_CAPTURE_BYTES
                          ),
                        catch: toBridgeError
                      })
                yield* Effect.logInfo(
                  `[desktop-bridge] DONE (effuse) exec=${execId} status=${cmdResult.status} exit=${String(cmdResult.exitCode)} duration=${cmdResult.durationMs}ms`
                )
                return cmdResult
              }),
            () =>
              Effect.sync(() => {
                activeExecCount = Math.max(0, activeExecCount - 1)
                if (!opts.once) runFork(publishHeartbeatEffect())
              })
          )

          yield* completeWithPreparedEffect(execId, result)
        })

      const pendingQueryArgs: Record<string, unknown> =
        typeof syncAuth.accountId === "string" && syncAuth.accountId.trim().length > 0
          ? { accountId: syncAuth.accountId.trim(), hostId }
          : { hostId }

      unsubPending = client.onUpdate(
        refPendingExecs,
        pendingQueryArgs,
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
                `[desktop-bridge] pendingExecs subscription error: ${formatBridgeError(err)}`
              )
            )
          }
        }
      )

      yield* Deferred.await(doneDeferred)
      return { started: true as const, hostId, grantId: activeGrantId, epoch: currentEpoch }
    })
  )

export const runEffuseRelay = <TFnRef = string>(
  options: RunEffuseRelayOptions<TFnRef>
): Promise<EffuseRelayOutcome> => desktopBridgeRuntime.runPromise(runEffuseRelayEffect(options))

export const runConvexRelayEffect = runEffuseRelayEffect
export const runConvexRelay = runEffuseRelay
