// Firm reason: 6 (Approved apps/web strict TypeScript standalone desktop-host-bridge module: relay-http, #14322).
import os from "node:os"
import type { DesktopChatsOptions } from "@openagentsinc/shared/node/desktop-chat-history.ts"
import { asObj, isObj } from "./bridge-types.ts"
import {
  runBoundedCommand,
  runConvexRelay,
  writeStateFileIfConfigured,
  type ConvexClientOptionsLike,
  type ConvexRelayClient,
  type RunCommandFn
} from "./relay-convex.ts"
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
import { defaultDesktopPtyManager, executeDesktopPtyCommand } from "./pty.ts"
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

export interface StartDesktopHostBridgeDeps<TFnRef = unknown> {
  readonly fetchImpl?: typeof fetch | undefined
  readonly runCommandImpl?: RunCommandFn | undefined
  readonly createClientImpl?:
    | ((convexUrl: string, options: ConvexClientOptionsLike) => ConvexRelayClient<TFnRef>)
    | null
    | undefined
  readonly makeFunctionRefImpl?: ((name: string) => TFnRef) | null | undefined
  readonly chatHistoryOpts?: DesktopChatsOptions | undefined
  readonly worktreeOpts?: WorktreeOptions | undefined
}

export type DesktopHostBridgeOutcome =
  | {
      readonly transport: "convex"
      readonly started: true
      readonly hostId: string
      readonly grantId: string
      readonly epoch: number
    }
  | HttpRelayOutcome

export const runHttpLongPollRelay = async ({
  opts,
  hostId,
  realRoots,
  generation,
  fetchImpl = fetch,
  runCommandImpl = runBoundedCommand,
  chatHistoryOpts = undefined,
  worktreeOpts = undefined
}: RunHttpLongPollRelayOptions): Promise<HttpRelayOutcome> => {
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
  await collectCapabilities.refreshLocalModels?.().catch(() => undefined)
  const reg = await apiJson(
    opts,
    "POST",
    "/api/desktop/hosts/register",
    {
      hostId,
      label: opts.label,
      hostname: os.hostname(),
      platform: process.platform,
      arch: process.arch,
      generation,
      workspaceRoots: grantWorkspaceRoots,
      capabilities: collectCapabilities(0)
    },
    fetchImpl
  )
  const regBody = asObj(reg.body)
  if (!reg.ok || !isObj(regBody["host"])) {
    throw new Error(`registration failed (${reg.status}): ${JSON.stringify(reg.body)}`)
  }

  const grantRes = await apiJson(
    opts,
    "POST",
    `/api/desktop/hosts/${encodeURIComponent(hostId)}/grants`,
    {
      rights: opts.allowChatHistory ? ["consult_read", "terminal"] : ["terminal"],
      workspaceRoots: grantWorkspaceRoots,
      ttlSeconds: opts.ttlSeconds
    },
    fetchImpl
  )
  const grantBody = asObj(grantRes.body)
  const rawGrant = grantBody["grant"]
  if (!grantRes.ok || !isObj(rawGrant)) {
    throw new Error(`grant issuance failed (${grantRes.status}): ${JSON.stringify(grantRes.body)}`)
  }

  const activeGrantId =
    typeof rawGrant["id"] === "string" ? rawGrant["id"] : String(rawGrant["id"] ?? "")
  const activeGrantEpoch = typeof rawGrant["epoch"] === "number" ? rawGrant["epoch"] : 0
  let currentEpoch = activeGrantEpoch
  let stopping = false
  let lastHttpDiscoveredFingerprint = ""
  let lastHttpDiscoveredAtMs = 0

  // Passively sync local CLI provider discovery metadata in HTTP mode with fingerprint caching (non-fatal).
  const syncDiscoveredLocalAccountsHttp = async (): Promise<void> => {
    try {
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
      lastHttpDiscoveredAtMs = Date.now()
      const fingerprint = JSON.stringify(payloadAccounts)
      if (fingerprint === lastHttpDiscoveredFingerprint) return
      const res = await apiJson(
        opts,
        "POST",
        "/api/provider-accounts/local-discovered",
        {
          desktopHostId: hostId,
          hostLabel: opts.label,
          accounts: payloadAccounts
        },
        fetchImpl
      )
      if (res.ok) {
        lastHttpDiscoveredFingerprint = fingerprint
      }
    } catch {
      // Non-fatal: never block HTTP relay startup or polling if provider-accounts route is unavailable.
    }
  }

  await syncDiscoveredLocalAccountsHttp()

  writeStateFileIfConfigured(opts, {
    transport: "http",
    hostId,
    grantId: activeGrantId,
    epoch: currentEpoch,
    origin: opts.origin,
    workspaceRoots: realRoots,
    startedAtMs: Date.now()
  })

  console.log(
    `[desktop-bridge] connected (http) origin=${opts.origin} host=${hostId.slice(0, 16)}… grant=${activeGrantId} epoch=${currentEpoch}`
  )
  console.log(`[desktop-bridge] admitted NIP-WS roots: ${realRoots.join(", ")}`)
  if (opts.allowChatHistory) {
    console.log(`[desktop-bridge] opt-in read-only chat history enabled (${DESKTOP_CHATS_CAPABILITY})`)
  }

  const shutdown = async (sig: string): Promise<void> => {
    if (stopping) return
    stopping = true
    console.log(`\n[desktop-bridge] ${sig} received — revoking NIP-HOST grant and bumping epoch…`)
    try {
      await apiJson(
        opts,
        "POST",
        `/api/desktop/hosts/${encodeURIComponent(hostId)}/revoke`,
        { reason: `desktop-bridge shutdown (${sig})` },
        fetchImpl
      )
    } catch {
      // best-effort revoke on exit
    }
    process.exit(0)
  }
  const onSigInt = (): void => void shutdown("SIGINT")
  const onSigTerm = (): void => void shutdown("SIGTERM")
  process.on("SIGINT", onSigInt)
  process.on("SIGTERM", onSigTerm)

  let backoffMs = 1000
  const discoveryResyncIntervalMs = Math.max(5_000, Number(opts.heartbeatMs) || 30_000)
  try {
    while (!stopping) {
      if (!opts.once && Date.now() - lastHttpDiscoveredAtMs >= discoveryResyncIntervalMs) {
        await syncDiscoveredLocalAccountsHttp()
      }
      try {
        const poll = await apiJson(
          opts,
          "GET",
          `/api/desktop/hosts/${encodeURIComponent(hostId)}/poll?waitMs=${opts.pollWaitMs}`,
          undefined,
          fetchImpl
        )
        if (!poll.ok) {
          console.error(`[desktop-bridge] poll failed (${poll.status}):`, poll.body)
          if (opts.once) break
          await new Promise<void>((r) => setTimeout(r, backoffMs))
          backoffMs = Math.min(15_000, backoffMs * 2)
          continue
        }
        backoffMs = 1000

        const pollBody = asObj(poll.body)
        const polledEpoch = pollBody["epoch"]
        if (typeof polledEpoch === "number" && polledEpoch > currentEpoch) {
          console.log(
            `[desktop-bridge] host epoch bumped remotely (${currentEpoch} -> ${polledEpoch}); local grant ${activeGrantId} revoked.`
          )
          currentEpoch = polledEpoch
        }

        const req = pollBody["request"]
        if (!isObj(req)) {
          if (opts.once) break
          continue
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
          await apiJson(
            opts,
            "POST",
            `/api/desktop/hosts/${encodeURIComponent(hostId)}/results/${encodeURIComponent(reqId)}`,
            {
              status: "refused",
              refusalCode: currentEpoch !== activeGrantEpoch ? "revoked" : "stale_epoch",
              error: "Desktop host refused request: grant or epoch mismatch."
            },
            fetchImpl
          )
          if (opts.once) break
          continue
        }

        // Intercept opt-in read-only __oa_chats__ commands strictly in-process BEFORE NIP-WS cwd check and BEFORE any shell spawn
        const chatsOutcome = executeDesktopChatsCommand(reqCommand, {
          allowChatHistory: Boolean(opts.allowChatHistory),
          chatHistoryOpts
        })
        if (chatsOutcome !== null) {
          if (chatsOutcome.refused) {
            console.warn(`[desktop-bridge] REFUSED ${chatsOutcome.refusalCode} req=${reqId}`)
            const refRes = await apiJson(
              opts,
              "POST",
              `/api/desktop/hosts/${encodeURIComponent(hostId)}/results/${encodeURIComponent(reqId)}`,
              {
                status: "refused",
                refusalCode: chatsOutcome.refusalCode,
                error: chatsOutcome.error
              },
              fetchImpl
            )
            if (!refRes.ok && refRes.status === 400) {
              await apiJson(
                opts,
                "POST",
                `/api/desktop/hosts/${encodeURIComponent(hostId)}/results/${encodeURIComponent(reqId)}`,
                {
                  status: "refused",
                  refusalCode: "forbidden",
                  error: chatsOutcome.error
                },
                fetchImpl
              )
            }
          } else {
            console.log(
              `[desktop-bridge] CHATS (http) req=${reqId} exit=${String(chatsOutcome.exitCode)} duration=${chatsOutcome.durationMs}ms`
            )
            await apiJson(
              opts,
              "POST",
              `/api/desktop/hosts/${encodeURIComponent(hostId)}/results/${encodeURIComponent(reqId)}`,
              {
                status: chatsOutcome.status,
                exitCode: chatsOutcome.exitCode,
                signal: chatsOutcome.signal,
                stdout: chatsOutcome.stdout,
                stderr: chatsOutcome.stderr,
                truncated: chatsOutcome.truncated,
                durationMs: chatsOutcome.durationMs
              },
              fetchImpl
            )
          }
          if (opts.once) break
          continue
        }

        // Intercept isolated per-thread __oa_worktree__ commands strictly in-process BEFORE NIP-WS cwd check and BEFORE any shell spawn
        const worktreeOutcome = await executeDesktopWorktreeCommand(reqCommand, {
          realRoots,
          ...(worktreeOpts !== undefined ? { worktreeOpts } : {}),
          onAdmitWorktree: (wtRealPath: string) => {
            admittedWorktreeRoots.add(wtRealPath)
          },
          onRevokeWorktree: (wtRealPath: string) => {
            admittedWorktreeRoots.delete(wtRealPath)
          }
        })
        if (worktreeOutcome !== null) {
          console.log(
            `[desktop-bridge] WORKTREE (http) req=${reqId} exit=${String(worktreeOutcome.exitCode)} duration=${worktreeOutcome.durationMs}ms`
          )
          await apiJson(
            opts,
            "POST",
            `/api/desktop/hosts/${encodeURIComponent(hostId)}/results/${encodeURIComponent(reqId)}`,
            {
              status: worktreeOutcome.status,
              exitCode: worktreeOutcome.exitCode,
              signal: worktreeOutcome.signal,
              stdout: worktreeOutcome.stdout,
              stderr: worktreeOutcome.stderr,
              truncated: worktreeOutcome.truncated,
              durationMs: worktreeOutcome.durationMs
            },
            fetchImpl
          )
          if (opts.once) break
          continue
        }

        // Intercept read-only __oa_workspace__ commands strictly in-process BEFORE NIP-WS cwd check and BEFORE any shell spawn
        const workspaceOutcome = await executeDesktopWorkspaceCommand(reqCommand, {
          realRoots: [...realRoots],
          admittedWorktreeRoots: Array.from(admittedWorktreeRoots),
          ...(worktreeOpts !== undefined ? { worktreeOpts } : {})
        })
        if (workspaceOutcome !== null) {
          console.log(
            `[desktop-bridge] WORKSPACE (http) req=${reqId} exit=${String(workspaceOutcome.exitCode)} duration=${workspaceOutcome.durationMs}ms`
          )
          await apiJson(
            opts,
            "POST",
            `/api/desktop/hosts/${encodeURIComponent(hostId)}/results/${encodeURIComponent(reqId)}`,
            {
              status: workspaceOutcome.status,
              exitCode: workspaceOutcome.exitCode,
              signal: workspaceOutcome.signal,
              stdout: workspaceOutcome.stdout,
              stderr: workspaceOutcome.stderr,
              truncated: workspaceOutcome.truncated,
              durationMs: workspaceOutcome.durationMs
            },
            fetchImpl
          )
          if (opts.once) break
          continue
        }

        // Intercept Cloud ↔ Local __oa_handoff__ git snapshot/apply commands strictly in-process BEFORE NIP-WS cwd check and BEFORE any shell spawn
        const handoffOutcome = await executeDesktopHandoffCommand(reqCommand, {
          realRoots,
          admittedWorktreeRoots,
          ...(worktreeOpts !== undefined ? { worktreeOpts } : {}),
          onAdmitWorktree: (wtRealPath: string) => {
            admittedWorktreeRoots.add(wtRealPath)
          }
        })
        if (handoffOutcome !== null) {
          console.log(
            `[desktop-bridge] HANDOFF (http) req=${reqId} exit=${String(handoffOutcome.exitCode)} duration=${handoffOutcome.durationMs}ms`
          )
          await apiJson(
            opts,
            "POST",
            `/api/desktop/hosts/${encodeURIComponent(hostId)}/results/${encodeURIComponent(reqId)}`,
            {
              status: handoffOutcome.status,
              exitCode: handoffOutcome.exitCode,
              signal: handoffOutcome.signal,
              stdout: handoffOutcome.stdout,
              stderr: handoffOutcome.stderr,
              truncated: handoffOutcome.truncated,
              durationMs: handoffOutcome.durationMs
            },
            fetchImpl
          )
          if (opts.once) break
          continue
        }

        // Intercept interactive __oa_pty__ commands strictly in-process BEFORE NIP-WS cwd check and BEFORE any shell spawn
        const ptyOutcome = await executeDesktopPtyCommand(reqCommand, {
          realRoots: [...realRoots],
          admittedWorktreeRoots: Array.from(admittedWorktreeRoots),
          ...(worktreeOpts !== undefined ? { worktreeOpts } : {})
        })
        if (ptyOutcome !== null) {
          await apiJson(
            opts,
            "POST",
            `/api/desktop/hosts/${encodeURIComponent(hostId)}/results/${encodeURIComponent(reqId)}`,
            {
              status: ptyOutcome.status,
              exitCode: ptyOutcome.exitCode,
              signal: ptyOutcome.signal,
              stdout: ptyOutcome.stdout,
              stderr: ptyOutcome.stderr,
              truncated: ptyOutcome.truncated,
              durationMs: ptyOutcome.durationMs
            },
            fetchImpl
          )
          if (opts.once) break
          continue
        }

        // Intercept loopback-only __oa_preview__ commands strictly in-process BEFORE NIP-WS cwd check and BEFORE any shell spawn (#35)
        const previewOutcome = await executeDesktopPreviewCommand(reqCommand, { fetchImpl })
        if (previewOutcome !== null) {
          console.log(
            `[desktop-bridge] PREVIEW (http) req=${reqId} exit=${String(previewOutcome.exitCode)} duration=${previewOutcome.durationMs}ms`
          )
          await apiJson(
            opts,
            "POST",
            `/api/desktop/hosts/${encodeURIComponent(hostId)}/results/${encodeURIComponent(reqId)}`,
            {
              status: previewOutcome.status,
              exitCode: previewOutcome.exitCode,
              signal: previewOutcome.signal,
              stdout: previewOutcome.stdout,
              stderr: previewOutcome.stderr,
              truncated: previewOutcome.truncated,
              durationMs: previewOutcome.durationMs
            },
            fetchImpl
          )
          if (opts.once) break
          continue
        }

        // Intercept managed ACP Registry install/probe __oa_acp_runtime__ commands strictly in-process (#44)
        const acpRuntimeOutcome = await executeDesktopAcpRuntimeCommand(reqCommand, { fetchImpl })
        if (acpRuntimeOutcome !== null) {
          console.log(
            `[desktop-bridge] ACP_RUNTIME (http) req=${reqId} exit=${String(acpRuntimeOutcome.exitCode)} duration=${acpRuntimeOutcome.durationMs}ms`
          )
          await apiJson(
            opts,
            "POST",
            `/api/desktop/hosts/${encodeURIComponent(hostId)}/results/${encodeURIComponent(reqId)}`,
            {
              status: acpRuntimeOutcome.status,
              exitCode: acpRuntimeOutcome.exitCode,
              signal: acpRuntimeOutcome.signal,
              stdout: acpRuntimeOutcome.stdout,
              stderr: acpRuntimeOutcome.stderr,
              truncated: acpRuntimeOutcome.truncated,
              durationMs: acpRuntimeOutcome.durationMs
            },
            fetchImpl
          )
          if (opts.once) break
          continue
        }

        // Intercept multi-provider local __oa_provider_turn__ commands strictly in-process BEFORE shell spawn (#28)
        const providerTurnOutcome = await executeDesktopProviderTurnCommand(reqCommand, {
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
        })
        if (providerTurnOutcome !== null) {
          if (providerTurnOutcome.refused) {
            await apiJson(
              opts,
              "POST",
              `/api/desktop/hosts/${encodeURIComponent(hostId)}/results/${encodeURIComponent(reqId)}`,
              {
                status: "refused",
                refusalCode: providerTurnOutcome.refusalCode || "forbidden",
                error: providerTurnOutcome.error || "Refused local provider turn."
              },
              fetchImpl
            )
          } else {
            console.log(
              `[desktop-bridge] PROVIDER_TURN (http) req=${reqId} exit=${String(providerTurnOutcome.exitCode)} duration=${providerTurnOutcome.durationMs}ms`
            )
            await apiJson(
              opts,
              "POST",
              `/api/desktop/hosts/${encodeURIComponent(hostId)}/results/${encodeURIComponent(reqId)}`,
              {
                status: providerTurnOutcome.status,
                exitCode: providerTurnOutcome.exitCode,
                signal: providerTurnOutcome.signal,
                stdout: providerTurnOutcome.stdout,
                stderr: providerTurnOutcome.stderr,
                truncated: providerTurnOutcome.truncated,
                durationMs: providerTurnOutcome.durationMs
              },
              fetchImpl
            )
          }
          if (opts.once) break
          continue
        }

        const effectiveRoots =
          admittedWorktreeRoots.size > 0 ? [...realRoots, ...admittedWorktreeRoots] : realRoots
        const rawReqCwd = req["cwd"]
        const pathCheck =
          typeof rawReqCwd === "string"
            ? isRealPathAllowed(rawReqCwd, effectiveRoots)
            : { ok: false, realTarget: "" }
        if (!pathCheck.ok) {
          console.warn(
            `[desktop-bridge] REFUSED outside_workspace req=${reqId} cwd=${String(rawReqCwd ?? "")}`
          )
          await apiJson(
            opts,
            "POST",
            `/api/desktop/hosts/${encodeURIComponent(hostId)}/results/${encodeURIComponent(reqId)}`,
            {
              status: "refused",
              refusalCode: "outside_workspace",
              error: `Desktop host refused cwd outside admitted NIP-WS workspace roots: ${String(rawReqCwd ?? "")}`
            },
            fetchImpl
          )
          if (opts.once) break
          continue
        }

        const reqTimeoutMs =
          typeof req["timeoutMs"] === "number" && req["timeoutMs"] > 0 ? req["timeoutMs"] : 60_000

        console.log(
          `[desktop-bridge] EXEC req=${reqId} cwd=${pathCheck.realTarget} cmd=${reqCommand.slice(0, 120)}`
        )
        const result = await runCommandImpl(
          reqCommand,
          pathCheck.realTarget,
          reqTimeoutMs,
          MAX_OUTPUT_BYTES
        )
        console.log(
          `[desktop-bridge] DONE req=${reqId} status=${result.status} exit=${String(result.exitCode)} duration=${result.durationMs}ms`
        )
        const httpResult =
          result.status === "timeout" ? { ...result, status: "failed" as const } : result
        await apiJson(
          opts,
          "POST",
          `/api/desktop/hosts/${encodeURIComponent(hostId)}/results/${encodeURIComponent(reqId)}`,
          httpResult,
          fetchImpl
        )
        if (opts.once) break
      } catch (err: unknown) {
        if (stopping) break
        console.error(
          `[desktop-bridge] poll loop error:`,
          err instanceof Error ? err.message : String(err)
        )
        if (opts.once) break
        await new Promise<void>((r) => setTimeout(r, backoffMs))
        backoffMs = Math.min(15_000, backoffMs * 2)
      }
    }
  } finally {
    await defaultDesktopPtyManager.disposeAll().catch(() => undefined)
    process.removeListener("SIGINT", onSigInt)
    process.removeListener("SIGTERM", onSigTerm)
  }

  return { transport: "http" as const, hostId, grantId: activeGrantId, epoch: currentEpoch }
}

export const startDesktopHostBridge = async <TFnRef = unknown>(
  opts: DesktopBridgeParsedArgs,
  deps: StartDesktopHostBridgeDeps<TFnRef> = {}
): Promise<DesktopHostBridgeOutcome> => {
  const fetchImpl = deps.fetchImpl || fetch
  const runCommandImpl = deps.runCommandImpl || runBoundedCommand
  const hostId = resolveHostId(opts.hostId)
  const realRoots = resolveRealWorkspaces(opts.workspaces)
  const generation = Math.floor(Date.now() / 1000)

  if (!opts.httpOnly) {
    const syncAuth = await acquireSyncToken(opts, fetchImpl)
    if (
      syncAuth.ok &&
      typeof syncAuth.token === "string" &&
      typeof syncAuth.convexUrl === "string"
    ) {
      const convexOutcome = await runConvexRelay({
        opts,
        syncAuth: {
          token: syncAuth.token,
          expiresAtMs:
            typeof syncAuth.expiresAtMs === "number"
              ? syncAuth.expiresAtMs
              : Date.now() + 9 * 60_000,
          convexUrl: syncAuth.convexUrl,
          ...(typeof syncAuth.accountId === "string" ? { accountId: syncAuth.accountId } : {}),
          ...(typeof syncAuth.sid === "string" ? { sid: syncAuth.sid } : {})
        },
        hostId,
        realRoots,
        generation,
        fetchImpl,
        createClientImpl: deps.createClientImpl || null,
        makeFunctionRefImpl: deps.makeFunctionRefImpl || null,
        runCommandImpl,
        chatHistoryOpts: deps.chatHistoryOpts,
        worktreeOpts: deps.worktreeOpts
      })
      if (convexOutcome.started) {
        return { transport: "convex" as const, ...convexOutcome }
      }
      console.log(
        `[desktop-bridge] Convex reactive relay unavailable (${convexOutcome.reason}); falling back to HTTP long-poll.`
      )
    } else if (!syncAuth.ok && syncAuth.reason !== "http_only_requested") {
      console.log(
        `[desktop-bridge] sync-token did not return Convex endpoint (${syncAuth.reason}); falling back to HTTP long-poll.`
      )
    }
  }

  return await runHttpLongPollRelay({
    opts,
    hostId,
    realRoots,
    generation,
    fetchImpl,
    runCommandImpl,
    chatHistoryOpts: deps.chatHistoryOpts,
    worktreeOpts: deps.worktreeOpts
  })
}
