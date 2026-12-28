// Firm reason: 6 (Approved apps/web strict TypeScript standalone desktop-host-bridge module: relay-http, #14322).
import os from "node:os"
import { Clock, Duration, Effect } from "effect"
import type { DesktopChatsOptions } from "@openagentsinc/shared/node/desktop-chat-history.ts"
import { desktopBridgeRuntime } from "./bridge-runtime.ts"
import { asObj, isObj } from "./bridge-types.ts"
import {
  DesktopBridgeError,
  runBoundedCommand,
  runBoundedCommandEffect,
  runEffuseRelayEffect,
  writeStateFileIfConfigured,
  type EffuseClientOptionsLike,
  type EffuseRelayClient,
  type RunCommandFn
} from "./relay-effuse.ts"
import {
  DESKTOP_CHATS_CAPABILITY,
  MAX_OUTPUT_BYTES,
  computeDefaultMaxRuns,
  createHostTelemetryCollector,
  isRealPathAllowed,
  resolveHostId,
  resolveRealWorkspaces,
  type DesktopBridgeParsedArgs
} from "./constants-and-env.ts"
import {
  executeDesktopWorktreeCommand,
  resolveManagedWorktreeRoot,
  type WorktreeOptions
} from "./worktree.ts"
import { acquireSyncToken, apiJson, executeDesktopPreviewCommand } from "./preview.ts"
import { executeDesktopChatsCommand, probeLocalProviderClis } from "./cli-and-chats.ts"
import { executeDesktopWorkspaceCommand } from "./workspace-handler.ts"
import { executeDesktopHandoffCommand } from "./handoff.ts"
import { executeDesktopAcpRuntimeCommand } from "./acp-runtimes.ts"
import { executeDesktopProviderTurnCommand } from "./provider-turn.ts"

export interface RunHttpLongPollRelayOptions {
  readonly opts: DesktopBridgeParsedArgs
  readonly hostId: string
  readonly realRoots: ReadonlyArray<string>
  readonly generation: number
  readonly fetchImpl?: typeof fetch | undefined
  readonly runCommandImpl?: RunCommandFn | undefined
  readonly chatHistoryOpts?: DesktopChatsOptions | undefined
  readonly worktreeOpts?: WorktreeOptions | undefined
}

export interface HttpRelayOutcome {
  readonly transport: "http"
  readonly hostId: string
  readonly grantId: string
  readonly epoch: number
}

export interface StartDesktopHostBridgeDeps<TFnRef = string> {
  readonly fetchImpl?: typeof fetch | undefined
  readonly runCommandImpl?: RunCommandFn | undefined
  readonly webSocketFactory?: EffuseClientOptionsLike["webSocketFactory"] | undefined
  readonly createClientImpl?:
    | ((syncUrl: string, options: EffuseClientOptionsLike) => EffuseRelayClient<TFnRef>)
    | null
    | undefined
  readonly makeFunctionRefImpl?: ((name: string) => TFnRef) | null | undefined
  readonly chatHistoryOpts?: DesktopChatsOptions | undefined
  readonly worktreeOpts?: WorktreeOptions | undefined
}

export type DesktopHostBridgeOutcome =
  | {
      readonly transport: "effuse"
      readonly started: true
      readonly hostId: string
      readonly grantId: string
      readonly epoch: number
    }
  | HttpRelayOutcome

const formatHttpRelayError = (err: unknown): string =>
  err instanceof Error ? err.message : String(err)

const toHttpBridgeError = (err: unknown): DesktopBridgeError =>
  err instanceof DesktopBridgeError
    ? err
    : new DesktopBridgeError({ message: formatHttpRelayError(err), cause: err })

export const runHttpLongPollRelayEffect = ({
  opts,
  hostId,
  realRoots,
  generation,
  fetchImpl = fetch,
  runCommandImpl = runBoundedCommand,
  chatHistoryOpts = undefined,
  worktreeOpts = undefined
}: RunHttpLongPollRelayOptions): Effect.Effect<HttpRelayOutcome, DesktopBridgeError> =>
  Effect.scoped(
    Effect.gen(function* () {
      const ctx = yield* Effect.context<never>()
      const runFork = Effect.runForkWith(ctx)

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

      const apiJsonEffect = (
        method: string,
        routePath: string,
        body?: unknown
      ): Effect.Effect<Awaited<ReturnType<typeof apiJson>>, DesktopBridgeError> =>
        Effect.tryPromise({
          try: () => apiJson(opts, method, routePath, body, fetchImpl),
          catch: toHttpBridgeError
        })

      if (collectCapabilities.refreshLocalModels) {
        const refresh = collectCapabilities.refreshLocalModels
        yield* Effect.tryPromise({
          try: () => refresh(),
          catch: (err) => formatHttpRelayError(err)
        }).pipe(
          Effect.asVoid,
          Effect.catch((reason) =>
            Effect.logDebug(`[desktop-bridge] refreshLocalModels ignored (http): ${reason}`)
          )
        )
      }

      const reg = yield* apiJsonEffect("POST", "/api/desktop/hosts/register", {
        hostId,
        label: opts.label,
        hostname: os.hostname(),
        platform: process.platform,
        arch: process.arch,
        generation,
        workspaceRoots: grantWorkspaceRoots,
        capabilities: collectCapabilities(0)
      })
      const regBody = asObj(reg.body)
      if (!reg.ok || !isObj(regBody["host"])) {
        return yield* Effect.fail(
          new DesktopBridgeError({
            message: `registration failed (${reg.status}): ${JSON.stringify(reg.body)}`
          })
        )
      }

      const grantRes = yield* apiJsonEffect(
        "POST",
        `/api/desktop/hosts/${encodeURIComponent(hostId)}/grants`,
        {
          rights: opts.allowChatHistory ? ["consult_read", "terminal"] : ["terminal"],
          workspaceRoots: grantWorkspaceRoots,
          ttlSeconds: opts.ttlSeconds
        }
      )
      const grantBody = asObj(grantRes.body)
      const rawGrant = grantBody["grant"]
      if (!grantRes.ok || !isObj(rawGrant)) {
        return yield* Effect.fail(
          new DesktopBridgeError({
            message: `grant issuance failed (${grantRes.status}): ${JSON.stringify(grantRes.body)}`
          })
        )
      }

      const activeGrantId =
        typeof rawGrant["id"] === "string" ? rawGrant["id"] : String(rawGrant["id"] ?? "")
      const activeGrantEpoch = typeof rawGrant["epoch"] === "number" ? rawGrant["epoch"] : 0
      let currentEpoch = activeGrantEpoch
      let stopping = false
      let lastHttpDiscoveredFingerprint = ""
      let lastHttpDiscoveredAtMs = 0

      // Passively sync local CLI provider discovery metadata in HTTP mode with fingerprint caching (non-fatal).
      const syncDiscoveredLocalAccountsHttpEffect = (): Effect.Effect<void> =>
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
          lastHttpDiscoveredAtMs = yield* Clock.currentTimeMillis
          const fingerprint = JSON.stringify(payloadAccounts)
          if (fingerprint === lastHttpDiscoveredFingerprint) return
          const res = yield* apiJsonEffect("POST", "/api/provider-accounts/local-discovered", {
            desktopHostId: hostId,
            hostLabel: opts.label,
            accounts: payloadAccounts
          })
          if (res.ok) {
            lastHttpDiscoveredFingerprint = fingerprint
          }
        }).pipe(
          Effect.catch((err) =>
            Effect.logDebug(
              `[desktop-bridge] local-discovered sync skipped (http, non-fatal): ${formatHttpRelayError(err)}`
            )
          )
        )

      yield* syncDiscoveredLocalAccountsHttpEffect()

      writeStateFileIfConfigured(opts, {
        transport: "http",
        hostId,
        grantId: activeGrantId,
        epoch: currentEpoch,
        origin: opts.origin,
        workspaceRoots: realRoots,
        startedAtMs: yield* Clock.currentTimeMillis
      })

      yield* Effect.logInfo(
        `[desktop-bridge] connected (http) origin=${opts.origin} host=${hostId.slice(0, 16)}… grant=${activeGrantId} epoch=${currentEpoch}`
      )
      yield* Effect.logInfo(`[desktop-bridge] admitted NIP-WS roots: ${realRoots.join(", ")}`)
      if (opts.allowChatHistory) {
        yield* Effect.logInfo(
          `[desktop-bridge] opt-in read-only chat history enabled (${DESKTOP_CHATS_CAPABILITY})`
        )
      }

      const shutdownEffect = (sig: string): Effect.Effect<void> =>
        Effect.gen(function* () {
          if (stopping) return
          stopping = true
          yield* Effect.logInfo(
            `[desktop-bridge] ${sig} received — revoking NIP-HOST grant and bumping epoch…`
          )
          yield* apiJsonEffect("POST", `/api/desktop/hosts/${encodeURIComponent(hostId)}/revoke`, {
            reason: `desktop-bridge shutdown (${sig})`
          }).pipe(
            Effect.asVoid,
            Effect.catch((err) =>
              Effect.logDebug(
                `[desktop-bridge] best-effort HTTP revoke failed on exit: ${formatHttpRelayError(err)}`
              )
            )
          )
          process.exit(0)
        })

      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const onSigInt = (): void => {
            runFork(shutdownEffect("SIGINT"))
          }
          const onSigTerm = (): void => {
            runFork(shutdownEffect("SIGTERM"))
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

      const postResultEffect = (
        reqId: string,
        body: unknown
      ): Effect.Effect<Awaited<ReturnType<typeof apiJson>>, DesktopBridgeError> =>
        apiJsonEffect(
          "POST",
          `/api/desktop/hosts/${encodeURIComponent(hostId)}/results/${encodeURIComponent(reqId)}`,
          body
        )

      let backoffMs = 1000
      const discoveryResyncIntervalMs = Math.max(5_000, Number(opts.heartbeatMs) || 30_000)

      while (!stopping) {
        const nowMs = yield* Clock.currentTimeMillis
        if (!opts.once && nowMs - lastHttpDiscoveredAtMs >= discoveryResyncIntervalMs) {
          yield* syncDiscoveredLocalAccountsHttpEffect()
        }

        const stepOutcome = yield* Effect.gen(function* () {
          const poll = yield* apiJsonEffect(
            "GET",
            `/api/desktop/hosts/${encodeURIComponent(hostId)}/poll?waitMs=${opts.pollWaitMs}`
          )
          if (!poll.ok) {
            yield* Effect.logError(
              `[desktop-bridge] poll failed (${poll.status}): ${JSON.stringify(poll.body)}`
            )
            if (opts.once) return "stop" as const
            yield* Effect.sleep(Duration.millis(backoffMs))
            backoffMs = Math.min(15_000, backoffMs * 2)
            return "continue" as const
          }
          backoffMs = 1000

          const pollBody = asObj(poll.body)
          const polledEpoch = pollBody["epoch"]
          if (typeof polledEpoch === "number" && polledEpoch > currentEpoch) {
            yield* Effect.logInfo(
              `[desktop-bridge] host epoch bumped remotely (${currentEpoch} -> ${polledEpoch}); local grant ${activeGrantId} revoked.`
            )
            currentEpoch = polledEpoch
          }

          const req = pollBody["request"]
          if (!isObj(req)) {
            return opts.once ? ("stop" as const) : ("continue" as const)
          }

          const reqId =
            typeof req["requestId"] === "string"
              ? req["requestId"]
              : String(req["requestId"] ?? "")
          const reqCommand = typeof req["command"] === "string" ? req["command"] : ""

          // Independent desktop-side NIP-HOST + NIP-WS verification before executing anything
          if (
            req["grantId"] !== activeGrantId ||
            req["epoch"] !== activeGrantEpoch ||
            currentEpoch !== activeGrantEpoch
          ) {
            yield* postResultEffect(reqId, {
              status: "refused",
              refusalCode: currentEpoch !== activeGrantEpoch ? "revoked" : "stale_epoch",
              error: "Desktop host refused request: grant or epoch mismatch."
            })
            return opts.once ? ("stop" as const) : ("continue" as const)
          }

          // Intercept opt-in read-only __oa_chats__ commands strictly in-process BEFORE NIP-WS cwd check and BEFORE any shell spawn
          const chatsOutcome = executeDesktopChatsCommand(reqCommand, {
            allowChatHistory: Boolean(opts.allowChatHistory),
            chatHistoryOpts
          })
          if (chatsOutcome !== null) {
            if (chatsOutcome.refused) {
              yield* Effect.logWarning(
                `[desktop-bridge] REFUSED ${chatsOutcome.refusalCode} req=${reqId}`
              )
              const refRes = yield* postResultEffect(reqId, {
                status: "refused",
                refusalCode: chatsOutcome.refusalCode,
                error: chatsOutcome.error
              })
              if (!refRes.ok && refRes.status === 400) {
                yield* postResultEffect(reqId, {
                  status: "refused",
                  refusalCode: "forbidden",
                  error: chatsOutcome.error
                })
              }
            } else {
              yield* Effect.logInfo(
                `[desktop-bridge] CHATS (http) req=${reqId} exit=${String(chatsOutcome.exitCode)} duration=${chatsOutcome.durationMs}ms`
              )
              yield* postResultEffect(reqId, {
                status: chatsOutcome.status,
                exitCode: chatsOutcome.exitCode,
                signal: chatsOutcome.signal,
                stdout: chatsOutcome.stdout,
                stderr: chatsOutcome.stderr,
                truncated: chatsOutcome.truncated,
                durationMs: chatsOutcome.durationMs
              })
            }
            return opts.once ? ("stop" as const) : ("continue" as const)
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
            catch: toHttpBridgeError
          })
          if (worktreeOutcome !== null) {
            yield* Effect.logInfo(
              `[desktop-bridge] WORKTREE (http) req=${reqId} exit=${String(worktreeOutcome.exitCode)} duration=${worktreeOutcome.durationMs}ms`
            )
            yield* postResultEffect(reqId, {
              status: worktreeOutcome.status,
              exitCode: worktreeOutcome.exitCode,
              signal: worktreeOutcome.signal,
              stdout: worktreeOutcome.stdout,
              stderr: worktreeOutcome.stderr,
              truncated: worktreeOutcome.truncated,
              durationMs: worktreeOutcome.durationMs
            })
            return opts.once ? ("stop" as const) : ("continue" as const)
          }

          // Intercept read-only __oa_workspace__ commands strictly in-process BEFORE NIP-WS cwd check and BEFORE any shell spawn
          const workspaceOutcome = yield* Effect.tryPromise({
            try: () =>
              executeDesktopWorkspaceCommand(reqCommand, {
                realRoots: [...realRoots],
                admittedWorktreeRoots: Array.from(admittedWorktreeRoots),
                ...(worktreeOpts !== undefined ? { worktreeOpts } : {})
              }),
            catch: toHttpBridgeError
          })
          if (workspaceOutcome !== null) {
            yield* Effect.logInfo(
              `[desktop-bridge] WORKSPACE (http) req=${reqId} exit=${String(workspaceOutcome.exitCode)} duration=${workspaceOutcome.durationMs}ms`
            )
            yield* postResultEffect(reqId, {
              status: workspaceOutcome.status,
              exitCode: workspaceOutcome.exitCode,
              signal: workspaceOutcome.signal,
              stdout: workspaceOutcome.stdout,
              stderr: workspaceOutcome.stderr,
              truncated: workspaceOutcome.truncated,
              durationMs: workspaceOutcome.durationMs
            })
            return opts.once ? ("stop" as const) : ("continue" as const)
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
            catch: toHttpBridgeError
          })
          if (handoffOutcome !== null) {
            yield* Effect.logInfo(
              `[desktop-bridge] HANDOFF (http) req=${reqId} exit=${String(handoffOutcome.exitCode)} duration=${handoffOutcome.durationMs}ms`
            )
            yield* postResultEffect(reqId, {
              status: handoffOutcome.status,
              exitCode: handoffOutcome.exitCode,
              signal: handoffOutcome.signal,
              stdout: handoffOutcome.stdout,
              stderr: handoffOutcome.stderr,
              truncated: handoffOutcome.truncated,
              durationMs: handoffOutcome.durationMs
            })
            return opts.once ? ("stop" as const) : ("continue" as const)
          }

          // Intercept loopback-only __oa_preview__ commands strictly in-process BEFORE NIP-WS cwd check and BEFORE any shell spawn (#35)
          const previewOutcome = yield* Effect.tryPromise({
            try: () => executeDesktopPreviewCommand(reqCommand, { fetchImpl }),
            catch: toHttpBridgeError
          })
          if (previewOutcome !== null) {
            yield* Effect.logInfo(
              `[desktop-bridge] PREVIEW (http) req=${reqId} exit=${String(previewOutcome.exitCode)} duration=${previewOutcome.durationMs}ms`
            )
            yield* postResultEffect(reqId, {
              status: previewOutcome.status,
              exitCode: previewOutcome.exitCode,
              signal: previewOutcome.signal,
              stdout: previewOutcome.stdout,
              stderr: previewOutcome.stderr,
              truncated: previewOutcome.truncated,
              durationMs: previewOutcome.durationMs
            })
            return opts.once ? ("stop" as const) : ("continue" as const)
          }

          // Intercept managed ACP Registry install/probe __oa_acp_runtime__ commands strictly in-process (#44)
          const acpRuntimeOutcome = yield* Effect.tryPromise({
            try: () => executeDesktopAcpRuntimeCommand(reqCommand, { fetchImpl }),
            catch: toHttpBridgeError
          })
          if (acpRuntimeOutcome !== null) {
            yield* Effect.logInfo(
              `[desktop-bridge] ACP_RUNTIME (http) req=${reqId} exit=${String(acpRuntimeOutcome.exitCode)} duration=${acpRuntimeOutcome.durationMs}ms`
            )
            yield* postResultEffect(reqId, {
              status: acpRuntimeOutcome.status,
              exitCode: acpRuntimeOutcome.exitCode,
              signal: acpRuntimeOutcome.signal,
              stdout: acpRuntimeOutcome.stdout,
              stderr: acpRuntimeOutcome.stderr,
              truncated: acpRuntimeOutcome.truncated,
              durationMs: acpRuntimeOutcome.durationMs
            })
            return opts.once ? ("stop" as const) : ("continue" as const)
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
            catch: toHttpBridgeError
          })
          if (providerTurnOutcome !== null) {
            if (providerTurnOutcome.refused) {
              yield* postResultEffect(reqId, {
                status: "refused",
                refusalCode: providerTurnOutcome.refusalCode || "forbidden",
                error: providerTurnOutcome.error || "Refused local provider turn."
              })
            } else {
              yield* Effect.logInfo(
                `[desktop-bridge] PROVIDER_TURN (http) req=${reqId} exit=${String(providerTurnOutcome.exitCode)} duration=${providerTurnOutcome.durationMs}ms`
              )
              yield* postResultEffect(reqId, {
                status: providerTurnOutcome.status,
                exitCode: providerTurnOutcome.exitCode,
                signal: providerTurnOutcome.signal,
                stdout: providerTurnOutcome.stdout,
                stderr: providerTurnOutcome.stderr,
                truncated: providerTurnOutcome.truncated,
                durationMs: providerTurnOutcome.durationMs
              })
            }
            return opts.once ? ("stop" as const) : ("continue" as const)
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
              `[desktop-bridge] REFUSED outside_workspace req=${reqId} cwd=${String(rawReqCwd ?? "")}`
            )
            yield* postResultEffect(reqId, {
              status: "refused",
              refusalCode: "outside_workspace",
              error: `Desktop host refused cwd outside admitted NIP-WS workspace roots: ${String(rawReqCwd ?? "")}`
            })
            return opts.once ? ("stop" as const) : ("continue" as const)
          }

          const reqTimeoutMs =
            typeof req["timeoutMs"] === "number" && req["timeoutMs"] > 0 ? req["timeoutMs"] : 60_000

          yield* Effect.logInfo(
            `[desktop-bridge] EXEC req=${reqId} cwd=${pathCheck.realTarget} cmd=${reqCommand.slice(0, 120)}`
          )
          const result =
            runCommandImpl === runBoundedCommand
              ? yield* runBoundedCommandEffect(
                  reqCommand,
                  pathCheck.realTarget,
                  reqTimeoutMs,
                  MAX_OUTPUT_BYTES
                )
              : yield* Effect.tryPromise({
                  try: () =>
                    runCommandImpl(
                      reqCommand,
                      pathCheck.realTarget,
                      reqTimeoutMs,
                      MAX_OUTPUT_BYTES
                    ),
                  catch: toHttpBridgeError
                })
          yield* Effect.logInfo(
            `[desktop-bridge] DONE req=${reqId} status=${result.status} exit=${String(result.exitCode)} duration=${result.durationMs}ms`
          )
          const httpResult =
            result.status === "timeout" ? { ...result, status: "failed" as const } : result
          yield* postResultEffect(reqId, httpResult)
          return opts.once ? ("stop" as const) : ("continue" as const)
        }).pipe(
          Effect.catch((err) =>
            Effect.gen(function* () {
              if (stopping) return "stop" as const
              yield* Effect.logError(
                `[desktop-bridge] poll loop error: ${formatHttpRelayError(err)}`
              )
              if (opts.once) return "stop" as const
              yield* Effect.sleep(Duration.millis(backoffMs))
              backoffMs = Math.min(15_000, backoffMs * 2)
              return "continue" as const
            })
          )
        )

        if (stepOutcome === "stop") break
      }

      return { transport: "http" as const, hostId, grantId: activeGrantId, epoch: currentEpoch }
    })
  )

export const runHttpLongPollRelay = (
  options: RunHttpLongPollRelayOptions
): Promise<HttpRelayOutcome> => desktopBridgeRuntime.runPromise(runHttpLongPollRelayEffect(options))

export const startDesktopHostBridgeEffect = <TFnRef = string>(
  opts: DesktopBridgeParsedArgs,
  deps: StartDesktopHostBridgeDeps<TFnRef> = {}
): Effect.Effect<DesktopHostBridgeOutcome, DesktopBridgeError> =>
  Effect.gen(function* () {
    const fetchImpl = deps.fetchImpl || fetch
    const runCommandImpl = deps.runCommandImpl || runBoundedCommand
    const hostId = resolveHostId(opts.hostId)
    const realRoots = resolveRealWorkspaces(opts.workspaces)
    const generation = Math.floor((yield* Clock.currentTimeMillis) / 1000)

    if (!opts.httpOnly) {
      const syncAuth = yield* Effect.tryPromise({
        try: () => acquireSyncToken(opts, fetchImpl),
        catch: toHttpBridgeError
      })
      if (
        syncAuth.ok &&
        typeof syncAuth.token === "string" &&
        typeof syncAuth.syncUrl === "string"
      ) {
        const nowMs = yield* Clock.currentTimeMillis
        const effuseOutcome = yield* runEffuseRelayEffect({
          opts,
          syncAuth: {
            token: syncAuth.token,
            expiresAtMs:
              typeof syncAuth.expiresAtMs === "number"
                ? syncAuth.expiresAtMs
                : nowMs + 9 * 60_000,
            syncUrl: syncAuth.syncUrl,
            convexUrl: syncAuth.syncUrl,
            ...(typeof syncAuth.accountId === "string" ? { accountId: syncAuth.accountId } : {}),
            ...(typeof syncAuth.sid === "string" ? { sid: syncAuth.sid } : {})
          },
          hostId,
          realRoots,
          generation,
          fetchImpl,
          webSocketFactory: deps.webSocketFactory,
          createClientImpl: deps.createClientImpl || null,
          makeFunctionRefImpl: deps.makeFunctionRefImpl || null,
          runCommandImpl,
          chatHistoryOpts: deps.chatHistoryOpts,
          worktreeOpts: deps.worktreeOpts
        })
        if (effuseOutcome.started) {
          return { transport: "effuse" as const, ...effuseOutcome }
        }
        yield* Effect.logInfo(
          `[desktop-bridge] Effuse reactive relay unavailable (${effuseOutcome.reason}); falling back to HTTP long-poll.`
        )
      } else if (!syncAuth.ok && syncAuth.reason !== "http_only_requested") {
        yield* Effect.logInfo(
          `[desktop-bridge] sync-token did not return Effuse sync endpoint (${syncAuth.reason}); falling back to HTTP long-poll.`
        )
      }
    }

    return yield* runHttpLongPollRelayEffect({
      opts,
      hostId,
      realRoots,
      generation,
      fetchImpl,
      runCommandImpl,
      chatHistoryOpts: deps.chatHistoryOpts,
      worktreeOpts: deps.worktreeOpts
    })
  })

export const startDesktopHostBridge = <TFnRef = string>(
  opts: DesktopBridgeParsedArgs,
  deps: StartDesktopHostBridgeDeps<TFnRef> = {}
): Promise<DesktopHostBridgeOutcome> =>
  desktopBridgeRuntime.runPromise(startDesktopHostBridgeEffect(opts, deps))
