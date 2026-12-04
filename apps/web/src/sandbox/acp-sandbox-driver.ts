// Firm reason: 6 (Focused ACP & Antigravity sandbox driver extracted from provider-drivers.ts #14343).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Scope from "effect/Scope"
import {
  agentSupportsMcpOverAcp,
  attachAcpClientCapabilities,
  CLIENT_METHODS,
  createAcpEventNormalizer,
  makeAcpClient,
  makeAcpStdioTransport,
  normalizeAcpUpdateToCanonicalEvents,
  type AcpAttachedCapabilities,
  type AcpClient,
  type AcpEventNormalizer,
  type AcpInitializeResult,
  type AcpMcpServer,
  type AcpStdioTransport,
  type AttachAcpClientCapabilitiesOptions
} from "../acp/index.ts"
import {
  buildHarnessMcpGatewayConfig,
  createTurnLifecycleSettler,
  getProviderCapabilities,
  type AcpHarnessFlavor,
  type CanonicalCloudEventInput,
  type TurnLifecycleSettler
} from "@openagentsinc/shared/provider-adapter-core.ts"
import { buildSanitizedChildEnv, redactProviderSecrets } from "@openagentsinc/shared/provider-security.ts"
import type {
  CreateSandboxDriverOptions,
  MultiInstanceAcpDriverPool,
  SandboxDriverHandle,
  SandboxDriverStartTurnInput
} from "./driver-types.ts"

const DEFAULT_RPC_TIMEOUT_MS = 15_000

interface PendingAcpPermissionEntry {
  readonly options: ReadonlyArray<{ readonly optionId: string; readonly kind: string }>
  readonly deferred: Deferred.Deferred<Readonly<Record<string, unknown>>>
}

const asPlainRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null

const canonicalizeCwd = (cwd: string): string => {
  const resolved = path.resolve(cwd)
  try {
    return fs.realpathSync(resolved)
  } catch {
    return resolved
  }
}

const buildProjectInstructionsBlock = (input: SandboxDriverStartTurnInput): string => {
  const parts: Array<string> = []
  if (input.pinnedContext && input.pinnedContext.trim().length > 0) {
    parts.push(input.pinnedContext.trim())
  }
  if (input.memoryDoc && input.memoryDoc.trim().length > 0) {
    parts.push(`## Project Memory (MEMORY.md)\n${input.memoryDoc.trim()}`)
  }
  if (input.recall && input.recall.length > 0) {
    const recallLines = input.recall
      .slice(-4)
      .map((pair, i) => `### Prior Turn ${i + 1}\nUser: ${pair.task}\nAssistant: ${pair.reply}`)
    parts.push(`## Recent Conversation Context\n${recallLines.join("\n\n")}`)
  }
  return parts.join("\n\n").trim()
}

const emitThroughSettler = (
  settler: TurnLifecycleSettler,
  events: ReadonlyArray<CanonicalCloudEventInput>,
  onEvent: (ev: CanonicalCloudEventInput) => void
) => {
  const settledEvents = settler.observeMany(events)
  for (const ev of settledEvents) {
    onEvent(ev)
  }
}

export const createAcpSandboxDriver = (
  harness: AcpHarnessFlavor,
  opts: CreateSandboxDriverOptions
): SandboxDriverHandle => {
  const capabilities = getProviderCapabilities(harness)
  const rpcTimeoutMs = opts.rpcTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS

  let activeScope: Scope.Closeable | null = null
  let activeTransport: AcpStdioTransport | null = null
  let activeClient: AcpClient | null = null
  let activeAttachedCaps: AcpAttachedCapabilities | null = null
  let activeInitResult: AcpInitializeResult | null = null
  let activeInstanceId = 0

  let initialized = false
  let settler: TurnLifecycleSettler = createTurnLifecycleSettler()
  let normalizer: AcpEventNormalizer = createAcpEventNormalizer({
    provider: harness === "acp" ? "unknown" : "google",
    now: opts.now
  })
  let acpSessionId = ""
  let supportsAntigravitySystemAppend = false
  let sentInitialContext = false
  let userStopped = false
  let activeLaunchKey = ""
  let currentRuntimeId = opts.runtimeLaunch?.runtimeId
  let nextPermissionTicket = 1
  let tempAgyHomeDir: string | null = null
  const pendingPermissions = new Map<number, PendingAcpPermissionEntry>()

  const cancelAllPendingPermissions = () => {
    for (const [ticket, entry] of pendingPermissions.entries()) {
      pendingPermissions.delete(ticket)
      Deferred.doneUnsafe(entry.deferred, Exit.succeed({ outcome: { outcome: "cancelled" } }))
    }
  }

  const teardownActiveRuntime = async (): Promise<void> => {
    const scopeToClose = activeScope
    const dirToRemove = tempAgyHomeDir
    tempAgyHomeDir = null
    activeInstanceId += 1
    activeScope = null
    activeTransport = null
    activeClient = null
    activeAttachedCaps = null
    activeInitResult = null
    initialized = false
    acpSessionId = ""
    sentInitialContext = false
    supportsAntigravitySystemAppend = false
    cancelAllPendingPermissions()
    if (scopeToClose) {
      await Effect.runPromise(Scope.close(scopeToClose, Exit.void).pipe(Effect.ignore))
    }
    if (dirToRemove) {
      try {
        fs.rmSync(dirToRemove, { recursive: true, force: true })
      } catch {
        // best-effort temp GEMINI_HOME cleanup
      }
    }
  }

  const resolveLaunchConfig = (
    input?: SandboxDriverStartTurnInput
  ): {
    readonly binary: string
    readonly args: ReadonlyArray<string>
    readonly cwdOverride?: string | undefined
    readonly extraEnv?: Readonly<Record<string, string | undefined>> | undefined
    readonly runtimeId?: string | undefined
    readonly registryAgentId?: string | undefined
  } => {
    const launch = input?.runtimeLaunch ?? opts.runtimeLaunch
    if (launch && launch.command.trim().length > 0) {
      return {
        binary: launch.command.trim(),
        args: launch.args ? [...launch.args] : [],
        ...(launch.cwd && launch.cwd.trim().length > 0 ? { cwdOverride: launch.cwd.trim() } : {}),
        ...(launch.env !== undefined ? { extraEnv: launch.env } : {}),
        ...(launch.runtimeId !== undefined ? { runtimeId: launch.runtimeId } : {}),
        ...(launch.registryAgentId !== undefined ? { registryAgentId: launch.registryAgentId } : {})
      }
    }
    if (opts.binary && opts.binary.trim().length > 0) {
      return { binary: opts.binary.trim(), args: opts.args ?? [] }
    }
    if (harness === "gemini-acp") {
      return {
        binary: (process.env["OA_GEMINI_BIN"] ?? "gemini").trim(),
        args: opts.args ?? ["--experimental-acp"]
      }
    }
    if (harness === "antigravity-acp") {
      return {
        binary: (process.env["OA_ANTIGRAVITY_BIN"] ?? "agy").trim(),
        args: opts.args ?? ["acp", "--stdio", "--process-per-session", "--disable-telemetry"]
      }
    }
    const rawBin = (process.env["OA_ACP_BIN"] ?? "").trim()
    const rawArgs = (process.env["OA_ACP_ARGS"] ?? "")
      .trim()
      .split(/\s+/)
      .filter((s) => s.length > 0)
    return {
      binary: rawBin,
      args: opts.args ?? rawArgs
    }
  }

  const ensureInitializedProcess = async (input: SandboxDriverStartTurnInput): Promise<void> => {
    const resolved = resolveLaunchConfig(input)
    const cwd = canonicalizeCwd(resolved.cwdOverride ?? input.cwd)
    const nextLaunchKey = JSON.stringify({
      runtimeId: resolved.runtimeId ?? "",
      registryAgentId: resolved.registryAgentId ?? "",
      binary: resolved.binary,
      args: resolved.args,
      cwd
    })

    if (
      initialized &&
      activeClient !== null &&
      activeTransport !== null &&
      activeLaunchKey === nextLaunchKey
    ) {
      return
    }

    await teardownActiveRuntime()
    if (userStopped) return

    const { binary, args } = resolved
    if (!binary) {
      throw new Error(
        `No executable configured for "${harness}" harness. Set runtimeLaunch.command, OA_ACP_BIN, or pass an explicit binary.`
      )
    }
    currentRuntimeId = resolved.runtimeId
    activeLaunchKey = nextLaunchKey

    const envOverrides: Record<string, string | undefined> = {
      ...(input.isolationEnv ?? {}),
      SSH_CONNECTION: "1",
      GIT_TERMINAL_PROMPT: "0",
      OA_CLOUD_SANDBOX: "1",
      OA_SANDBOX_BASE_URL: input.loopbackBaseUrl.replace(/\/+$/, ""),
      OA_SANDBOX_SESSION_SECRET: input.mcpGatewaySecret,
      OA_SANDBOX_GATEWAY_URL: input.mcpGatewayUrl,
      OA_SANDBOX_GATEWAY_SECRET: input.mcpGatewaySecret
    }

    if (harness !== "acp") {
      if (harness === "antigravity-acp") {
        envOverrides["AGY_CLI_DISABLE_AUTO_UPDATE"] = "true"
        envOverrides["NO_COLOR"] = "1"
      }
      if (input.localConfigDir && input.localConfigDir.trim().length > 0) {
        envOverrides["GEMINI_HOME"] = input.localConfigDir.trim()
      } else {
        if (harness === "antigravity-acp") {
          const isolatedHome = fs.mkdtempSync(path.join(os.tmpdir(), "oa-agy-home-"))
          fs.chmodSync(isolatedHome, 0o700)
          const cliCfgDir = path.join(isolatedHome, "antigravity-cli")
          fs.mkdirSync(cliCfgDir, { recursive: true, mode: 0o700 })
          fs.writeFileSync(
            path.join(cliCfgDir, "settings.json"),
            `${JSON.stringify({ modelProvider: "gemini", showTips: false, showFeedbackSurvey: false }, null, 2)}\n`,
            { mode: 0o600 }
          )
          tempAgyHomeDir = isolatedHome
          envOverrides["GEMINI_HOME"] = isolatedHome
          envOverrides["AGY_ACP_FORCE_FILE_STORAGE"] = "1"
        }
        envOverrides["GOOGLE_GEMINI_BASE_URL"] = `${input.loopbackBaseUrl.replace(/\/+$/, "")}/local/providers/google`
        envOverrides["GEMINI_API_KEY"] = input.providerProxySecret
      }
    }

    if (resolved.extraEnv) {
      for (const [k, v] of Object.entries(resolved.extraEnv)) {
        if (k.trim().length > 0) {
          envOverrides[k] = v
        }
      }
    }

    const childEnv = buildSanitizedChildEnv(process.env, envOverrides, {
      stripGoogleAppCredentials: true
    })

    const instanceId = activeInstanceId + 1
    activeInstanceId = instanceId

    let exitNotified = false
    const notifyExit = (code: number | null, signal: NodeJS.Signals | null, errText: string) => {
      if (exitNotified) return
      exitNotified = true
      opts.onExit?.(code, signal, errText)
    }

    const scope = await Effect.runPromise(Scope.make())
    try {
      const { transport, client, attachedCaps } = await Effect.runPromise(
        Effect.gen(function* () {
          const stdioTransport = yield* makeAcpStdioTransport({
            command: binary,
            args: [...args],
            cwd,
            env: childEnv,
            exactEnv: true,
            ...(input.uid !== undefined ? { uid: input.uid } : {}),
            ...(input.gid !== undefined ? { gid: input.gid } : {}),
            gracefulShutdownMs: 250
          })

          const acpClient = yield* makeAcpClient(stdioTransport, {
            defaultTimeoutMs: rpcTimeoutMs,
            onTransportClosed: (err) =>
              Effect.sync(() => {
                if (activeInstanceId !== instanceId) return
                const stderrText = (err?.stderr ?? stdioTransport.getStderr()).trim()
                const exitCode = err?.exitCode ?? null
                const signal = (err?.signal ?? null) as NodeJS.Signals | null
                activeClient = null
                activeTransport = null
                activeAttachedCaps = null
                activeInitResult = null
                initialized = false
                acpSessionId = ""
                sentInitialContext = false
                cancelAllPendingPermissions()
                if (!settler.isSettled()) {
                  const settled = settler.settleOnAbort({
                    reason: userStopped ? "stopped" : exitCode === 0 ? "process_exit" : "failed",
                    message: userStopped
                      ? ""
                      : redactProviderSecrets(
                          stderrText ||
                            err?.message ||
                            `ACP process (${harness}) exited unexpectedly`
                        ),
                    nowMs: opts.now?.()
                  })
                  for (const ev of settled) opts.onEvent(ev)
                }
                notifyExit(exitCode, signal, stderrText)
              })
          })

          const defaultPermissionHandler: NonNullable<
            AttachAcpClientCapabilitiesOptions["requestPermission"]
          > = (rawParams) =>
            Effect.gen(function* () {
              const rec = asPlainRecord(rawParams) ?? {}
              const ticket = nextPermissionTicket++
              const rawOpts = Array.isArray(rec["options"]) ? rec["options"] : []
              const parsedOptions: Array<{ readonly optionId: string; readonly kind: string }> = []
              for (const item of rawOpts) {
                const o = asPlainRecord(item)
                if (!o || typeof o["optionId"] !== "string") continue
                parsedOptions.push({
                  optionId: o["optionId"],
                  kind: typeof o["kind"] === "string" ? o["kind"] : ""
                })
              }
              const deferred = yield* Deferred.make<Readonly<Record<string, unknown>>>()
              pendingPermissions.set(ticket, { options: parsedOptions, deferred })
              const approvalEv = normalizer.normalizePermissionRequest(rec, ticket)
              emitThroughSettler(settler, [approvalEv], opts.onEvent)
              return yield* Deferred.await(deferred).pipe(
                Effect.ensuring(Effect.sync(() => pendingPermissions.delete(ticket)))
              )
            })

          const caps = yield* attachAcpClientCapabilities(acpClient, {
            ...(opts.acpCapabilities ?? {}),
            requestPermission: opts.acpCapabilities?.requestPermission ?? defaultPermissionHandler
          })

          acpClient.rpc.addNotificationListener((notification) => {
            if (activeInstanceId !== instanceId) return
            if (notification.method !== CLIENT_METHODS.session_update) return
            const paramsRec = asPlainRecord(notification.params)
            const update = asPlainRecord(paramsRec?.["update"])
            if (!update) return
            const canonical =
              typeof update["sessionUpdate"] === "string"
                ? normalizer.normalizeUpdate(update)
                : normalizeAcpUpdateToCanonicalEvents(update, {
                    provider: harness === "acp" ? "unknown" : "google",
                    now: opts.now
                  })
            emitThroughSettler(settler, canonical, opts.onEvent)
          })

          return { transport: stdioTransport, client: acpClient, attachedCaps: caps }
        }).pipe(Scope.provide(scope))
      )

      activeScope = scope
      activeTransport = transport
      activeClient = client
      activeAttachedCaps = attachedCaps

      const initRes = await Effect.runPromise(
        client.initialize(
          {
            clientInfo: { name: "openagents", version: "1.0.0" },
            clientCapabilities: attachedCaps.clientCapabilities
          },
          { mode: "negotiate", timeoutMs: rpcTimeoutMs }
        )
      )

      if (harness === "antigravity-acp") {
        const caps = asPlainRecord(initRes.raw["agentCapabilities"]) ?? initRes.agentCapabilities.raw
        const meta = asPlainRecord(caps["_meta"])
        const ag = asPlainRecord(meta?.["antigravity"])
        const sp = asPlainRecord(ag?.["systemPrompt"])
        supportsAntigravitySystemAppend = sp?.["append"] === true
      } else {
        supportsAntigravitySystemAppend = false
      }

      if (activeInstanceId === instanceId) {
        activeInitResult = initRes
        initialized = true
      }
    } catch (err) {
      if (activeInstanceId === instanceId) {
        await teardownActiveRuntime()
      } else {
        await Effect.runPromise(Scope.close(scope, Exit.void).pipe(Effect.ignore))
      }
      throw err
    }
  }

  const sendTurn: SandboxDriverHandle["sendTurn"] = async (input) => {
    userStopped = false
    const turnSettler = createTurnLifecycleSettler()
    settler = turnSettler
    normalizer = createAcpEventNormalizer({
      provider: harness === "acp" ? "unknown" : input.provider === "openagents" ? "google" : input.provider,
      providerAccountId: input.providerAccountId,
      now: opts.now
    })

    try {
      await ensureInitializedProcess(input)
      if (userStopped) return
      const client = activeClient
      if (!client) throw new Error("ACP client unavailable")

      const cwd = canonicalizeCwd(input.runtimeLaunch?.cwd ?? opts.runtimeLaunch?.cwd ?? input.cwd)
      const instructions = buildProjectInstructionsBlock(input)
      const mcpCfg = buildHarnessMcpGatewayConfig({
        gatewayUrl: input.mcpGatewayUrl,
        sessionSecret: input.mcpGatewaySecret
      })

      if (!acpSessionId) {
        const mcpServers: Array<AcpMcpServer> = []
        if (
          activeAttachedCaps?.mcpOverAcp &&
          activeInitResult &&
          agentSupportsMcpOverAcp(activeInitResult)
        ) {
          mcpServers.push(...activeAttachedCaps.mcpOverAcp.getServerDeclarations())
        }
        for (const s of mcpCfg.acpMcpServers) {
          mcpServers.push({
            type: "http",
            name: s.name,
            url: s.url,
            headers: s.headers
          })
        }

        const antigravityMeta =
          harness === "antigravity-acp" &&
          supportsAntigravitySystemAppend &&
          instructions.length > 0
            ? {
                antigravity: {
                  systemPrompt: { append: instructions }
                }
              }
            : undefined
        if (antigravityMeta !== undefined) {
          sentInitialContext = true
        }

        const openNewSession = () =>
          Effect.runPromise(
            client.session.new(
              {
                cwd,
                mcpServers,
                ...(antigravityMeta !== undefined ? { _meta: antigravityMeta } : {})
              },
              { timeoutMs: rpcTimeoutMs }
            )
          )

        let sessionRes: Awaited<ReturnType<typeof openNewSession>>
        try {
          sessionRes = await openNewSession()
        } catch (openErr) {
          const errMsg = openErr instanceof Error ? openErr.message : String(openErr)
          const isAuthRequired =
            (openErr &&
              typeof openErr === "object" &&
              "code" in openErr &&
              (openErr as { code?: unknown }).code === -32000) ||
            /-32000\b/.test(errMsg) ||
            /authentication required/i.test(errMsg)
          if (
            harness === "antigravity-acp" &&
            isAuthRequired &&
            !(input.localConfigDir && input.localConfigDir.trim().length > 0) &&
            Boolean(input.providerProxySecret.trim())
          ) {
            await Effect.runPromise(
              client.authenticate({ methodId: "gemini-api-key" }, { timeoutMs: rpcTimeoutMs })
            )
            sessionRes = await openNewSession()
          } else {
            throw openErr
          }
        }
        acpSessionId = sessionRes.sessionId || input.sessionId
        if (userStopped) return
      }

      if (userStopped) return

      const promptText =
        !sentInitialContext && instructions.length > 0
          ? `${instructions}\n\n---\n\n${input.task}`
          : input.task
      sentInitialContext = true

      const promptRes = await Effect.runPromise(
        client.session.promptUntilIdle(
          {
            sessionId: acpSessionId,
            prompt: [{ type: "text", text: promptText }]
          },
          { timeoutMs: rpcTimeoutMs }
        )
      )
      const canonical = normalizer.normalizePromptResult(promptRes.raw)
      emitThroughSettler(turnSettler, canonical, opts.onEvent)
    } catch (err) {
      const msg = redactProviderSecrets(err instanceof Error ? err.message : String(err))
      if (!turnSettler.isSettled()) {
        const settled = turnSettler.settleOnAbort({
          reason: userStopped ? "stopped" : "failed",
          message: userStopped ? "" : msg,
          nowMs: opts.now?.()
        })
        for (const ev of settled) opts.onEvent(ev)
      }
    }
  }

  const choosePermissionOption = (
    options: ReadonlyArray<{ readonly optionId: string; readonly kind: string }>,
    allow: boolean,
    explicitOption?: string | undefined
  ) => {
    if (explicitOption && explicitOption.trim().length > 0) {
      const exact = options.find((o) => o.optionId === explicitOption.trim())
      if (exact) return exact
    }
    if (allow) {
      return (
        options.find((o) => o.kind === "allow_once") ??
        options.find((o) => o.kind === "allow_always") ??
        options.find((o) => o.optionId.includes("allow")) ??
        options[0]
      )
    }
    return (
      options.find((o) => o.kind === "reject_once") ??
      options.find((o) => o.kind === "reject_always") ??
      options.find((o) => o.optionId.includes("reject") || o.optionId.includes("deny"))
    )
  }

  const approve: SandboxDriverHandle["approve"] = async (req) => {
    const pending = pendingPermissions.get(req.ticket)
    pendingPermissions.delete(req.ticket)
    emitThroughSettler(
      settler,
      [
        {
          kind: "approval",
          approvalStatus: req.answer ? "approved" : "denied",
          ticket: req.ticket,
          text: req.why ?? "",
          createdAtMs: opts.now?.() ?? Date.now()
        }
      ],
      opts.onEvent
    )
    if (!pending) return
    const chosen = choosePermissionOption(pending.options, req.answer, req.option)
    await Effect.runPromise(
      Deferred.succeed(
        pending.deferred,
        chosen
          ? { outcome: { outcome: "selected", optionId: chosen.optionId } }
          : { outcome: { outcome: "cancelled" } }
      )
    )
  }

  const steer: SandboxDriverHandle["steer"] = async (req) => {
    if (!capabilities.midTurnSteer || !activeClient || !acpSessionId) return
    await Effect.runPromise(
      activeClient.session.prompt(
        {
          sessionId: acpSessionId,
          prompt: [{ type: "text", text: req.steer }]
        },
        { timeoutMs: rpcTimeoutMs }
      )
    )
  }

  const stop: SandboxDriverHandle["stop"] = async () => {
    userStopped = true
    if (activeClient && acpSessionId) {
      await Effect.runPromise(
        activeClient.session.cancel({ sessionId: acpSessionId }).pipe(Effect.ignore)
      )
    }
    if (!settler.isSettled()) {
      const settled = settler.settleOnAbort({
        reason: "stopped",
        message: "",
        nowMs: opts.now?.()
      })
      for (const ev of settled) opts.onEvent(ev)
    }
  }

  return {
    harness,
    get runtimeId() {
      return currentRuntimeId
    },
    capabilities,
    sendTurn,
    approve,
    steer,
    stop,
    dispose: async () => {
      userStopped = true
      activeLaunchKey = ""
      await teardownActiveRuntime()
    }
  }
}

export type { MultiInstanceAcpDriverPool }

export const createMultiInstanceAcpDriverPool = (): MultiInstanceAcpDriverPool => {
  const handles = new Map<string, SandboxDriverHandle>()
  return {
    getOrCreate: (sessionKey, harness, opts) => {
      const key = `${sessionKey}::${opts.runtimeLaunch?.runtimeId ?? harness}`
      const existing = handles.get(key)
      if (existing) return existing
      const created = createAcpSandboxDriver(harness, opts)
      handles.set(key, created)
      return created
    },
    get: (sessionKey) => handles.get(sessionKey),
    size: () => handles.size,
    disposeOne: async (sessionKey) => {
      for (const [key, handle] of handles.entries()) {
        if (key === sessionKey || key.startsWith(`${sessionKey}::`)) {
          handles.delete(key)
          await handle.dispose()
        }
      }
    },
    disposeAll: async () => {
      const entries = [...handles.values()]
      handles.clear()
      await Promise.all(entries.map((h) => h.dispose()))
    }
  }
}
