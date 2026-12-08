// Firm reason: 6 (Approved apps/web strict TypeScript standalone desktop-host-bridge module: provider-turn, #14322).
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { randomBytes } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { asObj, isObj, type UnknownRecord } from "./bridge-types.ts"
import {
  getDesktopHostBaseProcessEnv,
  loadDesktopHostProviderTurnEnvConfig
} from "./providerTurnEnvConfig.ts"
import {
  DESKTOP_PROVIDER_TURN_COMMAND_PREFIX,
  buildSanitizedDesktopChildEnv,
  isRealPathAllowed,
  redactDesktopSecrets
} from "./constants-and-env.ts"
import { activeDesktopProviderTurns } from "./acp-runtimes.ts"
import { handleDesktopWorktreeRequest, type WorktreeOptions } from "./worktree.ts"
import {
  materializeWorktreeProjectContext,
  stripDesktopModelPrefix,
  type DesktopDefaultUpstreamOrigins,
  type DesktopProviderCredential,
  type DesktopUsageLimitInfo
} from "./provider-security-context.ts"
import {
  buildDesktopHarnessMcpGatewayConfig,
  buildDesktopProjectInstructions,
  createDesktopJsonRpcLineTransport,
  createDesktopLoopbackProviderServer,
  fetchDesktopShortLivedToken,
  killDesktopChildGracefully,
  resolveDesktopClaudePermissionArgs,
  safeDesktopUnlink,
  splitDesktopCodexAdditionalContext
} from "./provider-loopback.ts"
import {
  createDesktopAcpNormalizer,
  createDesktopClaudeNormalizer,
  createDesktopCodexNormalizer,
  createDesktopTerminalSettler,
  normalizeDesktopOaWorkerLine,
  type DesktopTurnEvent
} from "./provider-normalizers.ts"
import { wsCaptureGitCheckpointAtRoot } from "./workspace-git.ts"

export type DesktopProviderWorktreeOptions = WorktreeOptions

export interface DesktopProviderBridgeAuthOptions {
  readonly origin?: string | undefined
  readonly token?: string | undefined
  readonly cookie?: string | undefined
}

export interface DesktopResolvedCredentialLease {
  readonly provider?: string | undefined
  readonly credential?: DesktopProviderCredential | undefined
  readonly token?: string | undefined
  readonly expiresAtMs?: number | undefined
  readonly [key: string]: unknown
}

export type DesktopResolveCredentialFn = (req: {
  readonly providerAccountId: string
  readonly provider: string
  readonly forceRefresh: boolean
}) => Promise<DesktopResolvedCredentialLease> | DesktopResolvedCredentialLease

export type DesktopProviderTurnEvent = DesktopTurnEvent

export interface DesktopProviderTurnHandle {
  approve(req: UnknownRecord): Promise<void>
  steer(req: UnknownRecord): Promise<void>
  stop(req?: UnknownRecord): Promise<void>
}

export interface ExecuteDesktopProviderTurnOptions {
  readonly realRoots?: ReadonlyArray<string> | undefined
  readonly admittedWorktreeRoots?: ReadonlySet<string> | ReadonlyArray<string> | undefined
  readonly worktreeOpts?: DesktopProviderWorktreeOptions | undefined
  readonly onAdmitWorktree?: ((worktreeRealPath: string) => void) | undefined
  readonly onRevokeWorktree?: ((worktreeRealPath: string) => void) | undefined
  readonly bridgeOpts?: DesktopProviderBridgeAuthOptions | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly resolveCredential?: DesktopResolveCredentialFn | undefined
  readonly defaultUpstreamOrigins?: DesktopDefaultUpstreamOrigins | undefined
  readonly onEvent?: ((event: DesktopProviderTurnEvent) => void) | undefined
  readonly onUsageLimit?: ((limit: DesktopUsageLimitInfo) => Promise<void> | void) | undefined
  readonly tempRoot?: string | undefined
  readonly rpcTimeoutMs?: number | undefined
}

export type DesktopProviderTurnOutcome =
  | {
      readonly refused: true
      readonly refusalCode: string
      readonly error: string
    }
  | {
      readonly refused: false
      readonly status: "completed"
      readonly exitCode: number
      readonly signal: null
      readonly stdout: string
      readonly stderr: string
      readonly truncated: boolean
      readonly durationMs: number
    }

const providerTurnsMap = activeDesktopProviderTurns as unknown as Map<
  string,
  DesktopProviderTurnHandle
>

const extractExtraAdmittedRoots = (
  admittedWorktreeRoots: ReadonlySet<string> | ReadonlyArray<string> | undefined
): Array<string> => {
  if (!admittedWorktreeRoots) return []
  if (admittedWorktreeRoots instanceof Set) return Array.from(admittedWorktreeRoots)
  if (Array.isArray(admittedWorktreeRoots)) return Array.from(admittedWorktreeRoots)
  return []
}

export const executeDesktopProviderTurnCommand = async (
  command: string,
  {
    realRoots = [],
    admittedWorktreeRoots = undefined,
    worktreeOpts = undefined,
    onAdmitWorktree = undefined,
    onRevokeWorktree = undefined,
    bridgeOpts = undefined,
    fetchImpl = fetch,
    resolveCredential = undefined,
    defaultUpstreamOrigins = undefined,
    onEvent = undefined,
    onUsageLimit = undefined,
    tempRoot = undefined,
    rpcTimeoutMs = 30_000
  }: ExecuteDesktopProviderTurnOptions = {}
): Promise<DesktopProviderTurnOutcome | null> => {
  if (typeof command !== "string" || !command.startsWith(DESKTOP_PROVIDER_TURN_COMMAND_PREFIX)) {
    return null
  }
  const startedAt = Date.now()
  const rawJson = command.slice(DESKTOP_PROVIDER_TURN_COMMAND_PREFIX.length).trim()
  let rawPayload: unknown
  try {
    rawPayload = JSON.parse(rawJson)
  } catch {
    return {
      refused: false as const,
      status: "completed" as const,
      exitCode: 1,
      signal: null,
      stdout: `${JSON.stringify({ ok: false, code: "invalid_request", error: "Malformed JSON payload for __oa_provider_turn__." })}\n`,
      stderr: "",
      truncated: false,
      durationMs: Date.now() - startedAt
    }
  }

  const payload: UnknownRecord = isObj(rawPayload) ? rawPayload : {}
  const action = String(payload["action"] || "start").trim()
  const threadId = String(payload["threadId"] || payload["sessionId"] || "").trim()
  const turnId = String(payload["turnId"] || `trn_${randomBytes(8).toString("hex")}`).trim()

  if (action === "stop" || action === "approve" || action === "steer") {
    const active = providerTurnsMap.get(threadId)
    if (!active) {
      return {
        refused: false as const,
        status: "completed" as const,
        exitCode: 1,
        signal: null,
        stdout: `${JSON.stringify({ ok: false, code: "not_found", error: "No active local provider turn for this thread." })}\n`,
        stderr: "",
        truncated: false,
        durationMs: Date.now() - startedAt
      }
    }
    if (action === "stop") {
      await active.stop(payload)
    } else if (action === "approve") {
      await active.approve(payload)
    } else if (action === "steer") {
      await active.steer(payload)
    }
    return {
      refused: false as const,
      status: "completed" as const,
      exitCode: 0,
      signal: null,
      stdout: `${JSON.stringify({ ok: true, action, threadId })}\n`,
      stderr: "",
      truncated: false,
      durationMs: Date.now() - startedAt
    }
  }

  if (!threadId || !payload["task"]) {
    return {
      refused: false as const,
      status: "completed" as const,
      exitCode: 1,
      signal: null,
      stdout: `${JSON.stringify({ ok: false, code: "invalid_request", error: "threadId and task are required." })}\n`,
      stderr: "",
      truncated: false,
      durationMs: Date.now() - startedAt
    }
  }

  // 1. Resolve or provision isolated per-thread worktree (`~/.openagents/worktrees/<threadId>/<repoDir>`)
  let worktreePath = ""
  const rawRepo = payload["repo"]
  const rawRepoRoot = payload["repoRoot"]
  const requestedRepoSlug =
    (typeof rawRepo === "string" && rawRepo.trim()) ||
    (typeof rawRepoRoot === "string" && rawRepoRoot.trim()
      ? path.basename(rawRepoRoot.trim())
      : "")
  if (requestedRepoSlug) {
    const rawBranch = payload["branch"]
    const rawBranchName = payload["branchName"]
    const requestedBranch =
      (typeof rawBranch === "string" && rawBranch.trim()) ||
      (typeof rawBranchName === "string" && rawBranchName.trim()) ||
      `oa/${threadId}`
    const rawBaseRef = payload["baseRef"]
    const wtResRaw: unknown = await handleDesktopWorktreeRequest(
      {
        action: "ensure",
        threadId,
        repo: requestedRepoSlug,
        branch: requestedBranch,
        ...(typeof rawBaseRef === "string" && rawBaseRef
          ? { baseRef: rawBaseRef }
          : rawBaseRef
            ? { baseRef: String(rawBaseRef) }
            : {})
      },
      {
        realRoots: [...realRoots],
        ...(worktreeOpts !== undefined ? { worktreeOpts } : {}),
        ...(onAdmitWorktree !== undefined ? { onAdmitWorktree } : {}),
        ...(onRevokeWorktree !== undefined ? { onRevokeWorktree } : {})
      }
    )
    const wtRes = asObj(wtResRaw)
    if (wtRes["ok"] !== true || typeof wtRes["worktreePath"] !== "string" || !wtRes["worktreePath"]) {
      const wtCode = typeof wtRes["code"] === "string" && wtRes["code"] ? wtRes["code"] : "worktree_error"
      const wtError =
        typeof wtRes["error"] === "string" && wtRes["error"]
          ? wtRes["error"]
          : "Failed to create isolated worktree."
      return {
        refused: false as const,
        status: "completed" as const,
        exitCode: 1,
        signal: null,
        stdout: `${JSON.stringify({ ok: false, code: wtCode, error: wtError })}\n`,
        stderr: "",
        truncated: false,
        durationMs: Date.now() - startedAt
      }
    }
    worktreePath = wtRes["worktreePath"]
  } else if (typeof payload["cwd"] === "string" && payload["cwd"].length > 0) {
    const extraAdmitted = extractExtraAdmittedRoots(admittedWorktreeRoots)
    const effectiveCwdRoots = extraAdmitted.length > 0 ? [...realRoots, ...extraAdmitted] : realRoots
    const check = isRealPathAllowed(payload["cwd"], effectiveCwdRoots)
    if (!check.ok) {
      return {
        refused: true as const,
        refusalCode: "outside_workspace",
        error: "Requested cwd is outside admitted workspace roots."
      }
    }
    worktreePath = check.realTarget
  } else {
    return {
      refused: false as const,
      status: "completed" as const,
      exitCode: 1,
      signal: null,
      stdout: `${JSON.stringify({ ok: false, code: "invalid_request", error: "Either repoRoot or admitted cwd is required." })}\n`,
      stderr: "",
      truncated: false,
      durationMs: Date.now() - startedAt
    }
  }

  // 2. Materialize MEMORY.md and .library/ strictly inside the thread worktree
  let materialized: { root: string; written: Array<string> }
  try {
    const rawMemoryDoc = payload["memoryDoc"]
    const rawLibFiles = payload["libraryFiles"]
    materialized = materializeWorktreeProjectContext(worktreePath, {
      memoryDoc:
        typeof rawMemoryDoc === "string" ? rawMemoryDoc : rawMemoryDoc ? String(rawMemoryDoc) : "",
      libraryFiles: Array.isArray(rawLibFiles) ? rawLibFiles.filter(isObj) : []
    })
  } catch (err: unknown) {
    return {
      refused: false as const,
      status: "completed" as const,
      exitCode: 1,
      signal: null,
      stdout: `${JSON.stringify({ ok: false, code: "unsafe_context_path", error: err instanceof Error ? err.message : String(err) })}\n`,
      stderr: "",
      truncated: false,
      durationMs: Date.now() - startedAt
    }
  }

  const harness = String(payload["harness"] || "oa-worker")
  const provider = String(payload["provider"] || "openagents")
  const providerAccountId = String(payload["providerAccountId"] || "managed_openagents_default")
  const authKind = String(payload["authKind"] || "managed_credits")
  const rawModel = String(payload["model"] || "")
  const cleanModel = stripDesktopModelPrefix(rawModel)
  const permissionMode = String(
    payload["permissionMode"] || payload["mode"] || (payload["gated"] ? "default" : "bypass")
  )
  const gated = payload["gated"] === true
  const timeoutMs = Math.max(1000, Math.min(300_000, Number(payload["timeoutMs"]) || 120_000))
  const effectiveRpcTimeoutMs = Math.min(
    timeoutMs,
    Math.max(500, Number(payload["rpcTimeoutMs"]) || rpcTimeoutMs)
  )
  const instructions = buildDesktopProjectInstructions(payload)
  const tmpBase = tempRoot || os.tmpdir()

  // 3. Spin up on-demand strictly loopback-only (`127.0.0.1:0`) proxy/token-broker/MCP server
  const loopback = await createDesktopLoopbackProviderServer({
    origin: bridgeOpts?.origin || "",
    token: bridgeOpts?.token || "",
    cookie: bridgeOpts?.cookie || "",
    fetchImpl,
    ...(resolveCredential !== undefined ? { resolveCredential } : {}),
    ...(defaultUpstreamOrigins !== undefined ? { defaultUpstreamOrigins } : {}),
    ...(onUsageLimit !== undefined ? { onUsageLimit } : {})
  })
  loopback.bindAccount(providerAccountId, provider)

  const mcpCfg = buildDesktopHarnessMcpGatewayConfig({
    gatewayUrl: `${loopback.baseUrl}/local/gateway`,
    sessionSecret: loopback.gatewaySecret
  })

  const settler = createDesktopTerminalSettler()
  const collectedEvents: Array<DesktopProviderTurnEvent> = []
  const emitRaw = (events: ReadonlyArray<DesktopProviderTurnEvent>): void => {
    for (const ev of events) {
      collectedEvents.push(ev)
      try {
        onEvent?.(ev)
      } catch (err) {
        recordNonFatalError("desktop-provider-turn", err, "emitRaw.onEvent")
      }
    }
  }
  const terminalState: { onSettled: (() => void) | null } = { onSettled: null }
  const emit = (ev: DesktopProviderTurnEvent & Parameters<typeof settler.observe>[0]): void => {
    const wasSettled = settler.isSettled()
    emitRaw(settler.observe(ev) as ReadonlyArray<DesktopProviderTurnEvent>)
    if (!wasSettled && settler.isSettled()) {
      terminalState.onSettled?.()
    }
  }

  const envOverrides: Record<string, string | undefined> = {
    SSH_CONNECTION: "1",
    GIT_TERMINAL_PROMPT: "0",
    OA_SANDBOX_GATEWAY_URL: `${loopback.baseUrl}/local/gateway`,
    OA_SANDBOX_GATEWAY_SECRET: loopback.gatewaySecret
  }

  let binary = String(payload["binary"] || "").trim()
  const rawArgs = payload["args"]
  const prefixArgs: Array<string> = Array.isArray(rawArgs) ? rawArgs.map(String) : []
  const runtimeLaunch: UnknownRecord | null = isObj(payload["runtimeLaunch"])
    ? payload["runtimeLaunch"]
    : null
  const rawLaunchRuntimeId = runtimeLaunch?.["runtimeId"]
  const rawPayloadRuntimeId = payload["runtimeId"]
  const runtimeId =
    typeof rawLaunchRuntimeId === "string" && rawLaunchRuntimeId.trim().length > 0
      ? rawLaunchRuntimeId.trim()
      : typeof rawPayloadRuntimeId === "string" && rawPayloadRuntimeId.trim().length > 0
        ? rawPayloadRuntimeId.trim()
        : undefined
  const rawRegistryAgentId = runtimeLaunch?.["registryAgentId"]
  const registryAgentId =
    typeof rawRegistryAgentId === "string" && rawRegistryAgentId.trim().length > 0
      ? rawRegistryAgentId.trim()
      : undefined
  let effectiveSpawnCwd = worktreePath
  const rawLaunchCwd = runtimeLaunch?.["cwd"]
  if (typeof rawLaunchCwd === "string" && rawLaunchCwd.trim().length > 0) {
    const extraAdmitted = extractExtraAdmittedRoots(admittedWorktreeRoots)
    const effectiveCwdRoots =
      extraAdmitted.length > 0
        ? [...realRoots, ...extraAdmitted, worktreePath]
        : [...realRoots, worktreePath]
    const launchCwdCheck = isRealPathAllowed(rawLaunchCwd.trim(), effectiveCwdRoots)
    if (!launchCwdCheck.ok) {
      await loopback.close()
      return {
        refused: true as const,
        refusalCode: "outside_workspace",
        error: "Requested runtimeLaunch.cwd is outside admitted workspace roots."
      }
    }
    effectiveSpawnCwd = launchCwdCheck.realTarget
  }
  let spawnArgs: Array<string> = []
  let tempMcpConfigPath: string | null = null
  let tempCodexHomeDir: string | null = null
  let tempAuthFilePath: string | null = null

  const unlinkTempAuthJsonImmediately = (): void => {
    if (tempAuthFilePath) safeDesktopUnlink(tempAuthFilePath)
    tempAuthFilePath = null
  }
  const cleanupTempFiles = (): void => {
    if (tempMcpConfigPath) safeDesktopUnlink(tempMcpConfigPath)
    tempMcpConfigPath = null
    unlinkTempAuthJsonImmediately()
    if (tempCodexHomeDir) safeDesktopUnlink(tempCodexHomeDir)
    tempCodexHomeDir = null
  }

  const providerTurnEnv = loadDesktopHostProviderTurnEnvConfig()

  try {
    if (harness === "oa-worker") {
      binary = binary || providerTurnEnv.workerBin
      spawnArgs = [...prefixArgs]
      if (provider === "anthropic" || provider === "openai" || provider === "google") {
        envOverrides["OA_AGENT_BACKEND"] = "openrouter"
        envOverrides["OA_AGENT_BASE_URL"] = `${loopback.baseUrl}/local/providers/${provider}`
        envOverrides["OPENROUTER_API_KEY"] = loopback.providerProxySecret
      }
      envOverrides["OA_AGENT_PERMISSION_MODE"] = gated ? "default" : "bypass"
    } else if (harness === "claude-code") {
      binary = binary || providerTurnEnv.claudeBin
      const mcpPath = path.join(tmpBase, `oa-claude-mcp-${randomBytes(8).toString("hex")}.json`)
      fs.writeFileSync(mcpPath, JSON.stringify(mcpCfg.claudeMcpConfig, null, 2), { mode: 0o600 })
      tempMcpConfigPath = mcpPath
      spawnArgs = [
        ...prefixArgs,
        "--print",
        "--output-format",
        "stream-json",
        "--input-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--mcp-config",
        mcpPath,
        ...resolveDesktopClaudePermissionArgs(permissionMode, gated)
      ]
      if (cleanModel && cleanModel.toLowerCase() !== "default") {
        spawnArgs.push("--model", cleanModel)
      }
      if (instructions) {
        spawnArgs.push("--append-system-prompt", instructions)
      }
      const rawResumeId = payload["resumeSessionId"]
      const resumeId = typeof rawResumeId === "string" ? rawResumeId.trim() : ""
      if (resumeId) {
        spawnArgs.push("--resume", resumeId)
        if (payload["forkSession"] === true) spawnArgs.push("--fork-session")
      }
      if (authKind === "local_cli_discovered" && payload["localConfigDir"]) {
        envOverrides["CLAUDE_CONFIG_DIR"] = String(payload["localConfigDir"])
        envOverrides["ANTHROPIC_API_KEY"] = undefined
        envOverrides["ANTHROPIC_BASE_URL"] = undefined
      } else {
        envOverrides["ANTHROPIC_BASE_URL"] = `${loopback.baseUrl}/local/providers/anthropic`
        envOverrides["ANTHROPIC_API_KEY"] = loopback.providerProxySecret
      }
    } else if (harness === "codex-app-server") {
      binary = binary || providerTurnEnv.codexBin
      spawnArgs = prefixArgs.length > 0 ? [...prefixArgs] : ["app-server"]
      if (authKind === "local_cli_discovered" && payload["localConfigDir"]) {
        envOverrides["CODEX_HOME"] = String(payload["localConfigDir"])
        envOverrides["OPENAI_API_KEY"] = undefined
        envOverrides["OPENAI_BASE_URL"] = undefined
      } else if (authKind === "oauth_subscription") {
        const brokered = await fetchDesktopShortLivedToken({
          loopbackBaseUrl: loopback.baseUrl,
          providerTokenSecret: loopback.providerTokenSecret,
          forceRefresh: false,
          fetchImpl
        })
        const homeDir = fs.mkdtempSync(path.join(tmpBase, "oa-codex-home-"))
        fs.chmodSync(homeDir, 0o700)
        tempCodexHomeDir = homeDir
        const authJsonPath = path.join(homeDir, "auth.json")
        fs.writeFileSync(
          authJsonPath,
          JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: brokered.token } }),
          { mode: 0o600 }
        )
        tempAuthFilePath = authJsonPath
        envOverrides["CODEX_HOME"] = homeDir
        envOverrides["OPENAI_API_KEY"] = undefined
      } else {
        envOverrides["OPENAI_BASE_URL"] = `${loopback.baseUrl}/local/providers/openai`
        envOverrides["OPENAI_API_KEY"] = loopback.providerProxySecret
      }
    } else {
      const rawLaunchCmd = runtimeLaunch?.["command"]
      const launchCommand =
        typeof rawLaunchCmd === "string" && rawLaunchCmd.trim().length > 0
          ? rawLaunchCmd.trim()
          : ""
      const rawLaunchArgs = runtimeLaunch?.["args"]
      const launchArgs: Array<string> | null = Array.isArray(rawLaunchArgs)
        ? rawLaunchArgs.map(String)
        : null
      binary =
        launchCommand ||
        binary ||
        (harness === "gemini-acp"
          ? providerTurnEnv.geminiBin
          : harness === "antigravity-acp"
            ? providerTurnEnv.antigravityBin
            : providerTurnEnv.acpBin)
      spawnArgs =
        launchArgs !== null
          ? [...launchArgs]
          : prefixArgs.length > 0
            ? [...prefixArgs]
            : harness === "gemini-acp"
              ? ["--experimental-acp"]
              : harness === "antigravity-acp"
                ? ["acp"]
                : []
      if (harness !== "acp") {
        if (authKind === "local_cli_discovered" && payload["localConfigDir"]) {
          envOverrides["GEMINI_HOME"] = String(payload["localConfigDir"])
        } else {
          envOverrides["GOOGLE_GEMINI_BASE_URL"] = `${loopback.baseUrl}/local/providers/google`
          envOverrides["GEMINI_API_KEY"] = loopback.providerProxySecret
        }
      }
      const rawLaunchEnv = runtimeLaunch?.["env"]
      if (isObj(rawLaunchEnv)) {
        for (const [k, v] of Object.entries(rawLaunchEnv)) {
          if (typeof k === "string" && k.trim().length > 0 && v !== undefined && v !== null) {
            envOverrides[k] = String(v)
          }
        }
      }
    }

    const childEnv = buildSanitizedDesktopChildEnv(getDesktopHostBaseProcessEnv(), envOverrides, {
      stripGoogleAppCredentials: true
    })

    await new Promise<void>((resolve) => {
      let finished = false
      let timer: ReturnType<typeof setTimeout> | null = null
      let postSettleTimer: ReturnType<typeof setTimeout> | null = null
      let turnHandle: DesktopProviderTurnHandle | null = null
      const finish = (): void => {
        if (finished) return
        finished = true
        if (timer) clearTimeout(timer)
        if (postSettleTimer) clearTimeout(postSettleTimer)
        if (turnHandle && providerTurnsMap.get(threadId) === turnHandle) {
          providerTurnsMap.delete(threadId)
        }
        cleanupTempFiles()
        resolve()
      }

      if (!binary) {
        emitRaw(
          settler.settleOnAbort(
            "failed",
            `No executable configured for harness "${harness}".`
          ) as ReadonlyArray<DesktopProviderTurnEvent>
        )
        finish()
        return
      }

      let child: ChildProcessWithoutNullStreams
      try {
        child = spawn(binary, spawnArgs, {
          cwd: effectiveSpawnCwd,
          stdio: ["pipe", "pipe", "pipe"],
          env: childEnv
        })
      } catch (err: unknown) {
        emitRaw(
          settler.settleOnAbort(
            "failed",
            `Failed to spawn ${harness} (${binary}): ${err instanceof Error ? err.message : String(err)}`
          ) as ReadonlyArray<DesktopProviderTurnEvent>
        )
        finish()
        return
      }

      let stderrTail = ""
      let userStopped = false
      const rpcHolder: { current: ReturnType<typeof createDesktopJsonRpcLineTransport> | null } = {
        current: null
      }

      child.stderr.setEncoding("utf8")
      child.stderr.on("data", (c: string | Buffer) => {
        stderrTail = (stderrTail + String(c)).slice(-4096)
      })

      timer = setTimeout(() => {
        userStopped = true
        emitRaw(
          settler.settleOnAbort(
            "failed",
            `Local ${harness} turn timed out after ${timeoutMs}ms.`
          ) as ReadonlyArray<DesktopProviderTurnEvent>
        )
        rpcHolder.current?.failAllPending(`Local ${harness} turn timed out after ${timeoutMs}ms.`)
        killDesktopChildGracefully(child)
        finish()
      }, timeoutMs)
      if (typeof timer.unref === "function") timer.unref()

      terminalState.onSettled = () => {
        if (harness === "oa-worker") {
          try {
            if (!child.stdin.destroyed && child.stdin.writable) {
              child.stdin.write(`${JSON.stringify({ stop: true })}\n`, "utf8")
              child.stdin.end()
            }
          } catch (err) {
            recordNonFatalError("desktop-provider-turn", err, "onSettled.oaWorkerStop")
          }
          postSettleTimer = setTimeout(() => killDesktopChildGracefully(child), 500)
          if (typeof postSettleTimer.unref === "function") postSettleTimer.unref()
        } else if (harness === "claude-code") {
          try {
            if (!child.stdin.destroyed && child.stdin.writable) child.stdin.end()
          } catch (err) {
            recordNonFatalError("desktop-provider-turn", err, "onSettled.claudeStdinEnd")
          }
        } else {
          // Long-lived JSON-RPC servers (`codex-app-server`, `*acp*`) exit cleanly when stdin ends / SIGINT
          try {
            if (!child.stdin.destroyed && child.stdin.writable) child.stdin.end()
          } catch (err) {
            recordNonFatalError("desktop-provider-turn", err, "onSettled.rpcStdinEnd")
          }
          killDesktopChildGracefully(child)
        }
      }

      if (harness === "oa-worker" || harness === "claude-code") {
        const claudeNormalizer =
          harness === "claude-code"
            ? createDesktopClaudeNormalizer({
                provider: provider === "openagents" ? "anthropic" : provider,
                providerAccountId
              })
            : null

        let stdoutBuf = ""
        const processStdoutLine = (rawLine: string): void => {
          const line = String(rawLine || "").trim()
          if (!line.startsWith("{")) return
          if (harness === "oa-worker") {
            for (const ev of normalizeDesktopOaWorkerLine(line, { provider, providerAccountId })) {
              emit(ev as DesktopProviderTurnEvent & Parameters<typeof settler.observe>[0])
            }
          } else if (claudeNormalizer) {
            try {
              const parsed: unknown = JSON.parse(line)
              for (const ev of claudeNormalizer.push(parsed)) {
                emit(ev as DesktopProviderTurnEvent & Parameters<typeof settler.observe>[0])
              }
            } catch (err) {
              recordNonFatalError("desktop-provider-turn", err, "claudeStdout.parseJson")
            }
          }
        }
        const flushStdoutBuf = (): void => {
          if (!stdoutBuf) return
          const rem = stdoutBuf
          stdoutBuf = ""
          for (const part of rem.split("\n")) processStdoutLine(part)
        }

        child.stdout.setEncoding("utf8")
        child.stdout.on("data", (c: string | Buffer) => {
          stdoutBuf += String(c)
          let nl = stdoutBuf.indexOf("\n")
          while (nl !== -1) {
            const line = stdoutBuf.slice(0, nl)
            stdoutBuf = stdoutBuf.slice(nl + 1)
            processStdoutLine(line)
            nl = stdoutBuf.indexOf("\n")
          }
        })
        child.stdout.on("end", flushStdoutBuf)

        turnHandle = {
          async approve(req: UnknownRecord) {
            const ticket = Number(req["ticket"]) || 0
            const answer = req["answer"] === true
            emit({
              kind: "approval",
              approvalStatus: answer ? "approved" : "denied",
              ticket,
              text: String(req["why"] || ""),
              createdAtMs: Date.now()
            })
            if (child.stdin.destroyed || !child.stdin.writable) return
            if (harness === "oa-worker") {
              child.stdin.write(
                `${JSON.stringify({
                  answer,
                  ticket,
                  ...(req["why"] ? { why: String(req["why"]) } : {}),
                  ...(req["option"] ? { option: String(req["option"]) } : {})
                })}\n`,
                "utf8"
              )
            } else {
              const requestId =
                claudeNormalizer?.resolveControlRequestId(ticket) || `ticket-${ticket}`
              child.stdin.write(
                `${JSON.stringify({
                  type: "control_response",
                  response: {
                    subtype: "success",
                    request_id: requestId,
                    response: answer
                      ? {
                          behavior: "allow",
                          ...(req["option"] ? { option: String(req["option"]) } : {})
                        }
                      : { behavior: "deny", message: String(req["why"] || "Denied by user") }
                  }
                })}\n`,
                "utf8"
              )
            }
          },
          async steer(req: UnknownRecord) {
            if (child.stdin.destroyed || !child.stdin.writable) return
            if (harness === "oa-worker") {
              const turnNum = Number(req["turn"]) || 0
              child.stdin.write(
                `${JSON.stringify({
                  steer: String(req["steer"] || ""),
                  id: String(req["id"] || "steer"),
                  ...(turnNum > 0 ? { turn: turnNum } : {})
                })}\n`,
                "utf8"
              )
            } else {
              child.stdin.write(
                `${JSON.stringify({
                  type: "user",
                  message: { role: "user", content: String(req["steer"] || "") }
                })}\n`,
                "utf8"
              )
            }
          },
          async stop(req?: UnknownRecord) {
            userStopped = true
            if (harness === "oa-worker" && !child.stdin.destroyed && child.stdin.writable) {
              try {
                child.stdin.write(
                  `${JSON.stringify(req?.["interrupt"] === true ? { interrupt: true, resubmit: req?.["resubmit"] === true } : { stop: true })}\n`,
                  "utf8"
                )
              } catch (err) {
                recordNonFatalError("desktop-provider-turn", err, "stop.oaWorkerStdinWrite")
              }
            }
            emitRaw(
              settler.settleOnAbort("stopped", "") as ReadonlyArray<DesktopProviderTurnEvent>
            )
            try {
              if (!child.stdin.destroyed && child.stdin.writable) child.stdin.end()
            } catch (err) {
              recordNonFatalError("desktop-provider-turn", err, "stop.stdinEnd")
            }
            killDesktopChildGracefully(child)
          }
        }
        providerTurnsMap.set(threadId, turnHandle)

        child.on("error", (err: Error) => {
          emitRaw(
            settler.settleOnAbort(
              "failed",
              `Failed to spawn ${harness} (${binary}): ${err.message}`
            ) as ReadonlyArray<DesktopProviderTurnEvent>
          )
          finish()
        })

        child.on("close", (code: number | null, signal: NodeJS.Signals | null) => {
          flushStdoutBuf()
          if (!settler.isSettled()) {
            const reason = userStopped ? "stopped" : code === 0 ? "process_exit" : "failed"
            emitRaw(
              settler.settleOnAbort(
                reason,
                userStopped
                  ? ""
                  : stderrTail.trim() ||
                      `${harness} exited unexpectedly (code=${String(code)}, signal=${String(signal)})`
              ) as ReadonlyArray<DesktopProviderTurnEvent>
            )
          }
          finish()
        })

        // Deliver initial turn input — KEEP STDIN OPEN for live approve/steer/stop!
        if (!child.stdin.destroyed && child.stdin.writable) {
          if (harness === "oa-worker") {
            if (instructions) {
              child.stdin.write(`${JSON.stringify({ pinned: instructions })}\n`, "utf8")
            }
            const prefixedModel =
              rawModel &&
              !rawModel.includes("/") &&
              (provider === "anthropic" || provider === "openai" || provider === "google")
                ? `${provider}/${rawModel}`
                : rawModel
            child.stdin.write(
              `${JSON.stringify({
                task: String(payload["task"]),
                session: threadId,
                cwd: worktreePath,
                ...(gated ? { gated: true } : {}),
                ...(prefixedModel ? { model: prefixedModel } : {}),
                ...(payload["effort"] ? { effort: String(payload["effort"]) } : {})
              })}\n`,
              "utf8"
            )
          } else {
            child.stdin.write(
              `${JSON.stringify({
                type: "user",
                message: { role: "user", content: String(payload["task"]) }
              })}\n`,
              "utf8"
            )
          }
        }
        return
      }

      if (harness === "codex-app-server") {
        const codexNormalizer = createDesktopCodexNormalizer({
          provider: provider === "openagents" ? "openai" : provider,
          providerAccountId
        })
        let activeThreadId = ""
        let activeTurnId = ""
        let turnStarted = false
        let pendingStopBeforeTurnStart = false

        const codexRpc = createDesktopJsonRpcLineTransport(
          child,
          (msg: UnknownRecord) => {
            const method = typeof msg["method"] === "string" ? msg["method"] : ""
            const rawRpcId = msg["id"]
            const rpcId =
              typeof rawRpcId === "string" || typeof rawRpcId === "number" ? rawRpcId : undefined

            if (method === "account/chatgptAuthTokens/refresh" && rpcId !== undefined) {
              void fetchDesktopShortLivedToken({
                loopbackBaseUrl: loopback.baseUrl,
                providerTokenSecret: loopback.providerTokenSecret,
                forceRefresh: true,
                fetchImpl
              })
                .then((refreshed) => {
                  codexRpc.sendResponse(rpcId, {
                    access_token: refreshed.token,
                    token_type: "Bearer",
                    ...(refreshed.expiresAtMs !== undefined
                      ? { expires_at_ms: refreshed.expiresAtMs }
                      : {})
                  })
                })
                .catch((err: unknown) => {
                  codexRpc.sendErrorResponse(
                    rpcId,
                    -32000,
                    redactDesktopSecrets(err instanceof Error ? err.message : String(err))
                  )
                })
              return
            }

            if (method === "turn/started") {
              turnStarted = true
              const msgParams = asObj(msg["params"])
              const tId = typeof msgParams["turnId"] === "string" ? msgParams["turnId"] : ""
              if (tId) activeTurnId = tId
              if (pendingStopBeforeTurnStart && activeThreadId) {
                pendingStopBeforeTurnStart = false
                codexRpc.sendNotification("turn/interrupt", {
                  threadId: activeThreadId,
                  turnId: activeTurnId
                })
              }
            }

            for (const ev of codexNormalizer.push(msg)) {
              emit(ev as DesktopProviderTurnEvent & Parameters<typeof settler.observe>[0])
            }
          },
          effectiveRpcTimeoutMs
        )
        rpcHolder.current = codexRpc

        // Register BEFORE handshake so early stop() during initialize/thread/start is observed!
        turnHandle = {
          async approve(req: UnknownRecord) {
            const ticket = Number(req["ticket"]) || 0
            const answer = req["answer"] === true
            const pending = codexNormalizer.resolveApprovalRequest(ticket)
            emit({
              kind: "approval",
              approvalStatus: answer ? "approved" : "denied",
              ticket,
              text: String(req["why"] || ""),
              createdAtMs: Date.now()
            })
            if (!pending) return
            if (pending.method === "item/tool/requestUserInput") {
              codexRpc.sendResponse(pending.rpcId, {
                answer: req["option"] ?? req["why"] ?? (answer ? "yes" : "no"),
                approved: answer
              })
              return
            }
            const decision = answer
              ? req["option"] === "allow_session" || req["option"] === "acceptForSession"
                ? "acceptForSession"
                : "accept"
              : req["option"] === "cancel"
                ? "cancel"
                : "decline"
            codexRpc.sendResponse(pending.rpcId, { decision })
          },
          async steer(req: UnknownRecord) {
            if (!activeThreadId) return
            await codexRpc.sendRequest("turn/steer", {
              threadId: activeThreadId,
              turnId: activeTurnId,
              input: [{ type: "text", text: String(req["steer"] || "") }]
            })
          },
          async stop() {
            userStopped = true
            if (activeThreadId && turnStarted) {
              codexRpc.sendNotification("turn/interrupt", {
                threadId: activeThreadId,
                turnId: activeTurnId
              })
            } else {
              pendingStopBeforeTurnStart = true
            }
            emitRaw(
              settler.settleOnAbort("stopped", "") as ReadonlyArray<DesktopProviderTurnEvent>
            )
            killDesktopChildGracefully(child)
          }
        }
        providerTurnsMap.set(threadId, turnHandle)

        child.on("error", (err: Error) => {
          codexRpc.failAllPending(`Failed to spawn codex-app-server: ${err.message}`)
          emitRaw(
            settler.settleOnAbort(
              "failed",
              `Failed to spawn codex-app-server (${binary}): ${err.message}`
            ) as ReadonlyArray<DesktopProviderTurnEvent>
          )
          finish()
        })

        child.on("close", (code: number | null, signal: NodeJS.Signals | null) => {
          codexRpc.flushBuffer()
          codexRpc.failAllPending(`Codex exited (code=${String(code)}, signal=${String(signal)})`)
          if (!settler.isSettled()) {
            const reason = userStopped ? "stopped" : code === 0 ? "process_exit" : "failed"
            emitRaw(
              settler.settleOnAbort(
                reason,
                userStopped
                  ? ""
                  : stderrTail.trim() ||
                      `Codex app-server exited unexpectedly (code=${String(code)}, signal=${String(signal)})`
              ) as ReadonlyArray<DesktopProviderTurnEvent>
            )
          }
          finish()
        })

        void (async () => {
          try {
            try {
              await codexRpc.sendRequest("initialize", {
                clientInfo: { name: "openagents", version: "1.0.0" }
              })
              codexRpc.sendNotification("initialized", {})
            } catch (err: unknown) {
              killDesktopChildGracefully(child)
              throw err
            } finally {
              // Immediately unlink ephemeral 0600 auth.json right after initialize!
              unlinkTempAuthJsonImmediately()
            }
            if (userStopped || settler.isSettled()) return

            const approvalPolicy =
              !gated && permissionMode === "bypass"
                ? "never"
                : permissionMode === "auto"
                  ? "on-failure"
                  : "on-request"
            const threadRes: unknown = await codexRpc.sendRequest("thread/start", {
              cwd: worktreePath,
              ...(cleanModel && cleanModel.toLowerCase() !== "default"
                ? { model: cleanModel }
                : {}),
              approvalPolicy,
              mcp_servers: mcpCfg.codexMcpServers
            })
            const threadResObj = asObj(asObj(threadRes)["result"])
            const nestedThreadObj = asObj(threadResObj["thread"])
            activeThreadId =
              (typeof threadResObj["threadId"] === "string" && threadResObj["threadId"]) ||
              (typeof nestedThreadObj["id"] === "string" && nestedThreadObj["id"]) ||
              threadId
            if (userStopped || settler.isSettled()) return

            const additionalContext = splitDesktopCodexAdditionalContext(instructions, 4000)
            const turnRes: unknown = await codexRpc.sendRequest("turn/start", {
              threadId: activeThreadId,
              input: [{ type: "text", text: String(payload["task"]) }],
              ...(cleanModel && cleanModel.toLowerCase() !== "default"
                ? { model: cleanModel }
                : {}),
              ...(payload["effort"] ? { reasoningEffort: String(payload["effort"]) } : {}),
              ...(Object.keys(additionalContext).length > 0 ? { additionalContext } : {})
            })
            const turnResObj = asObj(asObj(turnRes)["result"])
            const nestedTurnObj = asObj(turnResObj["turn"])
            activeTurnId =
              (typeof turnResObj["turnId"] === "string" && turnResObj["turnId"]) ||
              (typeof nestedTurnObj["id"] === "string" && nestedTurnObj["id"]) ||
              turnId
            if ((userStopped || pendingStopBeforeTurnStart) && turnStarted && activeThreadId) {
              pendingStopBeforeTurnStart = false
              codexRpc.sendNotification("turn/interrupt", {
                threadId: activeThreadId,
                turnId: activeTurnId
              })
            }
          } catch (err: unknown) {
            if (!settler.isSettled()) {
              emitRaw(
                settler.settleOnAbort(
                  userStopped ? "stopped" : "failed",
                  userStopped ? "" : err instanceof Error ? err.message : String(err)
                ) as ReadonlyArray<DesktopProviderTurnEvent>
              )
            }
            killDesktopChildGracefully(child)
          }
        })()
        return
      }

      // ACP harnesses (`gemini-acp`, `antigravity-acp`, strict generic `acp`)
      const acpNormalizer = createDesktopAcpNormalizer(harness, {
        provider: harness === "acp" ? "unknown" : provider === "openagents" ? "google" : provider,
        providerAccountId
      })
      let acpSessionId = ""
      let supportsAntigravitySystemAppend = false
      let sentInitialContext = false

      const acpRpc = createDesktopJsonRpcLineTransport(
        child,
        (msg: UnknownRecord) => {
          for (const ev of acpNormalizer.push(msg)) {
            emit(ev as DesktopProviderTurnEvent & Parameters<typeof settler.observe>[0])
          }
        },
        effectiveRpcTimeoutMs
      )
      rpcHolder.current = acpRpc

      turnHandle = {
        async approve(req: UnknownRecord) {
          const ticket = Number(req["ticket"]) || 0
          const answer = req["answer"] === true
          const pending = acpNormalizer.resolvePermissionRequest(ticket)
          emit({
            kind: "approval",
            approvalStatus: answer ? "approved" : "denied",
            ticket,
            text: String(req["why"] || ""),
            createdAtMs: Date.now()
          })
          if (!pending) return
          const optsList: ReadonlyArray<{ readonly optionId: string; readonly kind: string }> =
            pending.options
          if (!answer) {
            const rejectOpt = optsList.find(
              (o) =>
                (Boolean(req["option"]) && o.optionId === String(req["option"])) ||
                o.kind === "reject_once" ||
                o.kind === "reject_always"
            )
            if (rejectOpt) {
              acpRpc.sendResponse(pending.rpcId, {
                outcome: { outcome: "selected", optionId: rejectOpt.optionId }
              })
            } else {
              acpRpc.sendResponse(pending.rpcId, { outcome: { outcome: "cancelled" } })
            }
            return
          }
          const chosen =
            (req["option"]
              ? optsList.find((o) => o.optionId === String(req["option"]))
              : undefined) ||
            optsList.find((o) => o.kind === "allow_once" || o.kind === "allow_always") ||
            optsList[0]
          if (chosen) {
            acpRpc.sendResponse(pending.rpcId, {
              outcome: { outcome: "selected", optionId: chosen.optionId }
            })
          } else {
            acpRpc.sendResponse(pending.rpcId, { outcome: { outcome: "cancelled" } })
          }
        },
        async steer(req: UnknownRecord) {
          if (harness !== "antigravity-acp" || !acpSessionId) return
          await acpRpc.sendRequest("session/prompt", {
            sessionId: acpSessionId,
            prompt: [{ type: "text", text: String(req["steer"] || "") }]
          })
        },
        async stop() {
          userStopped = true
          if (acpSessionId) {
            acpRpc.sendNotification("session/cancel", { sessionId: acpSessionId })
          }
          emitRaw(settler.settleOnAbort("stopped", "") as ReadonlyArray<DesktopProviderTurnEvent>)
          killDesktopChildGracefully(child)
        }
      }
      providerTurnsMap.set(threadId, turnHandle)

      child.on("error", (err: Error) => {
        acpRpc.failAllPending(`Failed to spawn ${harness}: ${err.message}`)
        emitRaw(
          settler.settleOnAbort(
            "failed",
            `Failed to spawn ${harness} (${binary}): ${err.message}`
          ) as ReadonlyArray<DesktopProviderTurnEvent>
        )
        finish()
      })

      child.on("close", (code: number | null, signal: NodeJS.Signals | null) => {
        acpRpc.flushBuffer()
        acpRpc.failAllPending(`ACP process exited (code=${String(code)}, signal=${String(signal)})`)
        if (!settler.isSettled()) {
          const reason = userStopped ? "stopped" : code === 0 ? "process_exit" : "failed"
          emitRaw(
            settler.settleOnAbort(
              reason,
              userStopped
                ? ""
                : stderrTail.trim() ||
                    `ACP process (${harness}) exited unexpectedly (code=${String(code)}, signal=${String(signal)})`
            ) as ReadonlyArray<DesktopProviderTurnEvent>
          )
        }
        finish()
      })

      void (async () => {
        try {
          const initRes: unknown = await acpRpc.sendRequest("initialize", {
            protocolVersion: 1,
            clientCapabilities: {}
          })
          // Strict ACP purity: vendor extension check ONLY for `antigravity-acp`, NEVER generic `acp`!
          if (harness === "antigravity-acp") {
            const initResObj = asObj(asObj(initRes)["result"])
            const agentCaps = asObj(initResObj["agentCapabilities"])
            const meta = asObj(agentCaps["_meta"])
            const agMeta = asObj(meta["antigravity"])
            const sysPromptMeta = asObj(agMeta["systemPrompt"])
            supportsAntigravitySystemAppend = sysPromptMeta["append"] === true
          } else {
            supportsAntigravitySystemAppend = false
          }
          if (userStopped || settler.isSettled()) return

          const sessionNewParams: Record<string, unknown> = {
            cwd: worktreePath,
            mcpServers: mcpCfg.acpMcpServers
          }
          if (harness === "antigravity-acp" && supportsAntigravitySystemAppend && instructions) {
            sessionNewParams["_meta"] = {
              antigravity: { systemPrompt: { append: instructions } }
            }
            sentInitialContext = true
          }
          const sessionRes: unknown = await acpRpc.sendRequest("session/new", sessionNewParams)
          const sessionResObj = asObj(asObj(sessionRes)["result"])
          acpSessionId =
            (typeof sessionResObj["sessionId"] === "string" && sessionResObj["sessionId"]) ||
            threadId
          if (userStopped || settler.isSettled()) return

          const promptText =
            !sentInitialContext && instructions
              ? `${instructions}\n\n---\n\n${String(payload["task"])}`
              : String(payload["task"])
          sentInitialContext = true
          const promptRes: unknown = await acpRpc.sendRequest("session/prompt", {
            sessionId: acpSessionId,
            prompt: [{ type: "text", text: promptText }]
          })
          for (const ev of acpNormalizer.push(promptRes)) {
            emit(ev as DesktopProviderTurnEvent & Parameters<typeof settler.observe>[0])
          }
        } catch (err: unknown) {
          if (!settler.isSettled()) {
            emitRaw(
              settler.settleOnAbort(
                userStopped ? "stopped" : "failed",
                userStopped ? "" : err instanceof Error ? err.message : String(err)
              ) as ReadonlyArray<DesktopProviderTurnEvent>
            )
          }
          killDesktopChildGracefully(child)
        }
      })()
    })
  } catch (err: unknown) {
    cleanupTempFiles()
    if (!settler.isSettled()) {
      emitRaw(
        settler.settleOnAbort(
          "failed",
          err instanceof Error ? err.message : String(err)
        ) as ReadonlyArray<DesktopProviderTurnEvent>
      )
    }
  } finally {
    cleanupTempFiles()
    await loopback.close()
  }

  // Capture per-turn hidden Git ref checkpoint asynchronously (best-effort) after local turn ends.
  let checkpointRef: string | undefined
  let gitCheckpoint:
    | {
        readonly ref: string
        readonly baselineRef?: string
        readonly capturedAtMs: number
        readonly status: "ready"
        readonly source: "desktop_host"
        readonly repos: ReadonlyArray<unknown>
      }
    | undefined
  if (worktreePath && threadId && turnId) {
    try {
      const cap: unknown = await wsCaptureGitCheckpointAtRoot(worktreePath, {
        threadId,
        turnId,
        isBaseline: false
      })
      const capObj = asObj(cap)
      const capData = asObj(capObj["data"])
      if (
        capObj["ok"] === true &&
        capData["status"] === "ready" &&
        typeof capData["ref"] === "string"
      ) {
        checkpointRef = capData["ref"]
        gitCheckpoint = {
          ref: capData["ref"],
          ...(typeof capData["baselineRef"] === "string" && capData["baselineRef"]
            ? { baselineRef: capData["baselineRef"] }
            : {}),
          capturedAtMs:
            typeof capData["capturedAtMs"] === "number" ? capData["capturedAtMs"] : Date.now(),
          status: "ready" as const,
          source: "desktop_host" as const,
          repos: Array.isArray(capData["repos"]) ? capData["repos"] : []
        }
      }
    } catch (err) {
      recordNonFatalError("desktop-provider-turn", err, "captureCheckpoint")
    }
  }

  const response = {
    ok: true as const,
    threadId,
    turnId,
    harness,
    provider,
    ...(runtimeId ? { runtimeId } : {}),
    ...(registryAgentId ? { registryAgentId } : {}),
    worktreePath: effectiveSpawnCwd,
    ...(checkpointRef ? { checkpointRef } : {}),
    ...(gitCheckpoint ? { gitCheckpoint } : {}),
    materializedFiles: materialized.written,
    events: collectedEvents
  }
  return {
    refused: false as const,
    status: "completed" as const,
    exitCode: 0,
    signal: null,
    stdout: `${JSON.stringify(response)}\n`,
    stderr: "",
    truncated: false,
    durationMs: Date.now() - startedAt
  }
}
