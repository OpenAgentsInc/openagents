/**
 * `makeChatSessionDriver` — Pure Effect v4 `PsionicSessionDriver` binding for `psionic-code`,
 * wiring `/background` (`Ctrl+B` promotion), `/tasks` list/stop, `/command`, `/snapshot`,
 * `hasForegroundTask`, and `runningBackgroundBashCount` with zero `Effect.runPromise` escapes.
 */
import fs from "node:fs"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import {
  InvalidRequestError,
  type SessionSummaryInfo,
  type SessionTaskOutputDeltaInfo,
  type SessionTaskSummary
} from "@openagentsinc/agent/protocol/index.ts"
import {
  DEFAULT_SESSION_TITLE,
  MOBILE_OPT_IN_LLM_TOOL_SPECS,
  deriveFallbackSessionTitle,
  isLocalRuntimeStoppedByUserFence,
  isPlaceholderSessionTitle,
  persistedDiffToEngineFileDiff,
  type CreateSessionDriverContext,
  type MobileClientMcpBroker,
  type MobileClientMcpLlmToolName,
  type MobileClientMcpToolName,
  type PsionicSessionDriver,
  type PsionicSessionInstance,
  type SessionDriverTurnContext,
  type UpstreamMcpProxyRegistry
} from "@openagentsinc/agent/server/index.ts"
import type { DragoonEvalWorkerOptions } from "@openagentsinc/agent/psionic-engine/zeratul/index.ts"
import { cloudCapabilities } from "#capabilities/cloud"
import type { TBenchControllerLike } from "../capabilities/tbench.types.ts"
import {
  createSessionDragoonEvalTracker,
  generateSessionTitleWithPq4a,
  suggestNextPromptWithPq4a,
  type NextPromptSuggestionResult,
  type SessionTitleGenerationResult
} from "./sessionPostTurnSidecars.ts"
import type { TBenchWorkbenchService } from "./tbenchWorkbenchRoutes.ts"
import { createAnalysisTurnCollector, type DaemonAnalysisService } from "./analysisMode.ts"
import {
  beginDaemonTBenchTurnState,
  createDaemonSessionTBenchBinding,
  finalizeDaemonTBenchTurnEffect,
  handleDaemonTBenchPreTurnEffect
} from "./tbenchWorkbenchTurn.ts"
import { resolveModelContextWindowTokens } from "../contracts/sessionView.ts"
import type { DecisionGateSettings } from "../chat/decisionGate.ts"
import {
  parseAgentPermissionMode,
  type AgentPermissionMode,
  type ToolApprovalRequest,
  type ToolApprovalResult
} from "../chat/permissions.ts"
import {
  DEFAULT_REASONING_EFFORT,
  readStoredPreferences,
  type ReasoningEffortProfile
} from "../chat/preferences.ts"
import {
  discoverInstalledLocalPsionicModels,
  ensureLocalPsionicServer,
  ensureZeratulStackReady,
  isLocalPsionicHealthBodyContested,
  probeLocalPsionicPq4aContention
} from "../chat/localPsionic.ts"
import {
  buildOpenAgentsCloudEndpoint,
  ChatTurnEvent,
  isCloudPq4aModelId,
  isSupportedLocalPq4aModel,
  isSupportedLocalZeratulModel,
  matchCatalogModel,
  OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID,
  OPENAGENTS_PQ4A_MODEL_ID,
  optionToEndpoint,
  resolveCanonicalLocalPsionicEndpoint,
  resolveChatSelection,
  type ChatEndpoint,
  type ChatImageAttachment,
  type ChatWireProtocol,
  type ExecutionMode
} from "../chat/provider.ts"
import { isStrictLoopbackUrl } from "../runtime/loopback.ts"
import {
  ChatSession,
  extractRichToolCallResultMetadata,
  type ChatSessionOptions
} from "../chat/session.ts"
import { parseRewindArgs } from "../chat/turnSnapshots.ts"
import {
  createSessionTranscript,
  listSavedSessions,
  loadSavedSession,
  openExistingSessionTranscript,
  parseSessionFile,
  resolveSessionsDir,
  type LoadedSession,
  type SessionTranscriptWriter
} from "../chat/transcript.ts"
import { McpManager } from "../mcp/client.ts"
import type { TaskState } from "../runtime/taskRuntime.ts"
import { resolveWorkspaceTrustGate } from "../runtime/trust.ts"
import {
  ASK_USER_QUESTION_TOOL_NAME,
  createAskUserQuestionTool,
  type AskUserQuestionAnswer,
  type AskUserQuestionRequest,
  type AskUserQuestionResponse
} from "../tools/askUserQuestionTool.ts"
import { createDefaultWorkspaceTools, type WorkspaceTool } from "../tools/workspaceTools.ts"
import type { CreateManagedSessionInput } from "./types.ts"

export interface DaemonSessionFactoryContext {
  readonly sessionId: string
  readonly cwd: string
  readonly input: CreateManagedSessionInput
  readonly respawnCount: number
}

export type DaemonSessionFactory = (
  ctx: DaemonSessionFactoryContext
) => Promise<ChatSession> | ChatSession

export interface ChatSessionDriverOptions {
  readonly homeDir?: string | undefined
  readonly sessionsDir?: string | undefined
  readonly persistSession?: boolean | undefined
  readonly noSessionPersistence?: boolean | undefined
  readonly mode?: ExecutionMode | undefined
  readonly baseUrl?: string | undefined
  readonly model?: string | undefined
  readonly executionStrategy?: "kv-append" | "zeratul-crafted" | undefined
  readonly apiKey?: string | undefined
  readonly systemPrompt?: string | undefined
  readonly refreshSystemPrompt?: boolean | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly permissionMode?: AgentPermissionMode | undefined
  readonly trustWorkspace?: boolean | undefined
  readonly enforceWorkspaceTrust?: boolean | undefined
  readonly decisionSettings?: Partial<DecisionGateSettings> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly defaultEndpoint?: ChatEndpoint | undefined
  readonly defaultSessionOptions?: ChatSessionOptions | undefined
  readonly defaultTools?: ReadonlyArray<WorkspaceTool> | undefined
  readonly sessionFactory?: DaemonSessionFactory | undefined
  readonly mcpUpstreamProxy?: UpstreamMcpProxyRegistry | undefined
  readonly getDaemonBaseUrl?: (() => string | undefined) | undefined
  readonly clientMcp?:
    | MobileClientMcpBroker
    | (() => MobileClientMcpBroker | undefined)
    | undefined
  readonly hasPairedMobileDevices?: (() => boolean) | undefined
  readonly tbenchWorkbench?: TBenchWorkbenchService | undefined
  readonly createTBenchController?:
    | ((session: ChatSession) => TBenchControllerLike)
    | undefined
  readonly dragoonEval?:
    | (DragoonEvalWorkerOptions & { readonly enabled?: boolean | undefined })
    | undefined
  readonly analysisService?: DaemonAnalysisService | undefined
}

function toTaskSummary(task: TaskState): SessionTaskSummary {
  return {
    id: String(task.id),
    kind: task.kind,
    label: task.label,
    status: task.status,
    outputFile: task.outputFile,
    startedAt: task.startedAt,
    ...(task.finishedAt !== undefined ? { finishedAt: task.finishedAt } : {}),
    ...(task.exitCode !== undefined ? { exitCode: task.exitCode } : {}),
    ...(task.error !== undefined ? { error: task.error } : {}),
    ...(task.pid !== undefined ? { pid: task.pid } : {})
  }
}

function isOpenAgentsCloudUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false
  try {
    const host = new URL(rawUrl).hostname.toLowerCase()
    return host === "openagents.com" || host.endsWith(".openagents.com")
  } catch {
    return false
  }
}

function normalizeWireProtocol(raw: string | undefined, fallback: ChatWireProtocol): ChatWireProtocol {
  if (raw === "openai" || raw === "openai-responses" || raw === "anthropic") return raw
  return fallback
}

function normalizeTurnImagesToChatAttachments(
  rawImages?: ReadonlyArray<unknown> | undefined
): ReadonlyArray<ChatImageAttachment> | undefined {
  if (!rawImages || rawImages.length === 0) return undefined
  const out: Array<ChatImageAttachment> = []
  for (const raw of rawImages) {
    if (typeof raw !== "object" || raw === null) continue
    const rec = raw as Record<string, unknown>
    const mediaType =
      typeof rec["mediaType"] === "string" && rec["mediaType"].trim().length > 0
        ? rec["mediaType"].trim()
        : typeof rec["mimeType"] === "string" && rec["mimeType"].trim().length > 0
          ? rec["mimeType"].trim()
          : undefined
    const rawB64 =
      typeof rec["dataBase64"] === "string" && rec["dataBase64"].trim().length > 0
        ? rec["dataBase64"]
        : typeof rec["base64Data"] === "string" && rec["base64Data"].trim().length > 0
          ? rec["base64Data"]
          : typeof rec["data"] === "string" && rec["data"].trim().length > 0
            ? rec["data"]
            : undefined
    if (!mediaType || !rawB64) continue
    const trimmed = rawB64.trim()
    const commaIdx = trimmed.indexOf(",")
    const dataBase64 =
      trimmed.startsWith("data:") && commaIdx >= 0 && trimmed.slice(0, commaIdx).includes(";base64")
        ? trimmed.slice(commaIdx + 1).replace(/\s+/g, "")
        : trimmed.replace(/\s+/g, "")
    if (!dataBase64) continue
    const label =
      typeof rec["label"] === "string" && rec["label"].trim().length > 0
        ? rec["label"].trim()
        : typeof rec["name"] === "string" && rec["name"].trim().length > 0
          ? rec["name"].trim()
          : undefined
    const sourcePath =
      typeof rec["sourcePath"] === "string" && rec["sourcePath"].trim().length > 0
        ? rec["sourcePath"].trim()
        : undefined
    const width =
      typeof rec["width"] === "number" && Number.isFinite(rec["width"]) && rec["width"] > 0
        ? rec["width"]
        : undefined
    const height =
      typeof rec["height"] === "number" && Number.isFinite(rec["height"]) && rec["height"] > 0
        ? rec["height"]
        : undefined
    out.push({
      mediaType,
      dataBase64,
      ...(label !== undefined ? { label } : {}),
      ...(sourcePath !== undefined ? { sourcePath } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {})
    })
  }
  return out.length > 0 ? out : undefined
}

function isLocalPsionicProvider(raw: string | undefined): boolean {
  if (!raw) return false
  const lower = raw.trim().toLowerCase()
  return (
    lower === "psionic-local" ||
    lower === "psionic-pq4a" ||
    lower === "psionic-nemochonk" ||
    lower === "psionic-glimmer" ||
    lower === "psionic-pylon"
  )
}

function isTranscriptPersistenceEnabled(options: ChatSessionDriverOptions): boolean {
  return (
    options.persistSession !== false &&
    options.noSessionPersistence !== true &&
    process.env["PSIONIC_NO_SESSION_PERSISTENCE"] !== "1"
  )
}

function sanitizeTranscriptSessionId(raw: string): string {
  return raw
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^\.+/, "")
}

export async function probeReusableLocalQwen4UrlFromLockError(
  errorMessage: string,
  fetchImpl: typeof fetch | undefined,
  requestedModel: string | undefined
): Promise<ChatEndpoint | undefined> {
  const lower = (requestedModel ?? "psionic/zeratul").trim().toLowerCase()
  const isZeratul =
    lower === "psionic/zeratul" || lower === "zeratul" || lower === "agent/zeratul"
  const isPq4a = lower === "local/pq4a" || lower === "pq4a"
  if (!isZeratul && !isPq4a) return undefined
  if (!/\bLocal Metal GPU busy:\s*psionic-qwen4-serve\b/i.test(errorMessage)) {
    return undefined
  }
  const portMatch = /\bon\s+:(\d{2,5})\b/.exec(errorMessage)
  if (!portMatch) return undefined
  const port = Number(portMatch[1])
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return undefined
  const doFetch = fetchImpl ?? fetch
  try {
    const res = await doFetch(`http://127.0.0.1:${port}/health`, {
      signal: AbortSignal.timeout(1_500)
    })
    if (!res.ok) return undefined
    const body = (await res.json()) as Record<string, unknown>
    if (body["status"] !== "ok" || body["draining"] === true) return undefined
    if (body["model_family"] !== "qwen4") return undefined
    // If the lock-holding Qwen4 server is actively busy (e.g. benchmark/eval saturating slots),
    // do NOT reuse it — return undefined so session creation falls back cleanly to Cloud PQ4A!
    if (isLocalPsionicHealthBodyContested(body).contested) return undefined
    const ctxLimit =
      typeof body["max_ctx"] === "number" && body["max_ctx"] > 0
        ? body["max_ctx"]
        : undefined
    const visionReady = body["vision_ready"] === true
    return {
      provider: isZeratul ? "psionic-local" : "psionic-pq4a",
      protocol: "openai",
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: isZeratul ? "psionic/zeratul" : "local/pq4a",
      executionStrategy: isZeratul ? ("zeratul-crafted" as const) : ("kv-append" as const),
      ...(ctxLimit !== undefined ? { contextLimit: ctxLimit } : {}),
      ...(visionReady ? { supportsVision: true } : {})
    }
  } catch {
    return undefined
  }
}

export interface DaemonStackEnsureResult {
  readonly ok: boolean
  readonly s1ZealotReady: boolean
  readonly s15DragoonReady: boolean
  readonly s2Mode: "local" | "cloud-fallback" | "offline"
  readonly s2Model: string
  readonly s2BaseUrl?: string | undefined
  readonly contested: boolean
  readonly holderPid?: number | undefined
  readonly holderCmd?: string | undefined
  readonly reason?: string | undefined
}

const HEAVY_METAL_LOCK_PATH = "/tmp/psionic-metal-heavy.lock"

function readHeavyMetalLockHolder(): { readonly pid: number; readonly cmd: string } | undefined {
  if (process.platform !== "darwin") return undefined
  try {
    if (!fs.existsSync(HEAVY_METAL_LOCK_PATH)) return undefined
    const raw = fs.readFileSync(HEAVY_METAL_LOCK_PATH, "utf8")
    const pidMatch = /\bpid=(\d+)\b/.exec(raw)
    if (!pidMatch) return undefined
    const pid = Number.parseInt(pidMatch[1]!, 10)
    if (!Number.isInteger(pid) || pid <= 1) return undefined
    // Check process liveness via signal 0
    try {
      process.kill(pid, 0)
    } catch {
      return undefined
    }
    const cmdMatch = /\bcmd=(.+)/.exec(raw)
    const rawCmd = cmdMatch?.[1]?.trim() ?? "metal-process"
    const cmdBase = path.basename(rawCmd.split(/\s+/)[0] || rawCmd)
    return { pid, cmd: cmdBase }
  } catch {
    return undefined
  }
}

async function releaseConflictingHeavyMetalHolder(): Promise<void> {
  if (process.platform !== "darwin") return
  const holder = readHeavyMetalLockHolder()
  if (!holder) {
    // Clear stale lock file if owner is dead
    try {
      if (fs.existsSync(HEAVY_METAL_LOCK_PATH)) fs.unlinkSync(HEAVY_METAL_LOCK_PATH)
    } catch {
      // ignore
    }
    return
  }
  const lowerCmd = holder.cmd.toLowerCase()
  if (
    holder.pid === process.pid ||
    lowerCmd.includes("zealot") ||
    lowerCmd.includes("dragoon")
  ) {
    return
  }
  try {
    process.kill(holder.pid, "SIGTERM")
  } catch {
    return
  }
  const isAlive = (pid: number): boolean => {
    try { process.kill(pid, 0); return true } catch { return false }
  }
  const waitExit = async (ms: number): Promise<boolean> => {
    const end = Date.now() + ms
    while (Date.now() < end) {
      if (!isAlive(holder.pid)) return true
      await new Promise((r) => setTimeout(r, 120))
    }
    return !isAlive(holder.pid)
  }
  let exited = await waitExit(4_000)
  if (!exited && (lowerCmd.includes("psionic-qwen4-serve") || lowerCmd.includes("psionic-inkling-serve"))) {
    try { process.kill(holder.pid, "SIGKILL") } catch {}
    exited = await waitExit(2_000)
  }
  if (exited) {
    try { if (fs.existsSync(HEAVY_METAL_LOCK_PATH)) fs.unlinkSync(HEAVY_METAL_LOCK_PATH) } catch {}
  }
}

/**
 * Self-bootstrap the full Zeratul stack owned by the app/daemon:
 * - Always starts S1 Zealot (`:8094`) + S1.5 Dragoon (`:8095`) (CPU/NEON, never touches heavy Metal lock)
 * - In default `action: "check"` mode: NEVER interferes with a running benchmark or external Metal lock holder;
 *   returns `contested: true` + `holderPid` + `holderCmd` so the UI can prompt the user (Use Cloud / Wait / Take Over).
 * - In explicit `action: "takeover"` mode (user-confirmed): gracefully stops the conflicting holder, secures
 *   a fresh Metal lock, and starts our own local `psionic-qwen4-serve` on `:8093`.
 */
export async function ensureDaemonZeratulStack(options: {
  readonly homeDir?: string | undefined
  readonly mode?: ExecutionMode | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly action?: "check" | "takeover" | undefined
}): Promise<DaemonStackEnsureResult> {
  const homeDir = options.homeDir
  const action = options.action ?? "check"
  const stoppedByFence = action !== "takeover" && isLocalRuntimeStoppedByUserFence(homeDir)
  const zealotPromise =
    options.fetchImpl === undefined && !stoppedByFence
      ? ensureZeratulStackReady({ homeDir, autoDownload: true }).catch(() => undefined)
      : Promise.resolve(undefined)

  const installed = discoverInstalledLocalPsionicModels(homeDir)
  const pq4aSpec = installed.find((spec) => spec.kind === "pq4a")
  const targetPort = pq4aSpec?.port ?? 8093

  if (action === "takeover" && options.fetchImpl === undefined) {
    await releaseConflictingHeavyMetalHolder()
  }

  const probe = await probeLocalPsionicPq4aContention(targetPort, {
    fetchImpl: options.fetchImpl,
    timeoutMs: 350,
    checkHeavyLock: options.fetchImpl === undefined
  })
  const lockHolder = options.fetchImpl === undefined ? readHeavyMetalLockHolder() : undefined

  const canCloudFallback =
    (typeof __PSIONIC_FEATURE_CLOUD__ === "undefined" || __PSIONIC_FEATURE_CLOUD__) &&
    cloudCapabilities.cloudEnabled &&
    options.mode !== "local" &&
    Boolean(cloudCapabilities.readStoredCloudAuth(homeDir))

  let s2Mode: "local" | "cloud-fallback" | "offline" = "offline"
  let s2Model = "psionic/zeratul"
  let s2BaseUrl: string | undefined
  let reason: string | undefined
  let contested = probe.contested

  if (probe.reachable && !probe.contested) {
    s2Mode = "local"
    s2BaseUrl = `http://127.0.0.1:${targetPort}/v1`
    contested = false
  } else if (probe.contested && action !== "takeover") {
    reason = probe.reason ?? "Local PQ4A is busy with another process"
    if (
      (typeof __PSIONIC_FEATURE_CLOUD__ === "undefined" || __PSIONIC_FEATURE_CLOUD__) &&
      canCloudFallback
    ) {
      s2Mode = "cloud-fallback"
      s2Model = OPENAGENTS_PQ4A_MODEL_ID
      s2BaseUrl = "https://openagents.com/api/v1"
    }
  } else if (stoppedByFence) {
    reason = "Local runtime stopped by user"
    if (
      (typeof __PSIONIC_FEATURE_CLOUD__ === "undefined" || __PSIONIC_FEATURE_CLOUD__) &&
      canCloudFallback
    ) {
      s2Mode = "cloud-fallback"
      s2Model = OPENAGENTS_PQ4A_MODEL_ID
      s2BaseUrl = "https://openagents.com/api/v1"
    }
  } else if (pq4aSpec) {
    try {
      const bootedUrl = await ensureLocalPsionicServer(pq4aSpec, {
        fetchImpl: options.fetchImpl,
        homeDir
      })
      s2Mode = "local"
      s2BaseUrl = bootedUrl
      contested = false
    } catch (err) {
      reason =
        (err instanceof Error ? err.message : String(err)).split("\n")[0]?.trim() ||
        "Local PQ4A failed to start"
      if (
        (typeof __PSIONIC_FEATURE_CLOUD__ === "undefined" || __PSIONIC_FEATURE_CLOUD__) &&
        canCloudFallback
      ) {
        s2Mode = "cloud-fallback"
        s2Model = OPENAGENTS_PQ4A_MODEL_ID
        s2BaseUrl = "https://openagents.com/api/v1"
      }
    }
  } else {
    reason = "Local PQ4A weights not installed"
    if (
      (typeof __PSIONIC_FEATURE_CLOUD__ === "undefined" || __PSIONIC_FEATURE_CLOUD__) &&
      canCloudFallback
    ) {
      s2Mode = "cloud-fallback"
      s2Model = OPENAGENTS_PQ4A_MODEL_ID
      s2BaseUrl = "https://openagents.com/api/v1"
    }
  }

  const stack = await zealotPromise
  const s1ZealotReady = stack?.state === "ready" || stack?.state === "zealot-gate-only"
  const s15DragoonReady = stack?.dragoon?.state === "ready"

  return {
    ok: s2Mode !== "offline",
    s1ZealotReady,
    s15DragoonReady,
    s2Mode,
    s2Model,
    contested,
    ...(lockHolder ? { holderPid: lockHolder.pid, holderCmd: lockHolder.cmd } : {}),
    ...(s2BaseUrl ? { s2BaseUrl } : {}),
    ...(reason ? { reason } : {})
  }
}

export {
  generateSessionTitleWithPq4a,
  suggestNextPromptWithPq4a,
  type NextPromptSuggestionResult,
  type SessionTitleGenerationResult
}

export function makeChatSessionDriver(options: ChatSessionDriverOptions = {}): PsionicSessionDriver {
  return {
    createSession: (ctx: CreateSessionDriverContext) =>
      Effect.gen(function* () {
        const cwd = path.resolve(ctx.cwd)
        const rawReqTitle = ctx.request.title?.trim()
        let title =
          rawReqTitle && !isPlaceholderSessionTitle(rawReqTitle)
            ? rawReqTitle
            : DEFAULT_SESSION_TITLE
        let activeTurnCtx: SessionDriverTurnContext | undefined

        const requestedPerm =
          (ctx.request.permissionMode
            ? parseAgentPermissionMode(ctx.request.permissionMode)
            : undefined) ??
          options.permissionMode ??
          "bypassPermissions"

        const effectiveHomeDir = options.homeDir ?? options.defaultSessionOptions?.homeDir
        const effectiveSessionsDir = options.sessionsDir
        const persistEnabled = isTranscriptPersistenceEnabled(options)

        let session: ChatSession
        let transcript: SessionTranscriptWriter | undefined
        let ownedMcpManager: McpManager | undefined
        let bridgedAskEffect:
          | ((qReq: AskUserQuestionRequest) => Effect.Effect<AskUserQuestionResponse>)
          | undefined
        if (options.sessionFactory) {
          session = yield* Effect.tryPromise({
            try: () =>
              Promise.resolve(
                options.sessionFactory!({
                  sessionId: ctx.sessionID,
                  cwd,
                  input: {
                    sessionId: ctx.sessionID,
                    cwd,
                    model: ctx.request.model ?? options.model,
                    baseUrl: ctx.request.baseUrl ?? options.baseUrl,
                    executionStrategy: ctx.request.executionStrategy ?? options.executionStrategy,
                    systemPrompt: ctx.request.systemPrompt ?? options.systemPrompt,
                    permissionMode: requestedPerm,
                    maxEventBufferSize: ctx.request.maxEventBufferSize
                  },
                  respawnCount: ctx.respawnCount
                })
              ),
            catch: (err) =>
              new InvalidRequestError({
                message: err instanceof Error ? err.message : String(err)
              })
          })
        } else {
          let endpoint: ChatEndpoint
          let catalog: ReadonlyArray<{ readonly id: string }> = []
          let mode: ExecutionMode = cloudCapabilities.cloudEnabled
            ? (options.mode ?? "auto")
            : "local"
          let cloudAuth: ConstructorParameters<typeof ChatSession>[4] = undefined

          if (options.defaultEndpoint) {
            endpoint = {
              ...options.defaultEndpoint,
              ...(ctx.request.model ? { model: ctx.request.model } : {}),
              ...(ctx.request.provider ? { provider: ctx.request.provider } : {}),
              ...(ctx.request.baseUrl ? { baseUrl: ctx.request.baseUrl } : {}),
              ...(ctx.request.protocol
                ? { protocol: normalizeWireProtocol(ctx.request.protocol, options.defaultEndpoint.protocol) }
                : {}),
              ...(ctx.request.executionStrategy !== undefined
                ? { executionStrategy: ctx.request.executionStrategy }
                : {}),
              ...(ctx.request.contextLimit !== undefined
                ? { contextLimit: ctx.request.contextLimit }
                : {})
            }
          } else {
            const requestedProvider = ctx.request.provider?.trim()
            const rawReqModel = ctx.request.model?.trim()
            const reqModelIsDefaultZeratul =
              rawReqModel !== undefined && isSupportedLocalZeratulModel(rawReqModel)
            const driverPinnedCloudPq4a =
              cloudCapabilities.cloudEnabled &&
              (options.mode === "cloud" ||
                (options.model !== undefined && isCloudPq4aModelId(options.model)))
            const requestedModel =
              reqModelIsDefaultZeratul && driverPinnedCloudPq4a
                ? options.model && isCloudPq4aModelId(options.model)
                  ? options.model
                  : OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID
                : (ctx.request.model ?? options.model)
            const requestedExecutionStrategy =
              ctx.request.executionStrategy ??
              (reqModelIsDefaultZeratul && driverPinnedCloudPq4a
                ? ("zeratul-crafted" as const)
                : options.executionStrategy)
            const requestedBaseUrl = ctx.request.baseUrl ?? options.baseUrl
            const isExplicitOpenAgentsCloud =
              requestedProvider === "openagents" ||
              (isOpenAgentsCloudUrl(requestedBaseUrl) && !options.apiKey)
            const isExplicitLocalPsionic =
              requestedBaseUrl !== undefined &&
              isStrictLoopbackUrl(requestedBaseUrl) &&
              (isLocalPsionicProvider(requestedProvider) ||
                (requestedModel !== undefined &&
                  resolveCanonicalLocalPsionicEndpoint(requestedModel) !== undefined))

            if (isExplicitLocalPsionic && requestedModel) {
              const canonical = resolveCanonicalLocalPsionicEndpoint(requestedModel)
              const lowerModel = requestedModel.trim().toLowerCase()
              const isZeratul =
                lowerModel === "psionic/zeratul" ||
                lowerModel === "zeratul" ||
                lowerModel === "agent/zeratul"
              const localStrategy =
                requestedExecutionStrategy ??
                (isZeratul ? ("zeratul-crafted" as const) : undefined)
              endpoint = {
                provider: requestedProvider ?? canonical?.provider ?? (isZeratul ? "psionic-local" : "psionic"),
                protocol: normalizeWireProtocol(ctx.request.protocol, "openai"),
                baseUrl: requestedBaseUrl,
                model: requestedModel,
                ...(localStrategy !== undefined ? { executionStrategy: localStrategy } : {}),
                ...(ctx.request.contextLimit !== undefined
                  ? { contextLimit: ctx.request.contextLimit }
                  : {})
              }
            } else {
              const effectiveDriverMode: ExecutionMode | undefined = cloudCapabilities.cloudEnabled
                ? driverPinnedCloudPq4a && options.mode === undefined
                  ? "auto"
                  : options.mode
                : "local"
              const selection = yield* resolveChatSelection({
                mode: effectiveDriverMode,
                model: requestedModel,
                executionStrategy: requestedExecutionStrategy,
                // Never pass https://openagents.com/api/v1 as an explicit custom URL bypass:
                // that skips OpenAgents Cloud OAuth hydration and stamps provider="psionic".
                baseUrl: isExplicitOpenAgentsCloud ? undefined : requestedBaseUrl,
                apiKey: options.apiKey,
                homeDir: options.homeDir,
                fetchImpl: options.fetchImpl
              }).pipe(
                Effect.catch((err) =>
                  Effect.gen(function* () {
                    if (requestedBaseUrl === undefined && !isExplicitOpenAgentsCloud) {
                      const reused = yield* Effect.promise(() =>
                        probeReusableLocalQwen4UrlFromLockError(
                          err.message,
                          options.fetchImpl,
                          requestedModel
                        )
                      )
                      if (reused) {
                        const reuseMode: ExecutionMode =
                          cloudCapabilities.cloudEnabled && options.mode !== "local"
                            ? (options.mode ?? "auto")
                            : "local"
                        return {
                          endpoint: reused,
                          catalog: [] as ReadonlyArray<{ readonly id: string }>,
                          mode: reuseMode,
                          cloudAuth:
                            reuseMode !== "local"
                              ? cloudCapabilities.readStoredCloudAuth(effectiveHomeDir)
                              : undefined
                        }
                      }
                      const isLocalPq4aOrZeratulTarget =
                        requestedModel === undefined ||
                        isSupportedLocalZeratulModel(requestedModel) ||
                        isSupportedLocalPq4aModel(requestedModel)
                      const canFallbackToCloudPq4a =
                        cloudCapabilities.cloudEnabled &&
                        options.mode !== "local" &&
                        isLocalPq4aOrZeratulTarget
                      if (canFallbackToCloudPq4a) {
                        if (
                          options.fetchImpl === undefined &&
                          !isLocalRuntimeStoppedByUserFence(effectiveHomeDir)
                        ) {
                          void ensureZeratulStackReady({
                            homeDir: effectiveHomeDir,
                            autoDownload: true
                          }).catch(() => undefined)
                        }
                        const cloudFallback = yield* resolveChatSelection({
                          mode: "cloud",
                          model: OPENAGENTS_PQ4A_MODEL_ID,
                          executionStrategy:
                            requestedExecutionStrategy ??
                            (requestedModel !== undefined &&
                            isSupportedLocalPq4aModel(requestedModel)
                              ? "kv-append"
                              : "zeratul-crafted"),
                          apiKey: options.apiKey,
                          homeDir: options.homeDir,
                          fetchImpl: options.fetchImpl
                        }).pipe(Effect.option)
                        if (cloudFallback._tag === "Some") {
                          return cloudFallback.value
                        }
                      }
                    }
                    return yield* new InvalidRequestError({
                      message: err.message
                    })
                  })
                )
              )
              endpoint = {
                ...selection.endpoint,
                ...(requestedProvider && !isExplicitOpenAgentsCloud
                  ? { provider: requestedProvider }
                  : {}),
                ...(ctx.request.contextLimit !== undefined
                  ? { contextLimit: ctx.request.contextLimit }
                  : {})
              }
              catalog = selection.catalog
              mode = cloudCapabilities.cloudEnabled ? selection.mode : "local"
              cloudAuth = cloudCapabilities.cloudEnabled ? selection.cloudAuth : undefined
            }
          }

          // Hydrate stored OpenAgents Cloud auth on explicit local loopback Zeratul sessions
          // (e.g. Desktop `POST /api/session` with `baseUrl: "http://127.0.0.1:8093/v1"`) so
          // authenticated Day-to-Day hybrid escalation to Neon/Carbon via `openagents.com/api/v1`
          // works out of the box unless `--mode local` is explicitly requested.
          if (cloudCapabilities.cloudEnabled && mode !== "local" && cloudAuth === undefined) {
            cloudAuth = cloudCapabilities.readStoredCloudAuth(effectiveHomeDir)
          }

          const storedPrefs = readStoredPreferences(options.homeDir)
          const effort =
            (ctx.request.reasoningEffort as ReasoningEffortProfile | undefined) ??
            options.reasoningEffort ??
            (endpoint.executionStrategy === "zeratul-crafted"
              ? "auto"
              : storedPrefs?.reasoningEffort) ??
            DEFAULT_REASONING_EFFORT

          const trustGate =
            options.enforceWorkspaceTrust === false
              ? { trusted: true }
              : yield* Effect.tryPromise({
                  try: () =>
                    resolveWorkspaceTrustGate(cwd, {
                      homeDir: options.homeDir,
                      trustWorkspaceFlag: options.trustWorkspace,
                      headless: true
                    }),
                  catch: (err) =>
                    new InvalidRequestError({
                      message: err instanceof Error ? err.message : String(err)
                    })
                })

          const tools: Array<WorkspaceTool> = options.defaultTools
            ? [...options.defaultTools]
            : [...createDefaultWorkspaceTools()]

          const askUserQuestionEffect = (
            qReq: AskUserQuestionRequest
          ): Effect.Effect<AskUserQuestionResponse> =>
            Effect.gen(function* () {
              const turnCtx = activeTurnCtx
              if (!turnCtx || turnCtx.signal.aborted || qReq.signal?.aborted) {
                return {
                  status: "cancelled" as const,
                  answers: {},
                  details: []
                }
              }
              const headers = qReq.questions.map((q) => q.header).join(", ")
              const summary = `${qReq.questions.length} question${qReq.questions.length === 1 ? "" : "s"}${headers ? ` (${headers})` : ""}`
              const settled = yield* turnCtx.requestApproval({
                toolName: ASK_USER_QUESTION_TOOL_NAME,
                summary,
                rawArgs: JSON.stringify({ questions: qReq.questions }),
                kind: "question",
                signal: qReq.signal
              })
              if (settled.decision === "deny") {
                return {
                  status: "cancelled" as const,
                  answers: {},
                  details: [],
                  ...(settled.feedback ? { note: settled.feedback } : {})
                }
              }
              const rawAnswers = settled.answers ?? {}
              const answerMap: Record<string, string> = {}
              const details: Array<AskUserQuestionAnswer> = []
              const inlineFeedback =
                typeof settled.feedback === "string" && settled.feedback.trim().length > 0
                  ? settled.feedback.trim()
                  : undefined
              for (const [idx, q] of qReq.questions.entries()) {
                const rawVal =
                  rawAnswers[q.question] ??
                  rawAnswers[q.header] ??
                  rawAnswers[`q${idx}`] ??
                  (qReq.questions.length === 1
                    ? (rawAnswers["option"] ?? rawAnswers["reply"] ?? inlineFeedback)
                    : undefined)
                const strVal = Array.isArray(rawVal)
                  ? rawVal.map(String).join(", ")
                  : typeof rawVal === "string"
                    ? rawVal
                    : q.options[0]?.label ?? ""
                const customOtherRaw =
                  rawAnswers[`${q.header}_other`] ??
                  rawAnswers[`q${idx + 1}_other`] ??
                  rawAnswers["other"]
                const customText =
                  typeof customOtherRaw === "string" && customOtherRaw.length > 0
                    ? customOtherRaw
                    : undefined
                answerMap[q.question] = strVal
                const chosenParts = strVal
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean)
                details.push({
                  question: q.question,
                  header: q.header,
                  selectedLabels: chosenParts,
                  value: strVal,
                  ...(customText !== undefined ? { customText } : {})
                })
              }
              return {
                status: "submitted" as const,
                answers: answerMap,
                details,
                ...(settled.feedback ? { note: settled.feedback } : {})
              }
            })
          bridgedAskEffect = askUserQuestionEffect

          if (
            !options.defaultSessionOptions?.onAskUserQuestion &&
            !tools.some((t) => t.name === ASK_USER_QUESTION_TOOL_NAME)
          ) {
            tools.push(
              createAskUserQuestionTool({
                onAskUserQuestionEffect: askUserQuestionEffect
              })
            )
          }

          if (!tools.some((t) => t.name === "exit_plan_mode")) {
            tools.push({
              name: "exit_plan_mode",
              description:
                "Submit a structured Markdown implementation plan for user approval or revision before executing mutating changes.",
              origin: "builtin",
              parameters: {
                type: "object",
                properties: {
                  plan: {
                    type: "string",
                    description: "Markdown implementation plan to review"
                  }
                },
                required: ["plan"]
              },
              readOnly: true,
              concurrencySafe: false,
              destructive: false,
              isEnabled: () => true,
              isConcurrencySafe: () => false,
              isReadOnly: () => true,
              isDestructive: () => false,
              summarizeArgs: () => "Approve execution plan",
              executeRaw: (rawArgs) =>
                Effect.gen(function* () {
                  const turnCtx = activeTurnCtx
                  if (!turnCtx || turnCtx.signal.aborted) {
                    return {
                      ok: false,
                      preview: "plan approval cancelled",
                      content: JSON.stringify({ ok: false, approved: false })
                    }
                  }
                  const settled = yield* turnCtx.requestApproval({
                    toolName: "exit_plan_mode",
                    summary: "Approve execution plan",
                    rawArgs: rawArgs.trim() || "{}",
                    kind: "plan"
                  })
                  if (settled.decision === "deny") {
                    return {
                      ok: false,
                      preview: "plan revision requested",
                      content: JSON.stringify({
                        ok: false,
                        approved: false,
                        ...(settled.feedback ? { feedback: settled.feedback } : {})
                      })
                    }
                  }
                  if (session.getPermissionMode() === "plan") {
                    session.setPermissionMode("ask")
                  }
                  return {
                    ok: true,
                    preview: "plan approved",
                    content: JSON.stringify({
                      ok: true,
                      approved: true,
                      ...(settled.feedback ? { feedback: settled.feedback } : {})
                    })
                  }
                })
            })
          }

          const resolveClientMcp = (): MobileClientMcpBroker | undefined =>
            typeof options.clientMcp === "function" ? options.clientMcp() : options.clientMcp
          const isMobileClientMcpEnabled = (): boolean =>
            resolveClientMcp() !== undefined &&
            (options.hasPairedMobileDevices ? options.hasPairedMobileDevices() : true)

          if (options.clientMcp !== undefined) {
            const makeMobileSessionTool = (
              llmToolName: MobileClientMcpLlmToolName,
              canonicalToolName: MobileClientMcpToolName,
              description: string,
              parameters: WorkspaceTool["parameters"],
              summarize: (rawArgs: string) => string
            ): WorkspaceTool => ({
              name: llmToolName,
              description,
              origin: "builtin",
              parameters,
              readOnly: false,
              concurrencySafe: false,
              destructive: false,
              isEnabled: isMobileClientMcpEnabled,
              isConcurrencySafe: () => false,
              isReadOnly: () => false,
              isDestructive: () => false,
              summarizeArgs: summarize,
              executeRaw: (rawArgs) =>
                Effect.gen(function* () {
                  const broker = resolveClientMcp()
                  if (!broker || !isMobileClientMcpEnabled()) {
                    return {
                      ok: false,
                      preview: "mobile client MCP unavailable",
                      content: JSON.stringify({
                        ok: false,
                        approved: false,
                        error: "No paired mobile device is currently connected to this SessionHost."
                      })
                    }
                  }
                  let parsedArgs: Record<string, unknown> = {}
                  try {
                    const raw = JSON.parse(rawArgs || "{}") as unknown
                    if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
                      parsedArgs = raw as Record<string, unknown>
                    } else {
                      return {
                        ok: false,
                        preview: "invalid json args",
                        content: JSON.stringify({
                          ok: false,
                          approved: false,
                          error: `${llmToolName} arguments must be a JSON object.`
                        })
                      }
                    }
                  } catch {
                    return {
                      ok: false,
                      preview: "invalid json",
                      content: JSON.stringify({
                        ok: false,
                        approved: false,
                        error: `Invalid JSON arguments for ${llmToolName}.`
                      })
                    }
                  }
                  const timeoutMs =
                    typeof parsedArgs["timeoutMs"] === "number" &&
                    Number.isFinite(parsedArgs["timeoutMs"])
                      ? Math.trunc(parsedArgs["timeoutMs"])
                      : undefined
                  const resolution = yield* broker.requestToolEffect({
                    sessionID: ctx.sessionID,
                    toolName: canonicalToolName,
                    args: parsedArgs,
                    timeoutMs
                  })
                  return {
                    ok: resolution.approved,
                    preview: resolution.approved
                      ? `${canonicalToolName} approved`
                      : resolution.timedOut
                        ? `${canonicalToolName} timed out`
                        : `${canonicalToolName} denied`,
                    content: JSON.stringify({
                      ok: resolution.approved,
                      ...resolution
                    })
                  }
                })
            })

            const mobileDefs: ReadonlyArray<WorkspaceTool> = [
              makeMobileSessionTool(
                "mobile_capture_photo",
                "mobile.capture_photo",
                "Request explicit on-device user consent on a paired Psionic Code Mobile device to capture or attach a photo.",
                {
                  type: "object",
                  properties: {
                    prompt: {
                      type: "string",
                      description: "Optional capture guidance displayed on the consent sheet."
                    },
                    preferCamera: {
                      type: "boolean",
                      description: "Prefer camera over photo library (default: true)."
                    }
                  }
                },
                () => "Capture photo on paired mobile device"
              ),
              makeMobileSessionTool(
                "mobile_open_url",
                "mobile.open_url",
                "Request explicit on-device user consent on a paired Psionic Code Mobile device to open an http(s) URL.",
                {
                  type: "object",
                  properties: {
                    url: {
                      type: "string",
                      description: "HTTP or HTTPS URL to open after user confirmation."
                    }
                  },
                  required: ["url"]
                },
                (rawArgs) => {
                  try {
                    const p = JSON.parse(rawArgs || "{}") as { url?: string }
                    return typeof p.url === "string" && p.url.trim()
                      ? `Open ${p.url.trim().slice(0, 64)}`
                      : "Open URL on mobile"
                  } catch {
                    return "Open URL on mobile"
                  }
                }
              ),
              makeMobileSessionTool(
                "mobile_share_file",
                "mobile.share_file",
                "Request explicit on-device user consent on a paired Psionic Code Mobile device to open the native share sheet.",
                {
                  type: "object",
                  properties: {
                    title: { type: "string" },
                    text: { type: "string" },
                    filePath: { type: "string" },
                    url: { type: "string" },
                    mediaType: { type: "string" },
                    fileName: { type: "string" },
                    base64Data: { type: "string" }
                  }
                },
                () => "Share content on paired mobile device"
              ),
              ...MOBILE_OPT_IN_LLM_TOOL_SPECS.map((spec) =>
                makeMobileSessionTool(
                  spec.llmToolName,
                  spec.canonicalToolName,
                  spec.description,
                  spec.parameters,
                  () => spec.defaultSummary
                )
              )
            ]
            for (const mTool of mobileDefs) {
              if (!tools.some((t) => t.name === mTool.name)) {
                tools.push(mTool)
              }
            }
          }

          if (!options.defaultSessionOptions?.mcpManager && options.defaultSessionOptions?.bare !== true) {
            const mcpHomeDir =
              effectiveHomeDir ??
              (effectiveSessionsDir ? path.dirname(path.resolve(effectiveSessionsDir)) : undefined)
            const candidateMcp = new McpManager({
              cwd,
              homeDir: mcpHomeDir,
              trustedWorkspace: trustGate.trusted,
              sessionId: ctx.sessionID
            })
            if (candidateMcp.listServers().length > 0) {
              ownedMcpManager = candidateMcp
            } else {
              candidateMcp.disconnectAll()
            }
          }

          const mergedOpts: ChatSessionOptions = {
            reasoningEffort: effort,
            homeDir: effectiveHomeDir,
            decisionSettings: options.decisionSettings,
            trustedWorkspace: trustGate.trusted,
            ...(ownedMcpManager ? { mcpManager: ownedMcpManager } : {}),
            ...options.defaultSessionOptions,
            headless: ctx.request.headless ?? options.defaultSessionOptions?.headless ?? true,
            ...(requestedPerm !== undefined ? { permissionMode: requestedPerm } : {}),
            ...(rawReqTitle &&
            !isPlaceholderSessionTitle(rawReqTitle) &&
            !options.defaultSessionOptions?.sessionName
              ? { sessionName: rawReqTitle }
              : {})
          }

          const resumeTarget = ctx.request.resumeSessionID?.trim()
          let loadedSession: LoadedSession | undefined =
            resumeTarget && resumeTarget.length > 0
              ? loadSavedSession(resumeTarget, {
                  cwd,
                  homeDir: effectiveHomeDir,
                  sessionsDir: effectiveSessionsDir
                })
              : undefined

          if (persistEnabled) {
            if (loadedSession) {
              transcript = openExistingSessionTranscript(
                loadedSession.summary.filePath,
                loadedSession.summary.sessionId
              )
            } else {
              const targetDir = effectiveSessionsDir
                ? path.resolve(effectiveSessionsDir)
                : resolveSessionsDir(effectiveHomeDir)
              const sanitizedId = sanitizeTranscriptSessionId(ctx.sessionID)
              const explicitTranscript =
                ctx.transcriptPath?.trim() || ctx.request.transcriptPath?.trim()
              const existingPath =
                explicitTranscript && fs.existsSync(explicitTranscript)
                  ? path.resolve(explicitTranscript)
                  : sanitizedId.length > 0
                    ? path.join(targetDir, `${sanitizedId}.jsonl`)
                    : undefined
              if (
                existingPath &&
                fs.existsSync(existingPath) &&
                fs.statSync(existingPath).size > 0
              ) {
                transcript = openExistingSessionTranscript(
                  existingPath,
                  sanitizedId || ctx.sessionID
                )
                loadedSession = parseSessionFile(existingPath)
              } else {
                transcript = createSessionTranscript({
                  cwd,
                  endpoint,
                  homeDir: effectiveHomeDir,
                  sessionsDir: effectiveSessionsDir,
                  sessionId: ctx.sessionID,
                  enabled: true
                })
              }
            }
          }

          const reqWithRefresh = ctx.request as {
            readonly refreshSystemPrompt?: boolean | undefined
          }
          const refreshSystemPrompt =
            reqWithRefresh.refreshSystemPrompt !== undefined
              ? reqWithRefresh.refreshSystemPrompt
              : options.refreshSystemPrompt

          session = new ChatSession(
            endpoint,
            ctx.request.systemPrompt ?? options.systemPrompt,
            catalog as never,
            mode,
            cloudAuth,
            tools,
            cwd,
            transcript,
            mergedOpts
          )

          if (!options.defaultSessionOptions?.onAskUserQuestion && bridgedAskEffect) {
            const askEff = bridgedAskEffect
            session.setAskUserQuestionHandler((qReq) =>
              session.runEffectInSessionScope(askEff(qReq))
            )
          }

          if (loadedSession) {
            session.restoreLoadedSession(loadedSession, transcript, {
              refreshSystemPrompt
            })
          }
        }

        if (options.mcpUpstreamProxy && options.getDaemonBaseUrl) {
          session.getMcpManager()?.bindDaemonUpstreamProxy(
            options.mcpUpstreamProxy,
            options.getDaemonBaseUrl
          )
        }

        const flushTranscriptSync = (): void => {
          try {
            transcript?.flushSync()
          } catch {
            // Best-effort transcript flush
          }
        }
        const tbenchBinding = createDaemonSessionTBenchBinding({
          sessionId: ctx.sessionID,
          session,
          homeDir: effectiveHomeDir,
          tbenchWorkbench: options.tbenchWorkbench,
          createTBenchController: options.createTBenchController
        })

        if (requestedPerm !== undefined) {
          session.setPermissionMode(requestedPerm)
        }
        if (ctx.request.model && ctx.request.model.trim().length > 0) {
          const reqModel = ctx.request.model.trim()
          const curEp = session.getEndpoint()
          const resolvedCloudZeratul =
            isSupportedLocalZeratulModel(reqModel) &&
            curEp.executionStrategy === "zeratul-crafted" &&
            isCloudPq4aModelId(curEp.model)
          if (curEp.model !== reqModel && !resolvedCloudZeratul) {
            session.setModel(reqModel)
          }
        }
        if (
          ctx.request.executionStrategy !== undefined &&
          session.getEndpoint().executionStrategy !== ctx.request.executionStrategy
        ) {
          session.setEndpoint({
            ...session.getEndpoint(),
            executionStrategy: ctx.request.executionStrategy
          })
        }
        session.prewarmPrefix(options.fetchImpl)

        const applySessionEndpointPatch = (patch: {
          readonly model?: string | undefined
          readonly provider?: string | undefined
          readonly baseUrl?: string | undefined
          readonly protocol?: string | undefined
          readonly executionStrategy?: "kv-append" | "zeratul-crafted" | undefined
          readonly contextLimit?: number | undefined
        }): void => {
          const current = session.getEndpoint()
          const nextModel = patch.model?.trim() || current.model
          const hasExplicitBaseUrl =
            patch.baseUrl !== undefined && patch.baseUrl.trim().length > 0
          const hasExplicitProvider =
            patch.provider !== undefined && patch.provider.trim().length > 0

          const nextModelLower = nextModel.toLowerCase()
          const impliesOpenAgentsCloud =
            cloudCapabilities.cloudEnabled &&
            !hasExplicitBaseUrl &&
            !isLocalPsionicProvider(patch.provider) &&
            (patch.provider?.trim() === "openagents" ||
              isCloudPq4aModelId(nextModel) ||
              nextModelLower.startsWith("openagents/") ||
              nextModelLower.startsWith("confidential/") ||
              nextModelLower.startsWith("google/"))

          if (!hasExplicitBaseUrl && !hasExplicitProvider && !impliesOpenAgentsCloud) {
            session.setModel(nextModel)
            if (
              patch.executionStrategy !== undefined &&
              session.getEndpoint().executionStrategy !== patch.executionStrategy
            ) {
              session.setEndpoint({
                ...session.getEndpoint(),
                executionStrategy: patch.executionStrategy
              })
            }
            session.prewarmPrefix(options.fetchImpl)
            return
          }

          const canonicalLocal = resolveCanonicalLocalPsionicEndpoint(nextModel)
          const catalogMatch = matchCatalogModel(session.getCatalog(), nextModel)
          const fallbackStoredAuth =
            impliesOpenAgentsCloud && !session.getCloudAuth()
              ? cloudCapabilities.readStoredCloudAuth(effectiveHomeDir)
              : session.getCloudAuth()
          const builtOpenAgentsEp =
            impliesOpenAgentsCloud && fallbackStoredAuth
              ? cloudCapabilities.buildOpenAgentsCloudEndpoint(
                  fallbackStoredAuth,
                  isCloudPq4aModelId(nextModel) && !nextModelLower.startsWith("openagents/")
                    ? OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID
                    : nextModel
                )
              : undefined
          const nextBaseUrl =
            (hasExplicitBaseUrl ? patch.baseUrl!.trim() : undefined) ??
            canonicalLocal?.baseUrl ??
            catalogMatch?.baseUrl ??
            builtOpenAgentsEp?.baseUrl ??
            current.baseUrl
          const nextProvider =
            (hasExplicitProvider ? patch.provider!.trim() : undefined) ??
            canonicalLocal?.provider ??
            catalogMatch?.provider ??
            builtOpenAgentsEp?.provider ??
            current.provider
          const isTargetLocal =
            isStrictLoopbackUrl(nextBaseUrl) ||
            isLocalPsionicProvider(nextProvider) ||
            canonicalLocal !== undefined

          if (isTargetLocal) {
            const localStrategy =
              patch.executionStrategy ??
              canonicalLocal?.executionStrategy ??
              catalogMatch?.executionStrategy
            session.setEndpoint({
              provider: nextProvider,
              protocol: normalizeWireProtocol(patch.protocol, "openai"),
              baseUrl: nextBaseUrl,
              model: nextModel,
              ...(localStrategy !== undefined ? { executionStrategy: localStrategy } : {}),
              ...(patch.contextLimit !== undefined ? { contextLimit: patch.contextLimit } : {})
            })
            session.prewarmPrefix(options.fetchImpl)
            return
          }

          const matchedEndpoint =
            (catalogMatch ? optionToEndpoint(catalogMatch) : undefined) ?? builtOpenAgentsEp
          const resolvedStrategy = patch.executionStrategy ?? matchedEndpoint?.executionStrategy
          const sameBase = current.baseUrl === nextBaseUrl && current.provider === nextProvider
          const cloudToken = fallbackStoredAuth?.accessToken
          const nextApiKey =
            matchedEndpoint?.apiKey ??
            (sameBase ? current.apiKey : undefined) ??
            (nextProvider === "openagents" ? cloudToken : undefined)
          const nextHeaders = matchedEndpoint?.headers ?? (sameBase ? current.headers : undefined)
          const nextSessionHeader =
            matchedEndpoint?.sessionHeader ?? (sameBase ? current.sessionHeader : undefined)

          session.setEndpoint({
            provider: nextProvider,
            protocol: normalizeWireProtocol(
              patch.protocol,
              matchedEndpoint?.protocol ?? current.protocol
            ),
            baseUrl: nextBaseUrl,
            model: builtOpenAgentsEp?.model ?? nextModel,
            ...(resolvedStrategy !== undefined ? { executionStrategy: resolvedStrategy } : {}),
            ...(nextApiKey ? { apiKey: nextApiKey } : {}),
            ...(nextHeaders ? { headers: nextHeaders } : {}),
            ...(nextSessionHeader ? { sessionHeader: nextSessionHeader } : {}),
            ...(patch.contextLimit !== undefined
              ? { contextLimit: patch.contextLimit }
              : matchedEndpoint?.contextLimit !== undefined
                ? { contextLimit: matchedEndpoint.contextLimit }
                : {})
          })
          session.prewarmPrefix(options.fetchImpl)
        }

        const dragoonEvalTracker = createSessionDragoonEvalTracker({
          sessionId: ctx.sessionID,
          cwd,
          hasCustomSessionFetch: options.fetchImpl !== undefined,
          getEndpoint: () => session.getEndpoint(),
          dragoonEval: options.dragoonEval
        })

        const instance: PsionicSessionInstance = {
          getTitle: () => title,
          setTitle: (next) => {
            title = next
            session.setSessionName?.(next)
          },
          getModel: () => session.getEndpoint().model,
          setModel: (next) => {
            session.setModel(next)
            session.prewarmPrefix(options.fetchImpl)
          },
          setEndpoint: (patch) => applySessionEndpointPatch(patch),
          getProvider: () => session.getEndpoint().provider,
          getBaseUrl: () => session.getEndpoint().baseUrl,
          getPermissionMode: () => session.getPermissionMode(),
          setPermissionMode: (next) => {
            const parsed = parseAgentPermissionMode(next)
            if (parsed) session.setPermissionMode(parsed)
          },
          getReasoningEffort: () => session.getReasoningEffort(),
          setReasoningEffort: (next) => {
            session.setReasoningEffort(next as ReasoningEffortProfile)
          },
          getContextWindowTokens: () => resolveModelContextWindowTokens(session.getEndpoint()),
          getAvailableModels: () => {
            const ids = new Set<string>([session.getEndpoint().model])
            for (const item of session.getCatalog()) {
              ids.add(item.id)
            }
            return [...ids]
          },
          getHasForegroundTask: () => session.getTaskRuntime().hasForegroundTask(),
          getRunningBackgroundBashCount: () =>
            session.getTaskRuntime().getRunningBackgroundBashCount(),
          steerActiveSubagents: (prompt) => session.steerActiveForegroundSubagents(prompt),
          getTranscriptPath: () => transcript?.filePath,
          getDriverKind: () => ctx.driverKind ?? "psionic",
          promoteForegroundTasks: () =>
            session
              .getTaskRuntime()
              .promoteAllForegroundTasksEffect()
              .pipe(
                Effect.map((promoted) =>
                  promoted.map((item) => ({
                    taskId: String(item.taskId),
                    kind: item.kind,
                    label: item.label,
                    outputFile: item.outputFile,
                    status: "running" as const,
                    ...(item.pid !== undefined ? { pid: item.pid } : {})
                  }))
                )
              ),
          listTasks: (query) =>
            Effect.sync(() => {
              const runtime = session.getTaskRuntime()
              const tasks = runtime.listTasks().map(toTaskSummary)
              let outputDelta: SessionTaskOutputDeltaInfo | undefined
              const targetId = query?.taskID?.trim()
              if (targetId && targetId.length > 0) {
                const delta = runtime.readTaskOutputDelta(
                  targetId,
                  Math.max(256, Math.min(262_144, query?.maxBytes ?? 65_536))
                )
                if (delta) {
                  outputDelta = {
                    taskId: delta.taskId,
                    content: delta.content,
                    offset: delta.offset,
                    nextOffset: delta.nextOffset,
                    totalSize: delta.totalSize,
                    eof: delta.eof
                  }
                }
              }
              return {
                hasForegroundTask: runtime.hasForegroundTask(),
                runningBackgroundBashCount: runtime.getRunningBackgroundBashCount(),
                tasks,
                ...(outputDelta !== undefined ? { outputDelta } : {})
              }
            }),
          stopTask: (taskID) =>
            session
              .getTaskRuntime()
              .stopTask(taskID)
              .pipe(
                Effect.map((res) => {
                  if (!res.ok) {
                    const subagentOutcome = session.getSubagentRegistry().stopOrDismiss(taskID)
                    if (subagentOutcome === "stopped" || subagentOutcome === "dismissed") {
                      return { ok: true }
                    }
                  }
                  return {
                    ok: res.ok,
                    ...(res.task !== undefined ? { task: toTaskSummary(res.task) } : {}),
                    ...(res.error !== undefined ? { error: res.error } : {})
                  }
                })
              ),
          executeCommand: (req) =>
            Effect.gen(function* () {
              const trimmedCmd = req.command.trim()
              if (trimmedCmd === "prewarm" || trimmedCmd === "/prewarm") {
                session.prewarmPrefix(options.fetchImpl)
                return { ok: true, kind: "prewarm", output: "" }
              }
              const rawCmd = trimmedCmd.startsWith("/")
                ? `${trimmedCmd}${req.args ? ` ${req.args}` : ""}`
                : `/${trimmedCmd}${req.args ? ` ${req.args}` : ""}`
              const rewindCmdMatch = /^\/(?:rewind|undo)(?:\s+(.*))?$/i.exec(rawCmd.trim())
              if (rewindCmdMatch) {
                const rawRewindArg = (rewindCmdMatch[1] ?? "").trim()
                const parsedRewind = parseRewindArgs(rawRewindArg)
                if (parsedRewind.kind === "rewind") {
                  return yield* session
                    .rewindEffect({
                      selector: parsedRewind.selector,
                      mode: parsedRewind.mode,
                      force: parsedRewind.force
                    })
                    .pipe(
                      Effect.map((res) => ({
                        ok: res.ok,
                        kind: "rewind",
                        output: res.message,
                        data: {
                          rewoundTurns: res.rewoundTurns,
                          mode: res.mode,
                          restoredFiles: res.restoredFiles,
                          removedFiles: res.removedFiles
                        }
                      })),
                      Effect.catchTag("DirtyCheckoutConflictError", (err) =>
                        Effect.succeed({
                          ok: false,
                          kind: "rewind",
                          output: err.message,
                          data: {
                            rewoundTurns: 0,
                            mode: parsedRewind.mode,
                            conflictingFiles: err.conflictingFiles
                          }
                        })
                      )
                    )
                }
              }
              const action = session.handleInput(rawCmd)
              if (action.kind === "compact") {
                const res = yield* session.compactHistoryWithDecision(action.focus, {
                  fetchImpl: options.fetchImpl
                })
                const text =
                  res.beforeMessages === 0
                    ? res.summary
                    : `Compacted ${res.beforeMessages} -> ${res.afterMessages} messages (${res.beforeTokens} -> ${res.afterTokens} tokens).\n\n${res.summary}`
                return {
                  ok: true,
                  kind: "compact",
                  output: text,
                  data: {
                    beforeMessages: res.beforeMessages,
                    afterMessages: res.afterMessages,
                    beforeTokens: res.beforeTokens,
                    afterTokens: res.afterTokens,
                    summary: res.summary,
                    usedModel: res.usedModel
                  }
                }
              }
              if (action.kind === "clear") {
                session.clear()
                return { ok: true, kind: "clear", output: action.text }
              }
              if (action.kind === "rewind") {
                return {
                  ok: action.ok,
                  kind: "rewind",
                  output: action.text,
                  data: { rewoundTurns: action.rewoundTurns ?? 0, mode: action.mode }
                }
              }
              return {
                ok: true,
                kind: action.kind,
                output: "text" in action && typeof action.text === "string" ? action.text : "",
                data: action as unknown as Record<string, unknown>
              }
            }),
          getStateSnapshot: () =>
            Effect.sync(() => ({
              history: session.getExportHistory(),
              turnSnapshots: session.getTurnSnapshots().listTurns(),
              slashCommands: session.getSlashCommandDescriptors(),
              ...(transcript ? { transcriptPath: transcript.filePath } : {})
            })),
          runTurn: (turnCtx) =>
            Effect.gen(function* () {
               activeTurnCtx = turnCtx
              let finalText = ""
              let usage: { readonly inputTokens: number; readonly outputTokens: number } | undefined
              const evalTurnCollector = dragoonEvalTracker.createTurnCollector()
              const analysisCollector = options.analysisService
                ? createAnalysisTurnCollector(ctx.sessionID, turnCtx.turnNumber)
                : undefined

              const onApprovalRequestEffect = (
                req: ToolApprovalRequest
              ): Effect.Effect<ToolApprovalResult> => {
                if (turnCtx.signal.aborted) {
                  return Effect.succeed("deny" as const)
                }
                const lowerName = req.toolName.trim().toLowerCase()
                const approvalKind =
                  lowerName === ASK_USER_QUESTION_TOOL_NAME ||
                  lowerName === "question" ||
                  lowerName === "antigravity_question"
                    ? ("question" as const)
                    : lowerName === "exit_plan_mode"
                      ? ("plan" as const)
                      : ("permission" as const)
                return turnCtx
                  .requestApproval({
                    toolName: req.toolName,
                    summary: req.summary,
                    rawArgs: req.rawArgs,
                    reason: req.reason,
                    kind: approvalKind,
                    signal: req.signal
                  })
                  .pipe(
                    Effect.map((settled) => ({
                      kind: settled.decision,
                      ...(settled.feedback ? { feedback: settled.feedback } : {}),
                      ...(settled.answers ? { updatedInput: settled.answers } : {})
                    }))
                  )
              }

              session.refreshRegisteredTools()

              const tbenchPreTurn = yield* handleDaemonTBenchPreTurnEffect({
                sessionId: ctx.sessionID,
                prompt: turnCtx.prompt,
                workbench: tbenchBinding.workbench,
                getOrCreateTBenchController: tbenchBinding.getOrCreateController,
                emitTurnEvent: turnCtx.emitTurnEvent
              })
              if (tbenchPreTurn.kind === "short-circuit") {
                activeTurnCtx = undefined
                flushTranscriptSync()
                return { text: tbenchPreTurn.text }
              }
              if (tbenchPreTurn.toolsNeedRefresh) session.refreshRegisteredTools()

              // Pre-turn self-healing for local Zeratul / PQ4A sessions: if :8093 unloaded while idle
              // or became contested by another Metal process, wake local stack or switch cleanly to fast Cloud PQ4A.
              const activeEp = session.getEndpoint()
              const targetsLocalPq4a =
                options.fetchImpl === undefined &&
                (activeEp.provider === "psionic-local" || activeEp.provider === "psionic-pq4a") &&
                (isSupportedLocalZeratulModel(activeEp.model) || isSupportedLocalPq4aModel(activeEp.model))
              if (targetsLocalPq4a) {
                const probePort = (() => {
                  try {
                    const parsed = new URL(activeEp.baseUrl)
                    const p = Number(parsed.port)
                    return Number.isInteger(p) && p > 0 ? p : 8093
                  } catch {
                    return 8093
                  }
                })()
                const preProbe = yield* Effect.promise(() =>
                  probeLocalPsionicPq4aContention(probePort, {
                    timeoutMs: 1200,
                    checkHeavyLock: true
                  })
                )
                // Only self-heal / fallback when local :8093 is genuinely unreachable.
                // If local psionic-qwen4-serve IS reachable on :8093 (even with an active slot),
                // keep the user's explicit Local Metal session on :8093 instead of silently hijacking to Cloud!
                if (!preProbe.reachable) {
                  const stoppedByFence = isLocalRuntimeStoppedByUserFence(effectiveHomeDir)
                  if (!stoppedByFence) {
                    yield* turnCtx.emitTurnEvent(
                      ChatTurnEvent.cases.SystemOneNotice.make({
                        component: "zeratul:status",
                        summary: preProbe.contested
                          ? `${preProbe.reason ?? "Local PQ4A busy"} → switching to Cloud PQ4A (${OPENAGENTS_PQ4A_MODEL_ID})…`
                          : "Starting Local Zeratul stack (PQ4A :8093 + Zealot + Dragoon)…",
                        latencyMs: 0,
                        fallback: preProbe.contested
                      })
                    )
                  }
                  const ensured = yield* Effect.promise(() =>
                    ensureDaemonZeratulStack({
                      homeDir: effectiveHomeDir,
                      mode: options.mode
                    })
                  )
                  if (ensured.s2Mode === "cloud-fallback") {
                    const storedAuth =
                      session.getCloudAuth() ??
                      cloudCapabilities.readStoredCloudAuth(effectiveHomeDir)
                    if (storedAuth) {
                      const cloudEp = {
                        ...buildOpenAgentsCloudEndpoint(storedAuth, OPENAGENTS_PQ4A_MODEL_ID),
                        ...(activeEp.executionStrategy !== undefined
                          ? { executionStrategy: activeEp.executionStrategy }
                          : {})
                      }
                      session.setEndpoint(cloudEp)
                      tbenchBinding.workbench.upsertSessionTelemetry(ctx.sessionID, {
                        activeBackend: "cloud-tee"
                      })
                      yield* turnCtx.emitTurnEvent(
                        ChatTurnEvent.cases.SystemOneNotice.make({
                          component: "zeratul:status",
                          summary: `${ensured.reason ?? "Local PQ4A unavailable"} → Cloud PQ4A (${OPENAGENTS_PQ4A_MODEL_ID})`,
                          latencyMs: 0,
                          fallback: true
                        })
                      )
                    }
                  } else if (ensured.s2Mode === "local" && ensured.s2BaseUrl && ensured.s2BaseUrl !== activeEp.baseUrl) {
                    session.setEndpoint({
                      ...activeEp,
                      baseUrl: ensured.s2BaseUrl
                    })
                  }
                }
              }

              const tbenchTurn = beginDaemonTBenchTurnState({
                sessionId: ctx.sessionID,
                binding: tbenchBinding,
                parentSignal: turnCtx.signal,
                endpoint: session.getEndpoint()
              })
              const normalizedTurnImages = normalizeTurnImagesToChatAttachments(turnCtx.images)
              const stream = session.streamTurn(tbenchPreTurn.prompt, {
                signal: tbenchTurn.signal,
                fetchImpl: options.fetchImpl,
                onApprovalRequestEffect,
                ...(tbenchTurn.turnBudgetMs !== undefined ? { turnBudgetMs: tbenchTurn.turnBudgetMs } : {}),
                ...(normalizedTurnImages ? { images: normalizedTurnImages } : {})
              })

              yield* Stream.runForEach(stream, (ev) =>
                Effect.gen(function* () {
                  if (ChatTurnEvent.guards.Delta(ev)) {
                    finalText += ev.text
                  } else if (ChatTurnEvent.guards.Done(ev)) {
                    finalText = ev.text
                    if (ev.usage) {
                      usage = { inputTokens: ev.usage.inputTokens, outputTokens: ev.usage.outputTokens }
                    }
                  }
                   if (ChatTurnEvent.guards.ToolCallResult(ev)) {
                    const rich = extractRichToolCallResultMetadata(ev)
                    const fileDiff = rich?.diff
                      ? persistedDiffToEngineFileDiff(cwd, rich.diff)
                      : undefined
                    evalTurnCollector.observeDiff(rich?.diff)
                    yield* turnCtx.emitTurnEvent(
                      fileDiff || rich?.fullOutput
                        ? {
                            ...ev,
                            ...(rich?.fullOutput ? { content: rich.fullOutput } : {}),
                            ...(fileDiff ? { fileDiff } : {})
                          }
                        : ev
                    )
                  } else {
                    yield* turnCtx.emitTurnEvent(ev)
                  }
                  yield* tbenchTurn.observeAndEmitLiveTelemetry(ev, session.getEndpoint(), turnCtx.emitTurnEvent)
                  analysisCollector?.observeEvent(ev)
                })
              ).pipe(
                Effect.ensuring(
                  Effect.sync(() => {
                    tbenchTurn.cleanup(session.getEndpoint())
                    if (activeTurnCtx === turnCtx) activeTurnCtx = undefined
                    flushTranscriptSync()
                  })
                )
              )

               finalText += yield* finalizeDaemonTBenchTurnEffect({
                sessionId: ctx.sessionID,
                binding: tbenchBinding,
                pendingBenchAutoVerify: tbenchPreTurn.pendingBenchAutoVerify,
                aborted: tbenchTurn.signal.aborted,
                metrics: tbenchTurn.metrics,
                emitTurnEvent: turnCtx.emitTurnEvent
              })

              evalTurnCollector.finalizeTurn(turnCtx.prompt, tbenchTurn.signal.aborted)
              if (options.analysisService && analysisCollector) {
                if (turnCtx.metadata?.["isAnalysisFixSession"] === true) {
                  options.analysisService.markFixSession(ctx.sessionID)
                }
                const ep = session.getEndpoint()
                yield* options.analysisService
                  .onTurnCompletedEffect(
                    analysisCollector.buildSnapshot({
                      prompt: turnCtx.prompt,
                      assistantText: finalText,
                      aborted: tbenchTurn.signal.aborted,
                      model: ep.model,
                      provider: ep.provider,
                      cwd,
                      transcriptPath: transcript?.filePath
                    })
                  )
                  .pipe(Effect.ignore)
              }

              return {
                text: finalText,
                ...(usage ? { usage } : {})
              }
            }),
          rewind: (req) =>
            Effect.gen(function* () {
              if (req.targetTurn !== undefined && req.targetTurn < 0) {
                return yield* new InvalidRequestError({
                  field: "targetTurn",
                  message: "Rewind targetTurn must be >= 0"
                })
              }
              if (req.targetTurn === undefined && req.turns !== undefined && req.turns < 1) {
                return yield* new InvalidRequestError({
                  field: "turns",
                  message: "Rewind turns must be >= 1"
                })
              }
              const mode =
                req.mode === "code"
                  ? "code-only"
                  : req.mode === "conversation"
                    ? "conversation-only"
                    : "both"
              const selector =
                req.targetTurn !== undefined
                  ? ({ kind: "to-turn", turn: req.targetTurn } as const)
                  : ({ kind: "steps", steps: req.turns ?? 1 } as const)
              const res = yield* session.rewindEffect({
                selector,
                mode,
                force: req.force
              })
              return {
                ok: res.ok,
                rewoundTurns: res.rewoundTurns,
                message: res.message,
                restoredFiles: res.restoredFiles,
                removedFiles: res.removedFiles
              }
            }),
          dispose: () =>
            session.getTaskRuntime().disposeEffect().pipe(
              Effect.ignore,
              Effect.andThen(tbenchBinding.disposeEffect()),
              Effect.andThen(
                Effect.promise(() => dragoonEvalTracker.dispose()).pipe(Effect.ignore)
              ),
              Effect.andThen(
                Effect.sync(() => {
                  options.mcpUpstreamProxy?.revokeSessionTokens(ctx.sessionID)
                  options.mcpUpstreamProxy?.unregisterSessionResolver(ctx.sessionID)
                  ownedMcpManager?.disconnectAll()
                  flushTranscriptSync()
                  try {
                    session.disposeLsp()
                  } catch {
                    // Best-effort cleanup
                  }
                })
              )
            ),
          raw: session
        }
        return instance
      }),
    ...(!options.sessionFactory || options.fetchImpl !== undefined
      ? {
          generateSessionTitle: (ctx) =>
            Effect.tryPromise({
              try: async () => {
                const res = await generateSessionTitleWithPq4a({
                  prompt: ctx.prompt,
                  preferredProvider: ctx.provider,
                  preferredModel: ctx.model,
                  homeDir: options.homeDir ?? options.defaultSessionOptions?.homeDir,
                  mode: options.mode,
                  fetchImpl: options.fetchImpl
                })
                return res.title
              },
              catch: () => undefined
            }).pipe(Effect.orElseSucceed(() => undefined))
        }
      : {}),
    ...(!options.sessionFactory
      ? {
          listPersistedSessions: (directory?: string) =>
            Effect.sync((): ReadonlyArray<SessionSummaryInfo> => {
              if (!isTranscriptPersistenceEnabled(options)) {
                return []
              }
              const effectiveHomeDir = options.homeDir ?? options.defaultSessionOptions?.homeDir
              const saved = listSavedSessions({
                ...(directory ? { cwd: path.resolve(directory) } : {}),
                homeDir: effectiveHomeDir,
                sessionsDir: options.sessionsDir,
                limit: 100
              })
              return saved.map(
                (item): SessionSummaryInfo => {
                  const savedName =
                    item.sessionName && !isPlaceholderSessionTitle(item.sessionName)
                      ? item.sessionName
                      : undefined
                  return {
                    id: String(item.sessionId),
                    title: savedName ?? deriveFallbackSessionTitle(item.firstPrompt),
                    status: "idle",
                    cwd: item.cwd,
                    model: item.model,
                    provider: item.provider,
                    baseUrl: "",
                    permissionMode: "bypassPermissions",
                    createdAt: item.startedAt,
                    updatedAt: item.updatedAt,
                    turns: Math.max(0, Math.floor(item.turns)),
                    respawnCount: 0,
                    latestSeq: 0,
                    oldestBufferedSeq: 0,
                    bufferedEventCount: 0,
                    subscriberCount: 0,
                    totalInputTokens: Math.max(0, Math.floor(item.totalTokens)),
                    totalOutputTokens: 0,
                    pendingApprovals: []
                  }
                }
              )
            }).pipe(Effect.orElseSucceed((): ReadonlyArray<SessionSummaryInfo> => []))
        }
      : {})
  }
}
