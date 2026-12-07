// Firm reason: 6 (Approved apps/web strict TypeScript standalone desktop-host-bridge module: relay-convex, #14322).
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type { DesktopChatsOptions } from "@openagentsinc/shared/node/desktop-chat-history.ts"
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
import { defaultDesktopPtyManager, executeDesktopPtyCommand } from "./pty.ts"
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

export const runBoundedCommand = (
  command: string,
  cwd: string,
  timeoutMs: number,
  maxCaptureBytes = MAX_OUTPUT_BYTES
): Promise<BoundedCommandResult> =>
  new Promise<BoundedCommandResult>((resolve) => {
    const startedAt = Date.now()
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

    const killTree = (sig: NodeJS.Signals): void => {
      try {
        if (!isWin && child.pid) process.kill(-child.pid, sig)
        else child.kill(sig)
      } catch {
        // already exited
      }
    }

    const timer = setTimeout(() => {
      timedOut = true
      killTree("SIGTERM")
      setTimeout(() => killTree("SIGKILL"), 2000).unref()
    }, timeoutMs)

    child.stdout.on("data", (chunk: Buffer | string) => {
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
    })

    child.stderr.on("data", (chunk: Buffer | string) => {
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
    })

    child.on("error", (err: Error) => {
      clearTimeout(timer)
      resolve({
        status: "failed" as const,
        exitCode: null,
        signal: null,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: `${Buffer.concat(stderrChunks).toString("utf8")}\n${err.message}`.trim(),
        truncated,
        durationMs: Date.now() - startedAt,
        error: err.message
      })
    })

    child.on("close", (code: number | null, signal: NodeJS.Signals | null) => {
      clearTimeout(timer)
      const stdout = Buffer.concat(stdoutChunks).toString("utf8")
      const stderr = Buffer.concat(stderrChunks).toString("utf8")
      if (timedOut) {
        resolve({
          status: "timeout" as const,
          exitCode: code,
          signal: signal || "SIGTERM",
          stdout,
          stderr: `${stderr}\n[desktop-host-bridge: command timed out after ${timeoutMs}ms]`.trim(),
          truncated,
          durationMs: Date.now() - startedAt,
          error: `Command timed out after ${timeoutMs}ms`
        })
        return
      }
      resolve({
        status: "completed" as const,
        exitCode: code,
        signal: signal || null,
        stdout,
        stderr,
        truncated,
        durationMs: Date.now() - startedAt
      })
    })
  })

export const uploadDesktopBlobToConvex = async ({
  convexUrl,
  generateUploadUrl,
  payload,
  contentType = "text/plain; charset=utf-8",
  fetchImpl = fetch
}: UploadDesktopBlobOptions): Promise<UploadDesktopBlobResult> => {
  const rawUploadUrl = await generateUploadUrl()
  if (typeof rawUploadUrl !== "string" || rawUploadUrl.trim().length === 0) {
    throw new Error("events:generateUploadUrl returned empty URL")
  }
  const uploadUrl =
    rawUploadUrl.startsWith("http://") || rawUploadUrl.startsWith("https://")
      ? rawUploadUrl
      : `${convexUrl.replace(/\/+$/, "")}${rawUploadUrl.startsWith("/") ? "" : "/"}${rawUploadUrl}`

  const bytes = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), "utf8")
  const res = await fetchImpl(uploadUrl, {
    method: "POST",
    headers: { "content-type": contentType },
    body: new Uint8Array(bytes)
  })
  if (!res.ok) {
    throw new Error(`Convex storage upload failed (HTTP ${res.status})`)
  }
  const body: unknown = await res.json()
  const bodyObj = asObj(body)
  const storageId = bodyObj["storageId"]
  if (!isObj(body) || typeof storageId !== "string" || storageId.length === 0) {
    throw new Error("Convex storage upload response missing storageId")
  }
  return { storageId, byteLength: bytes.byteLength }
}

export const prepareCompleteExecPayload = async ({
  execId,
  result,
  convexUrl,
  generateUploadUrl,
  fetchImpl = fetch
}: PrepareCompleteExecPayloadOptions): Promise<CompleteExecPayload> => {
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

    try {
      const uploaded = await uploadDesktopBlobToConvex({
        convexUrl,
        generateUploadUrl,
        payload: blobContent,
        contentType,
        fetchImpl
      })
      stdoutStorageId = uploaded.storageId
      if (stdoutBytes > MAX_OUTPUT_BYTES) {
        const notice = `\n[desktop-host-bridge: ${stdoutBytes} bytes offloaded to Convex storage ${uploaded.storageId}]`
        inlineStdout = `${sliceUtf8Bytes(rawStdout, Math.max(512, INLINE_PREVIEW_BYTES - utf8ByteLength(notice)))}${notice}`
      }
      if (stderrBytes > MAX_OUTPUT_BYTES) {
        const notice = `\n[desktop-host-bridge: ${stderrBytes} bytes offloaded to Convex storage ${uploaded.storageId}]`
        inlineStderr = `${sliceUtf8Bytes(rawStderr, Math.max(512, INLINE_PREVIEW_BYTES - utf8ByteLength(notice)))}${notice}`
      }
    } catch {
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
}

interface LoadedConvexModules {
  readonly ConvexClient: typeof import("convex/browser").ConvexClient
  readonly makeFunctionReference: typeof import("convex/server").makeFunctionReference
}

const loadConvexModules = async (): Promise<LoadedConvexModules | null> => {
  try {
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
  } catch {
    return null
  }
}

export const writeStateFileIfConfigured = (
  opts: { readonly stateFile?: string | undefined },
  payload: UnknownRecord
): void => {
  if (!opts.stateFile) return
  fs.writeFileSync(opts.stateFile, JSON.stringify(payload, null, 2), { mode: 0o600 })
}

export const runConvexRelay = async <TFnRef = unknown>({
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
  worktreeOpts = undefined
}: RunConvexRelayOptions<TFnRef>): Promise<ConvexRelayOutcome> => {
  let ConvexClientCtor: typeof import("convex/browser").ConvexClient | null = null
  let makeFnRef: ((name: string) => TFnRef) | null = makeFunctionRefImpl
  if (!createClientImpl || !makeFnRef) {
    const loaded = await loadConvexModules()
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

  const fetchFreshToken = async ({
    forceRefreshToken
  }: {
    forceRefreshToken?: boolean | undefined
  } = {}): Promise<string | null> => {
    const now = Date.now()
    if (
      !forceRefreshToken &&
      cachedToken &&
      now < cachedExpiresAtMs - SYNC_TOKEN_REFRESH_LEEWAY_MS
    ) {
      return cachedToken
    }
    const refreshed = await acquireSyncToken(opts, fetchImpl)
    if (!refreshed.ok || typeof refreshed.token !== "string") {
      const reason =
        "reason" in refreshed && typeof refreshed.reason === "string"
          ? refreshed.reason
          : "unknown"
      console.warn(`[desktop-bridge] sync-token refresh failed (${reason})`)
      return null
    }
    cachedToken = refreshed.token
    cachedExpiresAtMs =
      typeof refreshed.expiresAtMs === "number" ? refreshed.expiresAtMs : Date.now() + 9 * 60_000
    return cachedToken
  }

  let authResolve: ((ok: boolean) => void) | null = null
  const initialAuthPromise = new Promise<boolean>((resolve) => {
    authResolve = resolve
  })
  let authSettled = false
  client.setAuth(fetchFreshToken, (isAuthenticated: boolean) => {
    if (!authSettled) {
      authSettled = true
      authResolve?.(Boolean(isAuthenticated))
    } else if (!isAuthenticated && !stopping) {
      console.warn("[desktop-bridge] Convex auth dropped; awaiting JWT refresh…")
    }
  })

  const authOk = await Promise.race([
    initialAuthPromise,
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 12_000))
  ])
  if (!authOk) {
    await client.close().catch(() => undefined)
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

  const syncDiscoveredLocalAccountsConvex = async (): Promise<void> => {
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
      const fingerprint = JSON.stringify(payloadAccounts)
      if (fingerprint === lastDiscoveredFingerprint) return
      await client.mutation(refSyncLocalDiscovered, {
        desktopHostId: hostId,
        hostLabel: opts.label,
        accounts: payloadAccounts
      })
      lastDiscoveredFingerprint = fingerprint
    } catch {
      // Non-fatal: older deployments or transient errors must never block host registration.
    }
  }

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

  await collectCapabilities.refreshLocalModels?.().catch(() => undefined)
  const initialSwarmSummary = readLocalSwarmSummaryForRelay()
  const rawHostDoc = await client.mutation(refRegisterHost, {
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

  const rawGrantDoc = await client.mutation(refIssueGrant, {
    hostId,
    rights: opts.allowChatHistory ? ["consult_read", "terminal"] : ["terminal"],
    workspaceRoots: grantWorkspaceRoots,
    ttlSeconds: opts.ttlSeconds
  })
  const grantDoc = asObj(rawGrantDoc)

  await syncDiscoveredLocalAccountsConvex()

  const fallbackEpoch = typeof hostDoc["epoch"] === "number" ? hostDoc["epoch"] : 1
  let currentEpoch = typeof grantDoc["epoch"] === "number" ? grantDoc["epoch"] : fallbackEpoch
  const activeGrantId =
    typeof grantDoc["grantId"] === "string" ? grantDoc["grantId"] : String(grantDoc["grantId"] ?? "")
  const activeGrantEpoch = grantDoc["epoch"]

  writeStateFileIfConfigured(opts, {
    transport: "convex",
    convexUrl: syncAuth.convexUrl,
    hostId,
    grantId: activeGrantId,
    epoch: currentEpoch,
    origin: opts.origin,
    workspaceRoots: realRoots,
    startedAtMs: Date.now()
  })

  console.log(
    `[desktop-bridge] connected (convex) url=${syncAuth.convexUrl} host=${hostId.slice(0, 16)}… grant=${activeGrantId} epoch=${currentEpoch}`
  )
  console.log(`[desktop-bridge] admitted NIP-WS roots: ${realRoots.join(", ")}`)
  if (opts.allowChatHistory) {
    console.log(`[desktop-bridge] opt-in read-only chat history enabled (${DESKTOP_CHATS_CAPABILITY})`)
  }

  let unsubPending: ConvexUnsubscribeLike | null = null
  let doneResolve: (() => void) | null = null
  const donePromise = new Promise<void>((resolve) => {
    doneResolve = resolve
  })

  const publishHeartbeat = async (): Promise<void> => {
    if (stopping) return
    try {
      await collectCapabilities.refreshLocalModels?.().catch(() => undefined)
      const hbSwarmSummary = readLocalSwarmSummaryForRelay()
      const rawHb = await client.mutation(refHeartbeatHost, {
        hostId,
        capabilities: collectCapabilities(activeExecCount),
        ...(hbSwarmSummary !== undefined ? { swarmSummary: hbSwarmSummary } : {})
      })
      const hb = asObj(rawHb)
      const hbEpoch = hb["epoch"]
      if (isObj(rawHb) && typeof hbEpoch === "number" && hbEpoch > currentEpoch) {
        console.log(
          `[desktop-bridge] host epoch bumped remotely (${currentEpoch} -> ${hbEpoch}); local grant ${activeGrantId} revoked.`
        )
        currentEpoch = hbEpoch
      }
      await syncDiscoveredLocalAccountsConvex()
    } catch (err: unknown) {
      if (!stopping) {
        console.warn(
          `[desktop-bridge] heartbeatHost failed:`,
          err instanceof Error ? err.message : String(err)
        )
      }
    }
  }

  const heartbeatTimer = setInterval(() => {
    void publishHeartbeat()
  }, opts.heartbeatMs)
  heartbeatTimer.unref?.()

  const cleanupAndStop = async (reason: string, exitProcess = false): Promise<void> => {
    if (stopping) return
    stopping = true
    clearInterval(heartbeatTimer)
    await defaultDesktopPtyManager.disposeAll().catch(() => undefined)
    try {
      if (typeof unsubPending === "function") unsubPending()
      else if (unsubPending && typeof unsubPending.unsubscribe === "function") {
        unsubPending.unsubscribe()
      }
    } catch {
      // ignore
    }
    try {
      await client.mutation(refRevokeHost, { hostId, reason })
    } catch {
      // best-effort revoke on exit
    }
    await client.close().catch(() => undefined)
    doneResolve?.()
    if (exitProcess) {
      process.exit(0)
    }
  }

  const onSigInt = (): void => {
    console.log(
      "\n[desktop-bridge] SIGINT received — revoking NIP-HOST grant and closing Convex socket…"
    )
    void cleanupAndStop("desktop-bridge shutdown (SIGINT)", true)
  }
  const onSigTerm = (): void => {
    console.log(
      "\n[desktop-bridge] SIGTERM received — revoking NIP-HOST grant and closing Convex socket…"
    )
    void cleanupAndStop("desktop-bridge shutdown (SIGTERM)", true)
  }
  process.on("SIGINT", onSigInt)
  process.on("SIGTERM", onSigTerm)

  const seenExecIds = new Set<string>()
  const execQueue: Array<UnknownRecord> = []
  let inFlightWorkers = 0

  const pumpQueue = (): void => {
    while (!stopping && inFlightWorkers < maxRuns && execQueue.length > 0) {
      const nextExec = execQueue.shift()
      if (!nextExec) break
      inFlightWorkers += 1
      void processExec(nextExec)
        .catch((err: unknown) => {
          console.error(
            `[desktop-bridge] exec processing error:`,
            err instanceof Error ? err.message : String(err)
          )
        })
        .finally(() => {
          inFlightWorkers = Math.max(0, inFlightWorkers - 1)
          if (opts.once && inFlightWorkers === 0 && execQueue.length === 0) {
            void cleanupAndStop("desktop-bridge --once completed", false)
          } else {
            pumpQueue()
          }
        })
    }
  }

  const processExec = async (exec: UnknownRecord): Promise<void> => {
    const rawExecId = exec["execId"]
    if (stopping || typeof rawExecId !== "string" || !rawExecId) return
    const execId = rawExecId

    let claimed: unknown
    try {
      claimed = await client.mutation(refClaimExec, { execId, claimedBy: hostId })
    } catch (err: unknown) {
      // Another worker claimed it or epoch became stale
      console.warn(
        `[desktop-bridge] claimExec skipped exec=${execId}:`,
        err instanceof Error ? err.message : String(err)
      )
      return
    }

    const req: UnknownRecord = isObj(claimed) ? claimed : exec
    // Independent desktop-side NIP-HOST + NIP-WS verification before executing anything
    if (
      req["grantId"] !== activeGrantId ||
      req["epoch"] !== activeGrantEpoch ||
      currentEpoch !== activeGrantEpoch
    ) {
      await client.mutation(refCompleteExec, {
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
        console.warn(`[desktop-bridge] REFUSED ${chatsOutcome.refusalCode} exec=${execId}`)
        try {
          await client.mutation(refCompleteExec, {
            execId,
            status: "refused",
            refusalCode: chatsOutcome.refusalCode,
            error: chatsOutcome.error
          })
        } catch {
          await client.mutation(refCompleteExec, {
            execId,
            status: "refused",
            refusalCode: "forbidden",
            error: chatsOutcome.error
          })
        }
        return
      }
      console.log(
        `[desktop-bridge] CHATS (convex) exec=${execId} exit=${String(chatsOutcome.exitCode)} duration=${chatsOutcome.durationMs}ms`
      )
      const payload = await prepareCompleteExecPayload({
        execId,
        result: chatsOutcome,
        convexUrl: syncAuth.convexUrl,
        generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
        fetchImpl
      })
      await client.mutation(refCompleteExec, payload)
      return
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
        `[desktop-bridge] WORKTREE (convex) exec=${execId} exit=${String(worktreeOutcome.exitCode)} duration=${worktreeOutcome.durationMs}ms`
      )
      const payload = await prepareCompleteExecPayload({
        execId,
        result: worktreeOutcome,
        convexUrl: syncAuth.convexUrl,
        generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
        fetchImpl
      })
      await client.mutation(refCompleteExec, payload)
      return
    }

    // Intercept read-only __oa_workspace__ commands strictly in-process BEFORE NIP-WS cwd check and BEFORE any shell spawn
    const workspaceOutcome = await executeDesktopWorkspaceCommand(reqCommand, {
      realRoots: [...realRoots],
      admittedWorktreeRoots: Array.from(admittedWorktreeRoots),
      ...(worktreeOpts !== undefined ? { worktreeOpts } : {})
    })
    if (workspaceOutcome !== null) {
      console.log(
        `[desktop-bridge] WORKSPACE (convex) exec=${execId} exit=${String(workspaceOutcome.exitCode)} duration=${workspaceOutcome.durationMs}ms`
      )
      const payload = await prepareCompleteExecPayload({
        execId,
        result: workspaceOutcome,
        convexUrl: syncAuth.convexUrl,
        generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
        fetchImpl
      })
      await client.mutation(refCompleteExec, payload)
      return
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
        `[desktop-bridge] HANDOFF (convex) exec=${execId} exit=${String(handoffOutcome.exitCode)} duration=${handoffOutcome.durationMs}ms`
      )
      const payload = await prepareCompleteExecPayload({
        execId,
        result: handoffOutcome,
        convexUrl: syncAuth.convexUrl,
        generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
        fetchImpl
      })
      await client.mutation(refCompleteExec, payload)
      return
    }

    // Intercept interactive __oa_pty__ commands strictly in-process BEFORE NIP-WS cwd check and BEFORE any shell spawn
    const ptyOutcome = await executeDesktopPtyCommand(reqCommand, {
      realRoots: [...realRoots],
      admittedWorktreeRoots: Array.from(admittedWorktreeRoots),
      ...(worktreeOpts !== undefined ? { worktreeOpts } : {})
    })
    if (ptyOutcome !== null) {
      const payload = await prepareCompleteExecPayload({
        execId,
        result: ptyOutcome,
        convexUrl: syncAuth.convexUrl,
        generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
        fetchImpl
      })
      await client.mutation(refCompleteExec, payload)
      return
    }

    // Intercept loopback-only __oa_preview__ commands strictly in-process BEFORE NIP-WS cwd check and BEFORE any shell spawn (#35)
    const previewOutcome = await executeDesktopPreviewCommand(reqCommand, { fetchImpl })
    if (previewOutcome !== null) {
      console.log(
        `[desktop-bridge] PREVIEW (convex) exec=${execId} exit=${String(previewOutcome.exitCode)} duration=${previewOutcome.durationMs}ms`
      )
      const payload = await prepareCompleteExecPayload({
        execId,
        result: previewOutcome,
        convexUrl: syncAuth.convexUrl,
        generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
        fetchImpl
      })
      await client.mutation(refCompleteExec, payload)
      return
    }

    // Intercept managed ACP Registry install/probe __oa_acp_runtime__ commands strictly in-process (#44)
    const acpRuntimeOutcome = await executeDesktopAcpRuntimeCommand(reqCommand, { fetchImpl })
    if (acpRuntimeOutcome !== null) {
      console.log(
        `[desktop-bridge] ACP_RUNTIME (convex) exec=${execId} exit=${String(acpRuntimeOutcome.exitCode)} duration=${acpRuntimeOutcome.durationMs}ms`
      )
      const payload = await prepareCompleteExecPayload({
        execId,
        result: acpRuntimeOutcome,
        convexUrl: syncAuth.convexUrl,
        generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
        fetchImpl
      })
      await client.mutation(refCompleteExec, payload)
      return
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
        await client.mutation(refCompleteExec, {
          execId,
          status: "refused",
          refusalCode: providerTurnOutcome.refusalCode || "forbidden",
          error: providerTurnOutcome.error || "Refused local provider turn."
        })
        return
      }
      console.log(
        `[desktop-bridge] PROVIDER_TURN (convex) exec=${execId} exit=${String(providerTurnOutcome.exitCode)} duration=${providerTurnOutcome.durationMs}ms`
      )
      const payload = await prepareCompleteExecPayload({
        execId,
        result: providerTurnOutcome,
        convexUrl: syncAuth.convexUrl,
        generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
        fetchImpl
      })
      await client.mutation(refCompleteExec, payload)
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
      console.warn(
        `[desktop-bridge] REFUSED outside_workspace exec=${execId} cwd=${String(rawReqCwd ?? "")}`
      )
      await client.mutation(refCompleteExec, {
        execId,
        status: "refused",
        refusalCode: "outside_workspace",
        error: `Desktop host refused cwd outside admitted NIP-WS workspace roots: ${String(rawReqCwd ?? "")}`
      })
      return
    }

    const reqTimeoutMs =
      typeof req["timeoutMs"] === "number" && req["timeoutMs"] > 0 ? req["timeoutMs"] : 60_000

    activeExecCount += 1
    if (!opts.once) void publishHeartbeat()
    let result: RunCommandResult
    try {
      console.log(
        `[desktop-bridge] EXEC (convex) exec=${execId} active=${activeExecCount}/${maxRuns} cwd=${pathCheck.realTarget} cmd=${reqCommand.slice(0, 120)}`
      )
      result = await runCommandImpl(
        reqCommand,
        pathCheck.realTarget,
        reqTimeoutMs,
        MAX_CONVEX_CAPTURE_BYTES
      )
      console.log(
        `[desktop-bridge] DONE (convex) exec=${execId} status=${result.status} exit=${String(result.exitCode)} duration=${result.durationMs}ms`
      )
    } finally {
      activeExecCount = Math.max(0, activeExecCount - 1)
      if (!opts.once) void publishHeartbeat()
    }

    const payload = await prepareCompleteExecPayload({
      execId,
      result,
      convexUrl: syncAuth.convexUrl,
      generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
      fetchImpl
    })
    await client.mutation(refCompleteExec, payload)
  }

  unsubPending = client.onUpdate(
    refPendingForHost,
    { hostId, limit: 20 },
    (pendingList: unknown) => {
      if (stopping) return
      const items = Array.isArray(pendingList) ? pendingList : []
      for (const exec of items) {
        if (!isObj(exec) || typeof exec["execId"] !== "string") continue
        const execId = exec["execId"]
        if (seenExecIds.has(execId)) continue
        seenExecIds.add(execId)
        execQueue.push(exec)
      }
      pumpQueue()
      if (opts.once && items.length === 0 && inFlightWorkers === 0 && execQueue.length === 0) {
        void cleanupAndStop("desktop-bridge --once idle", false)
      }
    },
    (err: unknown) => {
      if (!stopping) {
        console.error(
          "[desktop-bridge] pendingForHost subscription error:",
          err instanceof Error ? err.message : String(err)
        )
      }
    }
  )

  await donePromise
  process.removeListener("SIGINT", onSigInt)
  process.removeListener("SIGTERM", onSigTerm)
  return { started: true as const, hostId, grantId: activeGrantId, epoch: currentEpoch }
}
