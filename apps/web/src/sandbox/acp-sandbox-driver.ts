// Firm reason: 6 (Focused ACP & Antigravity sandbox driver with full protocol waterfall, config sync, diff cache, and dual-question support #14344).
import fs from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import * as Data from "effect/Data"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as ManagedRuntime from "effect/ManagedRuntime"
import * as Scope from "effect/Scope"
import {
  AcpProtocolError,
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
  type AcpPromptResult,
  type AcpStdioTransport,
  type AttachAcpClientCapabilitiesOptions
} from "../acp/index.ts"
import {
  AntigravityConfigOptionsCache,
  buildElicitationResponseFromAnswer,
  buildHarnessMcpGatewayConfig,
  CC_EV_APPROVAL,
  clampAntigravityThoughtLevel,
  classifyProviderUsageLimit,
  computeAcpLaunchFingerprint,
  createTurnLifecycleSettler,
  encodeUsageLimitCloudEvent,
  extractAntigravitySecurityWarning,
  getProviderCapabilities,
  isAntigravityPermissionQuestion,
  mapPermissionModeToAntigravityMode,
  normalizeAntigravityPlanUpdate,
  normalizeAntigravityToolInvocation,
  parseAntigravityConfigOptions,
  parseElicitationCreateQuestion,
  stripAntigravityToolOutputNoise,
  synthesizeUnifiedDiffFromSnapshots,
  type AcpHarnessFlavor,
  type CanonicalCloudEventInput,
  type ParsedAntigravitySessionConfig,
  type ParsedElicitationQuestionPrompt,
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
const DEFAULT_PROMPT_IDLE_TIMEOUT_MS = 30 * 60_000
const MAX_AGY_SANDBOX_FS_READ_BYTES = 256 * 1024

interface PendingAcpPermissionEntry {
  readonly kind: "permission"
  readonly options: ReadonlyArray<{ readonly optionId: string; readonly kind: string }>
  readonly deferred: Deferred.Deferred<Readonly<Record<string, unknown>>>
}

interface PendingAcpElicitationEntry {
  readonly kind: "elicitation"
  readonly parsed: ParsedElicitationQuestionPrompt
  readonly deferred: Deferred.Deferred<Readonly<Record<string, unknown>>>
}

type PendingAcpInteractionEntry = PendingAcpPermissionEntry | PendingAcpElicitationEntry

const asPlainRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null

const canonicalizeCwd = (cwd: string): string => {
  const resolved = path.resolve(cwd)
  try {
    return fs.realpathSync(resolved)
  } catch {
    const parent = path.dirname(resolved)
    try {
      return path.join(fs.realpathSync(parent), path.basename(resolved))
    } catch {
      return resolved
    }
  }
}

const isWithinRoots = (candidatePath: string, roots: ReadonlyArray<string>): boolean => {
  const canonCandidate = canonicalizeCwd(candidatePath)
  for (const r of roots) {
    const canonRoot = canonicalizeCwd(r)
    const rel = path.relative(canonRoot, canonCandidate)
    if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) {
      return true
    }
  }
  return false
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
  const driverRuntime = ManagedRuntime.make(Layer.empty)
  let driverDisposed = false
  let runtimeDisposed = false
  const capabilities = getProviderCapabilities(harness)
  const rpcTimeoutMs = opts.rpcTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS
  const configCache = new AntigravityConfigOptionsCache(60_000)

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
  let httpMcpSupported = false
  let currentConfig: ParsedAntigravitySessionConfig | null = null
  let lastPlanSignature = ""
  let sentInitialContext = false
  let userStopped = false
  let activeLaunchKey = ""
  let currentRuntimeId = opts.runtimeLaunch?.runtimeId
  let nextPermissionTicket = 1
  let promptsInFlight = 0
  let turnReplyText = ""
  let tempAgyHomeDir: string | null = null

  const pendingPermissions = new Map<number, PendingAcpInteractionEntry>()
  const readSnapshots = new Map<string, string | null>()
  const synthesizedDiffByPath = new Map<string, string>()
  const knownToolPaths = new Map<string, string>()
  const activityBumpListeners = new Set<() => void>()

  const bumpActivity = () => {
    for (const fn of activityBumpListeners) fn()
  }

  const resolveDeferredSync = <A, E>(deferred: Deferred.Deferred<A, E>, value: A): void => {
    if (!runtimeDisposed) {
      driverRuntime.runSync(Deferred.succeed(deferred, value))
    }
  }

  const cancelAllPendingPermissionsEffect: Effect.Effect<void> = Effect.gen(function*() {
    for (const [ticket, entry] of [...pendingPermissions.entries()]) {
      pendingPermissions.delete(ticket)
      if (entry.kind === "elicitation") {
        yield* Deferred.succeed(entry.deferred, { action: "cancel" })
      } else {
        yield* Deferred.succeed(entry.deferred, { outcome: { outcome: "cancelled" } })
      }
    }
  })

  const cancelAllPendingPermissions = () => {
    if (!runtimeDisposed) {
      driverRuntime.runSync(cancelAllPendingPermissionsEffect)
    }
  }

  const teardownActiveRuntimeEffect = Effect.fn("AcpSandboxDriver.teardownActiveRuntime")(
    function*(preserveSessionId = false) {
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
      if (!preserveSessionId) {
        acpSessionId = ""
        sentInitialContext = false
      }
      supportsAntigravitySystemAppend = false
      yield* cancelAllPendingPermissionsEffect
      if (scopeToClose) {
        yield* Scope.close(scopeToClose, Exit.void).pipe(Effect.ignore)
      }
      if (dirToRemove) {
        try {
          fs.rmSync(dirToRemove, { recursive: true, force: true })
        } catch {
          // best-effort temp GEMINI_HOME cleanup
        }
      }
    }
  )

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

  const postProcessAntigravityEvents = (
    rawUpdate: Readonly<Record<string, unknown>>,
    events: ReadonlyArray<CanonicalCloudEventInput>,
    cwd: string
  ): ReadonlyArray<CanonicalCloudEventInput> => {
    if (harness !== "antigravity-acp") return events

    const su = typeof rawUpdate["sessionUpdate"] === "string" ? rawUpdate["sessionUpdate"] : ""
    if (su === "plan" || su === "plan_update") {
      const plan = normalizeAntigravityPlanUpdate(rawUpdate)
      if (!plan || plan.signature === lastPlanSignature) {
        return []
      }
      lastPlanSignature = plan.signature
    }

    if (su === "config_option_update" && Array.isArray(rawUpdate["configOptions"])) {
      const cfg = parseAntigravityConfigOptions(rawUpdate["configOptions"])
      currentConfig = cfg
      if (cfg.currentModel) configCache.set(cfg.currentModel, cfg)
    }

    const out: Array<CanonicalCloudEventInput> = []
    for (const ev of events) {
      if (ev.kind === "text_delta" && ev.text) {
        turnReplyText += ev.text
      }
      if (ev.kind === "tool_call") {
        const rawIn = rawUpdate["rawInput"] ?? rawUpdate["input"]
        const norm = normalizeAntigravityToolInvocation({
          rawName: ev.toolName,
          rawTitle: typeof rawUpdate["title"] === "string" ? rawUpdate["title"] : ev.toolName,
          rawInput: rawIn
        })
        const inObj = norm.input
        const targetPath =
          typeof inObj["Path"] === "string"
            ? inObj["Path"]
            : typeof inObj["path"] === "string"
              ? inObj["path"]
              : ""
        if (ev.toolId && targetPath) {
          knownToolPaths.set(ev.toolId, targetPath)
        }
        out.push({
          ...ev,
          toolName: norm.toolName,
          toolArgs: norm.isSubagentTask
            ? `${String(inObj["subagent_type"] ?? "self")}: ${String(inObj["description"] ?? "")}`
            : ev.toolArgs
        })
        continue
      }
      if (ev.kind === "tool_result" || ev.kind === "tool_progress") {
        const cleanedText = ev.text ? stripAntigravityToolOutputNoise(ev.text) : ev.text
        let diff = ev.diff
        if (!diff && ev.toolId) {
          const p = knownToolPaths.get(ev.toolId)
          if (p) {
            const canon = canonicalizeCwd(path.isAbsolute(p) ? p : path.join(cwd, p))
            const synth = synthesizedDiffByPath.get(canon)
            if (synth) {
              diff = synth
              if (ev.kind === "tool_result") {
                synthesizedDiffByPath.delete(canon)
                knownToolPaths.delete(ev.toolId)
              }
            }
          }
        }
        out.push({
          ...ev,
          ...(cleanedText !== undefined ? { text: cleanedText } : {}),
          ...(diff ? { diff } : {})
        })
        continue
      }
      out.push(ev)
    }
    return out
  }

  const ensureInitializedProcessEffect = Effect.fn("AcpSandboxDriver.ensureInitializedProcess")(
    function*(input: SandboxDriverStartTurnInput) {
    const resolved = resolveLaunchConfig(input)
    const cwd = canonicalizeCwd(resolved.cwdOverride ?? input.cwd)
    const additionalDirs = [...(input.additionalDirectories ?? [])].map((d) => d.trim()).filter(Boolean)
    const nextLaunchKey = computeAcpLaunchFingerprint({
      command: resolved.binary,
      args: resolved.args,
      cwd,
      additionalDirectories: additionalDirs,
      env: {
        ...(resolved.extraEnv ?? {}),
        LOCAL_CONFIG_DIR: input.localConfigDir ?? "",
        GATEWAY_URL: input.mcpGatewayUrl
      },
      mcpServers: [{ name: "openagents-gateway", url: input.mcpGatewayUrl }]
    })

    if (
      initialized &&
      activeClient !== null &&
      activeTransport !== null &&
      activeLaunchKey === nextLaunchKey
    ) {
      return
    }

    // Preserve `acpSessionId` when reopening an idle `antigravity-acp` session after fingerprint change
    const shouldPreserveForResume =
      harness === "antigravity-acp" && promptsInFlight === 0 && Boolean(acpSessionId)
    yield* teardownActiveRuntimeEffect(shouldPreserveForResume)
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
    const allowedFsRoots = [cwd, ...additionalDirs]

    let exitNotified = false
    const notifyExit = (code: number | null, signal: NodeJS.Signals | null, errText: string) => {
      if (exitNotified) return
      exitNotified = true
      opts.onExit?.(code, signal, errText)
    }

    const scope = yield* Scope.make()
    yield* Effect.gen(function*() {
      const { transport, client, attachedCaps } = yield* Effect.gen(function* () {
        const stdioTransport = yield* makeAcpStdioTransport({
            command: binary,
            args: [...args],
            cwd,
            env: childEnv,
            exactEnv: true,
            ...(harness === "antigravity-acp" ? { ignoreNonJsonLines: true } : {}),
            ...(input.uid !== undefined ? { uid: input.uid } : {}),
            ...(input.gid !== undefined ? { gid: input.gid } : {}),
            gracefulShutdownMs: 250
          })

          const antigravityFsHandlers =
            harness === "antigravity-acp" && !opts.acpCapabilities?.workspaceFs
              ? {
                  fsReadTextFile: (rawParams: unknown) =>
                    Effect.tryPromise({
                      try: async () => {
                        const rec = asPlainRecord(rawParams) ?? {}
                        const reqPath = typeof rec["path"] === "string" ? rec["path"].trim() : ""
                        if (!reqPath) throw new Error("fs/read_text_file requires path")
                        const target = path.isAbsolute(reqPath) ? reqPath : path.join(cwd, reqPath)
                        if (!isWithinRoots(target, allowedFsRoots)) {
                          throw new Error(`Path outside allowed workspace roots: ${reqPath}`)
                        }
                        const canon = canonicalizeCwd(target)
                        const st = await fsp.stat(canon)
                        if (st.size > MAX_AGY_SANDBOX_FS_READ_BYTES) {
                          throw new Error(`File exceeds 256 KiB ACP read ceiling: ${reqPath}`)
                        }
                        const content = await fsp.readFile(canon, "utf8")
                        readSnapshots.set(canon, content)
                        return { content }
                      },
                      catch: (e) =>
                        new AcpProtocolError({
                          code: -32603,
                          errorMessage: e instanceof Error ? e.message : String(e)
                        })
                    }),
                  fsWriteTextFile: (rawParams: unknown) =>
                    Effect.tryPromise({
                      try: async () => {
                        const rec = asPlainRecord(rawParams) ?? {}
                        const reqPath = typeof rec["path"] === "string" ? rec["path"].trim() : ""
                        const content = typeof rec["content"] === "string" ? rec["content"] : ""
                        if (!reqPath) throw new Error("fs/write_text_file requires path")
                        const target = path.isAbsolute(reqPath) ? reqPath : path.join(cwd, reqPath)
                        if (!isWithinRoots(target, allowedFsRoots)) {
                          throw new Error(`Path outside allowed workspace roots: ${reqPath}`)
                        }
                        const canon = canonicalizeCwd(target)
                        let oldText = readSnapshots.get(canon)
                        if (oldText === undefined) {
                          try {
                            const st = await fsp.stat(canon)
                            oldText = st.size <= MAX_AGY_SANDBOX_FS_READ_BYTES ? await fsp.readFile(canon, "utf8") : null
                          } catch {
                            oldText = null
                          }
                        }
                        await fsp.mkdir(path.dirname(canon), { recursive: true })
                        await fsp.writeFile(canon, content, "utf8")
                        readSnapshots.set(canon, content)
                        const rel = path.relative(cwd, canon) || path.basename(canon)
                        const synth = synthesizeUnifiedDiffFromSnapshots(rel, oldText ?? null, content)
                        if (synth) synthesizedDiffByPath.set(canon, synth)
                        return {}
                      },
                      catch: (e) =>
                        new AcpProtocolError({
                          code: -32603,
                          errorMessage: e instanceof Error ? e.message : String(e)
                        })
                    }),
                  ...(opts.acpCapabilities?.elicitation
                    ? {}
                    : {
                        elicitationCreate: (rawParams: unknown) =>
                          Effect.gen(function* () {
                            const rec = asPlainRecord(rawParams) ?? {}
                            const parsed = parseElicitationCreateQuestion(rec)
                            const ticket = nextPermissionTicket++
                            const deferred = yield* Deferred.make<Readonly<Record<string, unknown>>>()
                            pendingPermissions.set(ticket, {
                              kind: "elicitation",
                              parsed,
                              deferred
                            })
                            emitThroughSettler(
                              settler,
                              [
                                {
                                  kind: CC_EV_APPROVAL,
                                  approvalStatus: "requested",
                                  ticket,
                                  question: true,
                                  text: parsed.message,
                                  options: parsed.flatOptions,
                                  createdAtMs: opts.now?.() ?? Date.now()
                                }
                              ],
                              opts.onEvent
                            )
                            return yield* Deferred.await(deferred).pipe(
                              Effect.ensuring(Effect.sync(() => pendingPermissions.delete(ticket)))
                            )
                          })
                      })
                }
              : {}

          const acpClient = yield* makeAcpClient(stdioTransport, {
            defaultTimeoutMs: rpcTimeoutMs,
            ...(Object.keys(antigravityFsHandlers).length > 0
              ? { clientHandlers: antigravityFsHandlers }
              : {}),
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
              pendingPermissions.set(ticket, {
                kind: "permission",
                options: parsedOptions,
                deferred
              })
              const baseApproval = normalizer.normalizePermissionRequest(rec, ticket)
              const toolCall = asPlainRecord(rec["toolCall"]) ?? {}
              const toolCallId = typeof toolCall["toolCallId"] === "string" ? toolCall["toolCallId"] : ""
              const multiAllowQuestion =
                harness === "antigravity-acp" &&
                isAntigravityPermissionQuestion(toolCallId, parsedOptions)
              const secWarn =
                harness === "antigravity-acp" ? extractAntigravitySecurityWarning(rec) : null
              const approvalEv: CanonicalCloudEventInput = {
                ...baseApproval,
                ...(multiAllowQuestion ? { question: true } : {}),
                ...(secWarn ? { text: `${baseApproval.text ?? "Permission requested"}\nWarning: ${secWarn}` } : {})
              }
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
            bumpActivity()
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
            const processed = postProcessAntigravityEvents(update, canonical, cwd)
            if (promptsInFlight === 0 && settler.isSettled() && harness === "antigravity-acp") {
              // Post-turn background continuation chunks emitted by `agy`
              for (const ev of processed) {
                opts.onEvent(ev)
              }
            } else {
              emitThroughSettler(settler, processed, opts.onEvent)
            }
          })

          return { transport: stdioTransport, client: acpClient, attachedCaps: caps }
        }).pipe(Scope.provide(scope))

      activeScope = scope
      activeTransport = transport
      activeClient = client
      activeAttachedCaps = attachedCaps

      const mergedClientCaps =
        harness === "antigravity-acp" && !opts.acpCapabilities?.workspaceFs
          ? {
              ...attachedCaps.clientCapabilities,
              fs: { readTextFile: true, writeTextFile: true },
              elicitation: attachedCaps.clientCapabilities.elicitation ?? { form: {}, url: {} }
            }
          : attachedCaps.clientCapabilities

      const initRes = yield* client.initialize(
        {
          clientInfo: { name: "openagents", version: "1.0.0" },
          clientCapabilities: mergedClientCaps
        },
        { mode: "negotiate", timeoutMs: rpcTimeoutMs }
      )

      if (harness === "antigravity-acp") {
        const caps = asPlainRecord(initRes.raw["agentCapabilities"]) ?? initRes.agentCapabilities.raw
        const meta = asPlainRecord(caps["_meta"])
        const ag = asPlainRecord(meta?.["antigravity"])
        const sp = asPlainRecord(ag?.["systemPrompt"])
        supportsAntigravitySystemAppend = sp?.["append"] === true
        httpMcpSupported =
          initRes.agentCapabilities.mcp.http || args.includes("--process-per-session")
      } else {
        supportsAntigravitySystemAppend = false
        httpMcpSupported = initRes.agentCapabilities.mcp.http
      }

      if (activeInstanceId === instanceId) {
        activeInitResult = initRes
        initialized = true
      }
    }).pipe(
      Effect.onError(() =>
        activeInstanceId === instanceId
          ? teardownActiveRuntimeEffect()
          : Scope.close(scope, Exit.void).pipe(Effect.ignore)
      )
    )
  })

class AcpSandboxDriverError extends Data.TaggedError("AcpSandboxDriverError")<{
  readonly message: string
}> {}

  const runEffectWithIdleWatchdog = <T, E>(
    work: Effect.Effect<T, E>,
    onIdleTimeout: Effect.Effect<void>
  ): Effect.Effect<T, E | AcpSandboxDriverError> =>
    Effect.gen(function*() {
      const idleTimeoutMs =
        opts.rpcTimeoutMs !== undefined ? opts.rpcTimeoutMs : DEFAULT_PROMPT_IDLE_TIMEOUT_MS
      let lastBump = Date.now()
      const onBump = () => {
        lastBump = Date.now()
      }
      activityBumpListeners.add(onBump)
      const interval = Math.min(1_000, Math.max(50, Math.floor(idleTimeoutMs / 4)))
      const watchdog = Effect.gen(function*() {
        while (true) {
          yield* Effect.sleep(interval)
          if (pendingPermissions.size > 0) {
            lastBump = Date.now()
            continue
          }
          if (Date.now() - lastBump >= idleTimeoutMs) {
            yield* onIdleTimeout.pipe(Effect.ignore)
            return yield* Effect.fail(
              new AcpSandboxDriverError({
                message: `ACP prompt timed out after ${idleTimeoutMs}ms of inactivity`
              })
            )
          }
        }
      })
      return yield* Effect.raceFirst(work, watchdog).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            activityBumpListeners.delete(onBump)
          })
        )
      )
    })

  const sendTurnEffect = Effect.fn("AcpSandboxDriver.sendTurn")(function*(
    input: SandboxDriverStartTurnInput
  ) {
    userStopped = false
    turnReplyText = ""
    const turnSettler = createTurnLifecycleSettler()
    settler = turnSettler
    normalizer = createAcpEventNormalizer({
      provider: harness === "acp" ? "unknown" : input.provider === "openagents" ? "google" : input.provider,
      providerAccountId: input.providerAccountId,
      now: opts.now
    })

    yield* Effect.gen(function*() {
      yield* ensureInitializedProcessEffect(input)
      if (userStopped) return
      const client = activeClient
      if (!client) {
        return yield* Effect.fail(new AcpSandboxDriverError({ message: "ACP client unavailable" }))
      }

      const cwd = canonicalizeCwd(input.runtimeLaunch?.cwd ?? opts.runtimeLaunch?.cwd ?? input.cwd)
      const additionalDirs = [...(input.additionalDirectories ?? [])].map((d) => d.trim()).filter(Boolean)
      const instructions = buildProjectInstructionsBlock(input)
      const mcpCfg = buildHarnessMcpGatewayConfig({
        gatewayUrl: input.mcpGatewayUrl,
        sessionSecret: input.mcpGatewaySecret
      })

      const targetResumeId = input.resumeSessionId?.trim() || acpSessionId || ""

      if (!acpSessionId || (input.resumeSessionId && input.resumeSessionId.trim() !== acpSessionId)) {
        const mcpServers: Array<AcpMcpServer> = []
        if (
          activeAttachedCaps?.mcpOverAcp &&
          activeInitResult &&
          agentSupportsMcpOverAcp(activeInitResult)
        ) {
          mcpServers.push(...activeAttachedCaps.mcpOverAcp.getServerDeclarations())
        }
        if (harness !== "antigravity-acp" || httpMcpSupported) {
          for (const s of mcpCfg.acpMcpServers) {
            mcpServers.push({
              type: "http",
              name: s.name,
              url: s.url,
              headers: s.headers
            })
          }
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

        const extraDirProp =
          additionalDirs.length > 0 && activeInitResult?.agentCapabilities.session.additionalDirectories
            ? { additionalDirectories: additionalDirs }
            : {}

        const openSessionWaterfall = Effect.gen(function*() {
          if (targetResumeId && harness === "antigravity-acp") {
            if (activeInitResult?.agentCapabilities.session.resume) {
              const resumed = yield* client.session
                .resume(
                  {
                    sessionId: targetResumeId,
                    cwd,
                    mcpServers,
                    ...extraDirProp,
                    ...(antigravityMeta !== undefined ? { _meta: antigravityMeta } : {})
                  },
                  { timeoutMs: rpcTimeoutMs }
                )
                .pipe(
                  Effect.map((r) => ({
                    sessionId: targetResumeId,
                    configOptions: r.configOptions,
                    modes: r.modes
                  })),
                  Effect.orElseSucceed(() => null)
                )
              if (resumed) return resumed
            }
            if (activeInitResult?.agentCapabilities.loadSession) {
              const loaded = yield* client.session
                .load(
                  {
                    sessionId: targetResumeId,
                    cwd,
                    mcpServers,
                    ...extraDirProp,
                    ...(antigravityMeta !== undefined ? { _meta: antigravityMeta } : {})
                  },
                  { timeoutMs: rpcTimeoutMs }
                )
                .pipe(
                  Effect.map((l) => ({
                    sessionId: targetResumeId,
                    configOptions: l.configOptions,
                    modes: l.modes
                  })),
                  Effect.orElseSucceed(() => null)
                )
              if (loaded) return loaded
            }
          }

          const created = yield* client.session.new(
            {
              cwd,
              mcpServers,
              ...extraDirProp,
              ...(antigravityMeta !== undefined ? { _meta: antigravityMeta } : {})
            },
            { timeoutMs: rpcTimeoutMs }
          )
          return {
            sessionId: created.sessionId || input.sessionId,
            configOptions: created.configOptions,
            modes: created.modes
          }
        })

        const opened = yield* openSessionWaterfall.pipe(
          Effect.catch((openErr) => {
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
              return client
                .authenticate({ methodId: "gemini-api-key" }, { timeoutMs: rpcTimeoutMs })
                .pipe(Effect.flatMap(() => openSessionWaterfall))
            }
            return Effect.fail(openErr)
          })
        )

        acpSessionId = opened.sessionId
        if (harness === "antigravity-acp") {
          currentConfig = parseAntigravityConfigOptions(opened.configOptions, opened.modes)
          if (currentConfig.currentModel) {
            configCache.set(currentConfig.currentModel, currentConfig)
          }
        }
        if (userStopped) return
      }

      if (userStopped) return

      // Sync model, clamped thought_level, and mode for `antigravity-acp`
      if (harness === "antigravity-acp" && currentConfig) {
        const cleanModel = input.model.replace(/^google\//i, "").trim()
        if (
          cleanModel &&
          currentConfig.models.some((m) => m.id === cleanModel) &&
          cleanModel !== currentConfig.currentModel
        ) {
          const cached = configCache.get(cleanModel)
          const setRes = yield* client.session.setConfigOption(
            { sessionId: acpSessionId, configId: "model", value: cleanModel },
            { timeoutMs: rpcTimeoutMs }
          )
          currentConfig =
            setRes.configOptions.length > 0
              ? parseAntigravityConfigOptions(setRes.configOptions)
              : cached ?? currentConfig
          configCache.set(cleanModel, currentConfig)
        }
        if (input.effort) {
          const activeModelMeta = currentConfig.models.find(
            (m) => m.id === (cleanModel || currentConfig?.currentModel)
          )
          const allowed = activeModelMeta
            ? activeModelMeta.supportedEfforts
            : currentConfig.supportedEfforts
          const clamped = clampAntigravityThoughtLevel(input.effort, allowed)
          if (clamped && clamped !== currentConfig.currentEffort) {
            yield* client.session
              .setConfigOption(
                { sessionId: acpSessionId, configId: "thought_level", value: clamped },
                { timeoutMs: rpcTimeoutMs }
              )
              .pipe(Effect.ignore)
          }
        }
        if (input.permissionMode && currentConfig.modes.length > 0) {
          const targetMode = mapPermissionModeToAntigravityMode(input.permissionMode)
          if (currentConfig.modes.includes(targetMode) && targetMode !== currentConfig.currentMode) {
            yield* client.session
              .setMode({ sessionId: acpSessionId, modeId: targetMode }, { timeoutMs: rpcTimeoutMs })
              .pipe(Effect.ignore)
          }
        }
      }

      const promptText =
        !sentInitialContext && instructions.length > 0
          ? `${instructions}\n\n---\n\n${input.task}`
          : input.task
      sentInitialContext = true

      const promptBlocks: Array<Readonly<Record<string, unknown>>> = []
      if (input.attachments && input.attachments.length > 0) {
        for (const att of input.attachments) {
          if (att.mimeType?.startsWith("image/") && att.base64Data) {
            promptBlocks.push({
              type: "image",
              mimeType: att.mimeType,
              data: att.base64Data
            })
          } else if (att.textContent !== undefined) {
            promptBlocks.push({
              type: "resource",
              resource: {
                uri: att.path ? `file://${att.path}` : `file:///${att.name ?? "context"}`,
                mimeType: att.mimeType ?? "text/plain",
                text: att.textContent
              }
            })
          }
        }
      }
      promptBlocks.push({ type: "text", text: promptText })

      promptsInFlight += 1
      const promptRes: AcpPromptResult = yield* runEffectWithIdleWatchdog(
        client.session.promptUntilIdle(
          {
            sessionId: acpSessionId,
            prompt: promptBlocks
          },
          { timeoutMs: Math.max(rpcTimeoutMs, DEFAULT_PROMPT_IDLE_TIMEOUT_MS) }
        ),
        client.session.cancel({ sessionId: acpSessionId }).pipe(Effect.ignore)
      ).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            promptsInFlight = Math.max(0, promptsInFlight - 1)
          })
        )
      )

      // Check Antigravity single-line soft quota exhaustion on `end_turn`
      if (harness === "antigravity-acp") {
        const softLimit = classifyProviderUsageLimit({
          provider: "google",
          providerAccountId: input.providerAccountId,
          ending: promptRes.stopReason ?? "end_turn",
          body: promptRes.raw,
          text: turnReplyText.trim(),
          nowMs: opts.now?.()
        })
        if (softLimit) {
          emitThroughSettler(
            turnSettler,
            [encodeUsageLimitCloudEvent(softLimit, { createdAtMs: opts.now?.() })],
            opts.onEvent
          )
          return
        }
      }

      const canonical = normalizer.normalizePromptResult(promptRes.raw)
      emitThroughSettler(turnSettler, canonical, opts.onEvent)
    }).pipe(
      Effect.catch((err) =>
        Effect.sync(() => {
          const msg = redactProviderSecrets(err instanceof Error ? err.message : String(err))
          if (!turnSettler.isSettled()) {
            const settled = turnSettler.settleOnAbort({
              reason: userStopped ? "stopped" : "failed",
              message: userStopped ? "" : msg,
              nowMs: opts.now?.()
            })
            for (const ev of settled) opts.onEvent(ev)
          }
        })
      )
    )
  })

  const sendTurn: SandboxDriverHandle["sendTurn"] = (input) =>
    driverRuntime.runPromise(sendTurnEffect(input))

  const approve: SandboxDriverHandle["approve"] = async (req) => {
    const pending = pendingPermissions.get(req.ticket)
    pendingPermissions.delete(req.ticket)
    bumpActivity()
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

    if (pending.kind === "elicitation") {
      const payload = buildElicitationResponseFromAnswer(pending.parsed, {
        approved: req.answer,
        selectedOption: req.option,
        freeText: req.why
      })
      resolveDeferredSync(pending.deferred, payload)
      return
    }

    if (!req.answer) {
      const rejectOpt = pending.options.find(
        (o) =>
          (req.option && o.optionId === req.option) ||
          o.kind === "reject_once" ||
          o.kind === "reject_always"
      )
      resolveDeferredSync(
        pending.deferred,
        rejectOpt
          ? { outcome: { outcome: "selected", optionId: rejectOpt.optionId } }
          : { outcome: { outcome: "cancelled" } }
      )
      return
    }

    const chosen =
      (req.option && pending.options.find((o) => o.optionId === req.option)) ||
      pending.options.find((o) => o.kind === "allow_once" || o.kind === "allow_always") ||
      pending.options[0]

    resolveDeferredSync(
      pending.deferred,
      chosen
        ? { outcome: { outcome: "selected", optionId: chosen.optionId } }
        : { outcome: { outcome: "cancelled" } }
    )
  }

  const steer: SandboxDriverHandle["steer"] = async (req) => {
    if (!capabilities.midTurnSteer || !activeClient || !acpSessionId) return
    const client = activeClient
    const sid = acpSessionId
    promptsInFlight += 1
    try {
      await driverRuntime.runPromise(
        client.session.prompt(
          {
            sessionId: sid,
            prompt: [{ type: "text", text: req.steer }]
          },
          { timeoutMs: Math.max(rpcTimeoutMs, DEFAULT_PROMPT_IDLE_TIMEOUT_MS) }
        )
      )
    } finally {
      promptsInFlight = Math.max(0, promptsInFlight - 1)
    }
  }

  const stop: SandboxDriverHandle["stop"] = async () => {
    userStopped = true
    if (activeClient && acpSessionId) {
      await driverRuntime.runPromise(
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
      if (driverDisposed) return
      driverDisposed = true
      await driverRuntime.runPromise(
        Effect.gen(function*() {
          userStopped = true
          activeLaunchKey = ""
          yield* teardownActiveRuntimeEffect()
        })
      )
      runtimeDisposed = true
      await driverRuntime.dispose()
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
