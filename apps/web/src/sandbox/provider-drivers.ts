/**
 * Phase B Pluggable Native Harness Drivers for Cloud Run Sandbox & Local Bridge (#28).
 *
 * Implements uniform `SandboxDriverHandle` runtimes for:
 *   - `claude-code` (`claude --print --output-format stream-json ...`)
 *   - `codex-app-server` (`codex app-server` JSON-RPC 2.0 over stdio)
 *   - `gemini-acp` (`gemini --experimental-acp` ACP JSON-RPC 2.0 over stdio)
 *   - `antigravity-acp` (`agy acp` ACP JSON-RPC 2.0 over stdio)
 *   - `acp` (strict spec-compliant generic ACP driver — zero vendor branches)
 *
 * Strictly zero external dependencies (Node built-ins + zero-dep `src/shared/*`)
 * so it runs inside `Dockerfile.sandbox` under `node --experimental-strip-types`.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { randomBytes } from "node:crypto"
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
  createClaudeStreamNormalizer,
  createCodexAppServerNormalizer,
  createTurnLifecycleSettler,
  getProviderCapabilities,
  splitCodexAdditionalContext,
  stripProviderModelPrefix,
  type AcpHarnessFlavor,
  type CanonicalCloudEventInput,
  type ProviderCapabilities,
  type ProviderHarness,
  type ProviderPermissionMode,
  type TurnLifecycleSettler
} from "@openagentsinc/shared/provider-adapter-core.ts"
import { buildSanitizedChildEnv, redactProviderSecrets } from "@openagentsinc/shared/provider-security.ts"

export type NativeProviderHarness = Exclude<ProviderHarness, "oa-worker">

/**
 * Per-runtime multi-instance ACP launch configuration (#44 / ACP-3).
 * Allows multiple distinct ACP agents (e.g. `grok-build`, `devin`, `muse-code`,
 * `hermes -p research`, `hermes -p ops`, `openclaw`) to run concurrently inside
 * the same sandbox process without colliding on a global `OA_ACP_BIN` env var.
 */
export interface AcpRuntimeLaunchSpec {
  readonly runtimeId?: string | undefined
  readonly registryAgentId?: string | undefined
  readonly command: string
  readonly args?: ReadonlyArray<string> | undefined
  readonly cwd?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}

export interface SandboxDriverStartTurnInput {
  readonly sessionId: string
  readonly turnId: string
  readonly task: string
  readonly cwd: string
  readonly model: string
  readonly effort?: string | undefined
  readonly permissionMode: ProviderPermissionMode
  readonly gated: boolean
  readonly pinnedContext?: string | undefined
  readonly memoryDoc?: string | undefined
  readonly recall?: ReadonlyArray<{ readonly task: string; readonly reply: string }> | undefined
  readonly provider: "anthropic" | "openai" | "google" | "openagents"
  readonly providerAccountId?: string | undefined
  readonly authKind?:
    | "oauth_subscription"
    | "api_key"
    | "setup_token"
    | "vertex_adc"
    | "local_cli_discovered"
    | "managed_credits"
    | undefined
  readonly loopbackBaseUrl: string
  readonly providerProxySecret: string
  readonly providerTokenSecret: string
  readonly desktopAuthFile?: string | undefined
  readonly mcpGatewayUrl: string
  readonly mcpGatewaySecret: string
  readonly localConfigDir?: string | undefined
  readonly resumeSessionId?: string | undefined
  readonly forkSession?: boolean | undefined
  readonly runtimeLaunch?: AcpRuntimeLaunchSpec | undefined
  readonly uid?: number | undefined
  readonly gid?: number | undefined
  readonly isolationEnv?: Readonly<Record<string, string>> | undefined
}

export interface SandboxDriverApproveInput {
  readonly ticket: number
  readonly answer: boolean
  readonly option?: string | undefined
  readonly why?: string | undefined
}

export interface SandboxDriverSteerInput {
  readonly id: string
  readonly steer: string
  readonly turn: number
}

export interface SandboxDriverHandle {
  readonly harness: NativeProviderHarness
  readonly runtimeId?: string | undefined
  readonly capabilities: ProviderCapabilities
  readonly sendTurn: (input: SandboxDriverStartTurnInput) => Promise<void>
  readonly approve: (req: SandboxDriverApproveInput) => Promise<void>
  readonly steer: (req: SandboxDriverSteerInput) => Promise<void>
  readonly stop: (req?: { readonly interrupt?: boolean | undefined }) => Promise<void>
  readonly forkThread?: (opts?: { readonly threadId?: string | undefined }) => Promise<{ readonly threadId: string }>
  readonly rollbackThread?: (opts: { readonly turnId?: string | undefined; readonly count?: number | undefined }) => Promise<void>
  readonly dispose: () => Promise<void>
}

export interface CreateSandboxDriverOptions {
  readonly onEvent: (ev: CanonicalCloudEventInput) => void
  readonly onExit?: ((code: number | null, signal: NodeJS.Signals | null, stderr: string) => void) | undefined
  readonly binary?: string | undefined
  readonly args?: ReadonlyArray<string> | undefined
  readonly runtimeLaunch?: AcpRuntimeLaunchSpec | undefined
  readonly acpCapabilities?: AttachAcpClientCapabilitiesOptions | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly tempRoot?: string | undefined
  readonly rpcTimeoutMs?: number | undefined
  readonly now?: (() => number) | undefined
}

const DEFAULT_RPC_TIMEOUT_MS = 15_000

const canonicalizeCwd = (cwd: string): string => {
  const resolved = path.resolve(cwd)
  try {
    return fs.realpathSync(resolved)
  } catch {
    return resolved
  }
}

const resolveTempDir = (tempRoot?: string | undefined): string => {
  const base = tempRoot && tempRoot.trim().length > 0 ? tempRoot : os.tmpdir()
  fs.mkdirSync(base, { recursive: true })
  return base
}

const safeUnlink = (targetPath: string | null | undefined) => {
  if (!targetPath) return
  try {
    fs.rmSync(targetPath, { force: true, recursive: true })
  } catch {
    // ignore cleanup failures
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

const closedChildren = new WeakSet<ChildProcessWithoutNullStreams>()

const trackChildLifecycle = (proc: ChildProcessWithoutNullStreams): void => {
  proc.once("close", () => {
    closedChildren.add(proc)
  })
}

const killChildGracefully = (child: ChildProcessWithoutNullStreams | null): Promise<void> =>
  new Promise((resolve) => {
    if (!child || closedChildren.has(child) || child.pid === undefined) {
      resolve()
      return
    }
    const alreadyExited = child.exitCode !== null || child.signalCode !== null

    let done = false
    let termTimer: ReturnType<typeof setTimeout> | null = null
    let killTimer: ReturnType<typeof setTimeout> | null = null
    let postCloseFallbackTimer: ReturnType<typeof setTimeout> | null = null

    const finish = () => {
      if (done) return
      done = true
      if (termTimer) clearTimeout(termTimer)
      if (killTimer) clearTimeout(killTimer)
      if (postCloseFallbackTimer) clearTimeout(postCloseFallbackTimer)
      child.removeListener("close", finish)
      child.removeListener("exit", onExit)
      resolve()
    }

    const startPostCloseFallback = () => {
      if (done || postCloseFallbackTimer !== null) return
      // Bounded 500ms post-exit/post-SIGKILL fallback so an orphaned grandchild
      // holding stdout/stderr open can never deadlock `killChildGracefully`.
      postCloseFallbackTimer = setTimeout(finish, 500)
      if (typeof postCloseFallbackTimer.unref === "function") postCloseFallbackTimer.unref()
    }

    const onExit = () => {
      if (termTimer) {
        clearTimeout(termTimer)
        termTimer = null
      }
      if (killTimer) {
        clearTimeout(killTimer)
        killTimer = null
      }
      startPostCloseFallback()
    }

    child.once("close", finish)
    if (alreadyExited) {
      startPostCloseFallback()
      return
    }
    child.once("exit", onExit)

    try {
      child.kill("SIGINT")
    } catch {
      // ignore
    }
    termTimer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill("SIGTERM")
        } catch {
          // ignore
        }
      }
    }, 250)
    if (typeof termTimer.unref === "function") termTimer.unref()

    killTimer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill("SIGKILL")
        } catch {
          // ignore
        }
      }
      startPostCloseFallback()
    }, 1500)
    if (typeof killTimer.unref === "function") killTimer.unref()
  })

const fetchShortLivedToken = async (opts: {
  readonly loopbackBaseUrl: string
  readonly providerTokenSecret: string
  readonly forceRefresh: boolean
  readonly fetchImpl: typeof fetch
}): Promise<{ readonly token: string; readonly expiresAtMs?: number | undefined }> => {
  const res = await opts.fetchImpl(`${opts.loopbackBaseUrl.replace(/\/+$/, "")}/local/provider-token`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-oa-provider-token-secret": opts.providerTokenSecret
    },
    body: JSON.stringify({ forceRefresh: opts.forceRefresh }),
    redirect: "error"
  })
  const text = await res.text()
  if (!res.ok) {
    throw new Error(
      redactProviderSecrets(
        `Loopback token broker returned HTTP ${res.status}: ${text.slice(0, 240)}`
      )
    )
  }
  const parsed = JSON.parse(text) as Record<string, unknown>
  const token = typeof parsed["token"] === "string" ? parsed["token"].trim() : ""
  if (!token) {
    throw new Error("Loopback token broker returned empty access token")
  }
  const expiresAtMs =
    typeof parsed["expiresAtMs"] === "number" && Number.isFinite(parsed["expiresAtMs"])
      ? parsed["expiresAtMs"]
      : undefined
  return {
    token,
    ...(expiresAtMs !== undefined ? { expiresAtMs } : {})
  }
}

interface JsonRpcLineTransport {
  readonly sendRequest: (method: string, params?: unknown) => Promise<Record<string, unknown>>
  readonly sendNotification: (method: string, params?: unknown) => void
  readonly sendResponse: (id: string | number, result: unknown) => void
  readonly sendErrorResponse: (id: string | number, code: number, message: string) => void
  readonly flushBuffer: () => void
  readonly failAllPending: (reason: string) => void
}

const createJsonRpcLineTransport = (
  child: ChildProcessWithoutNullStreams,
  onIncoming: (msg: Record<string, unknown>) => void,
  timeoutMs: number
): JsonRpcLineTransport => {
  let nextId = 1
  const pending = new Map<
    number,
    {
      readonly resolve: (msg: Record<string, unknown>) => void
      readonly reject: (err: Error) => void
      readonly timer: ReturnType<typeof setTimeout>
    }
  >()

  const writeJson = (payload: Record<string, unknown>) => {
    if (child.stdin.destroyed || !child.stdin.writable) return
    child.stdin.write(`${JSON.stringify(payload)}\n`, "utf8")
  }

  const processLine = (rawLine: string) => {
    const line = rawLine.trim()
    if (!line.startsWith("{")) return
    try {
      const parsed: unknown = JSON.parse(line)
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        const msg = parsed as Record<string, unknown>
        const hasMethod = typeof msg["method"] === "string" && msg["method"].length > 0
        const id = msg["id"]
        if (!hasMethod && typeof id === "number" && pending.has(id)) {
          const entry = pending.get(id)!
          pending.delete(id)
          clearTimeout(entry.timer)
          entry.resolve(msg)
        } else {
          onIncoming(msg)
        }
      }
    } catch {
      // ignore non-json stdout noise
    }
  }

  let buf = ""
  const flushBuffer = () => {
    if (buf.length === 0) return
    const remainder = buf
    buf = ""
    for (const part of remainder.split("\n")) {
      processLine(part)
    }
  }

  child.stdout.setEncoding("utf8")
  child.stdout.on("data", (chunk: string) => {
    buf += chunk
    let nl = buf.indexOf("\n")
    while (nl !== -1) {
      const line = buf.slice(0, nl)
      buf = buf.slice(nl + 1)
      processLine(line)
      nl = buf.indexOf("\n")
    }
  })
  child.stdout.on("end", flushBuffer)

  const failAllPending = (reason: string) => {
    for (const [id, entry] of pending.entries()) {
      clearTimeout(entry.timer)
      pending.delete(id)
      entry.reject(new Error(reason))
    }
  }

  return {
    sendRequest: (method, params) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        if (child.killed || child.exitCode !== null || child.stdin.destroyed || !child.stdin.writable) {
          reject(new Error(`Cannot send JSON-RPC "${method}": process stdin is closed`))
          return
        }
        const id = nextId++
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(new Error(`JSON-RPC "${method}" timed out after ${timeoutMs}ms`))
        }, timeoutMs)
        pending.set(id, { resolve, reject, timer })
        writeJson({
          jsonrpc: "2.0",
          id,
          method,
          ...(params !== undefined ? { params } : {})
        })
      }),
    sendNotification: (method, params) => {
      writeJson({
        jsonrpc: "2.0",
        method,
        ...(params !== undefined ? { params } : {})
      })
    },
    sendResponse: (id, result) => {
      writeJson({
        jsonrpc: "2.0",
        id,
        result
      })
    },
    sendErrorResponse: (id, code, message) => {
      writeJson({
        jsonrpc: "2.0",
        id,
        error: { code, message }
      })
    },
    flushBuffer,
    failAllPending
  }
}

// ---- 1. `claude-code` Driver ----

const resolveClaudePermissionArgs = (
  mode: ProviderPermissionMode,
  gated: boolean
): ReadonlyArray<string> => {
  if (!gated && mode === "bypass") {
    return ["--permission-mode", "bypassPermissions"]
  }
  if (mode === "plan") {
    return ["--permission-mode", "plan"]
  }
  if (mode === "auto-accept-edits") {
    return ["--permission-mode", "acceptEdits"]
  }
  return ["--permission-mode", "default"]
}

const createClaudeCodeDriver = (opts: CreateSandboxDriverOptions): SandboxDriverHandle => {
  const capabilities = getProviderCapabilities("claude-code")
  let child: ChildProcessWithoutNullStreams | null = null
  let settler: TurnLifecycleSettler = createTurnLifecycleSettler()
  let normalizer = createClaudeStreamNormalizer({ provider: "anthropic", now: opts.now })
  let tempMcpConfigPath: string | null = null
  let userStopped = false
  let lastClaudeSessionId = ""

  const sendTurn: SandboxDriverHandle["sendTurn"] = async (input) => {
    userStopped = false
    const prevChild = child
    const prevMcp = tempMcpConfigPath
    child = null
    tempMcpConfigPath = null
    await killChildGracefully(prevChild)
    safeUnlink(prevMcp)
    if (userStopped) {
      return
    }

    const turnSettler = createTurnLifecycleSettler()
    const turnNormalizer = createClaudeStreamNormalizer({
      provider: input.provider === "openagents" ? "anthropic" : input.provider,
      providerAccountId: input.providerAccountId,
      now: opts.now
    })
    settler = turnSettler
    normalizer = turnNormalizer

    const binary = (opts.binary ?? process.env["OA_CLAUDE_BIN"] ?? "claude").trim()
    const cwd = canonicalizeCwd(input.cwd)
    const model = stripProviderModelPrefix(input.model)
    const instructions = buildProjectInstructionsBlock(input)
    const mcpCfg = buildHarnessMcpGatewayConfig({
      gatewayUrl: input.mcpGatewayUrl,
      sessionSecret: input.mcpGatewaySecret
    })

    let exitNotified = false
    const notifyExit = (code: number | null, signal: NodeJS.Signals | null, errText: string) => {
      if (exitNotified) return
      exitNotified = true
      opts.onExit?.(code, signal, errText)
    }

    let procMcpPath: string | null = null
    const cleanupProcMcp = () => {
      if (!procMcpPath) return
      const target = procMcpPath
      procMcpPath = null
      if (tempMcpConfigPath === target) tempMcpConfigPath = null
      safeUnlink(target)
    }

    let proc: ChildProcessWithoutNullStreams
    try {
      const tmpDir = resolveTempDir(input.isolationEnv?.["TMPDIR"] ?? opts.tempRoot)
      const mcpPath = path.join(tmpDir, `oa-claude-mcp-${randomBytes(8).toString("hex")}.json`)
      fs.writeFileSync(mcpPath, JSON.stringify(mcpCfg.claudeMcpConfig, null, 2), { mode: 0o600 })
      if (input.uid !== undefined && input.gid !== undefined) {
        try {
          fs.chownSync(mcpPath, input.uid, input.gid)
        } catch {
          // ignore if non-root
        }
      }
      procMcpPath = mcpPath
      tempMcpConfigPath = mcpPath

      const args: Array<string> = [
        ...(opts.args ?? []),
        "--print",
        "--output-format",
        "stream-json",
        "--input-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--mcp-config",
        mcpPath,
        ...resolveClaudePermissionArgs(input.permissionMode, input.gated)
      ]
      if (model.length > 0 && model.toLowerCase() !== "default") {
        args.push("--model", model)
      }
      if (instructions.length > 0) {
        args.push("--append-system-prompt", instructions)
      }
      const resumeId = input.resumeSessionId || (input.forkSession ? lastClaudeSessionId : "")
      if (resumeId.length > 0) {
        args.push("--resume", resumeId)
        if (input.forkSession) {
          args.push("--fork-session")
        }
      }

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

      if (input.localConfigDir && input.localConfigDir.trim().length > 0) {
        envOverrides["CLAUDE_CONFIG_DIR"] = input.localConfigDir.trim()
        envOverrides["ANTHROPIC_API_KEY"] = undefined
        envOverrides["ANTHROPIC_BASE_URL"] = undefined
      } else {
        envOverrides["ANTHROPIC_BASE_URL"] = `${input.loopbackBaseUrl.replace(/\/+$/, "")}/local/providers/anthropic`
        envOverrides["ANTHROPIC_API_KEY"] = input.providerProxySecret
      }

      const childEnv = buildSanitizedChildEnv(process.env, envOverrides, {
        stripGoogleAppCredentials: true
      })

      proc = spawn(binary, args, {
        cwd,
        stdio: ["pipe", "pipe", "pipe"],
        env: childEnv,
        ...(input.uid !== undefined ? { uid: input.uid } : {}),
        ...(input.gid !== undefined ? { gid: input.gid } : {})
      })
      trackChildLifecycle(proc)
      child = proc
    } catch (err) {
      cleanupProcMcp()
      const msg = redactProviderSecrets(
        `Claude Code binary "${binary}" is unavailable or failed to start: ${err instanceof Error ? err.message : String(err)}`
      )
      const settled = turnSettler.settleOnAbort({
        reason: "failed",
        message: msg,
        nowMs: opts.now?.()
      })
      for (const ev of settled) opts.onEvent(ev)
      notifyExit(null, null, msg)
      return
    }

    let procStderrTail = ""
    proc.stderr.setEncoding("utf8")
    proc.stderr.on("data", (chunk: string) => {
      if (child !== proc) return
      procStderrTail = (procStderrTail + chunk).slice(-4096)
    })

    let stdoutBuf = ""
    const processStdoutLine = (rawLine: string) => {
      if (child !== proc) return
      const line = rawLine.trim()
      if (!line.startsWith("{")) return
      try {
        const parsed = JSON.parse(line) as Record<string, unknown>
        if (typeof parsed["session_id"] === "string" && parsed["session_id"].length > 0) {
          lastClaudeSessionId = parsed["session_id"]
        }
        const canonical = turnNormalizer.push(parsed)
        emitThroughSettler(turnSettler, canonical, opts.onEvent)
      } catch {
        // ignore malformed lines
      }
    }
    const flushStdoutBuf = () => {
      if (child !== proc) return
      if (stdoutBuf.length === 0) return
      const remainder = stdoutBuf
      stdoutBuf = ""
      for (const part of remainder.split("\n")) {
        processStdoutLine(part)
      }
    }

    proc.stdout.setEncoding("utf8")
    proc.stdout.on("data", (chunk: string) => {
      if (child !== proc) return
      stdoutBuf += chunk
      let nl = stdoutBuf.indexOf("\n")
      while (nl !== -1) {
        const line = stdoutBuf.slice(0, nl)
        stdoutBuf = stdoutBuf.slice(nl + 1)
        processStdoutLine(line)
        nl = stdoutBuf.indexOf("\n")
      }
    })
    proc.stdout.on("end", flushStdoutBuf)

    proc.on("error", (err) => {
      cleanupProcMcp()
      if (child !== proc) return
      child = null
      const msg = redactProviderSecrets(
        `Claude Code binary "${binary}" is unavailable or failed to start: ${err.message}`
      )
      const settled = turnSettler.settleOnAbort({
        reason: "failed",
        message: msg,
        nowMs: opts.now?.()
      })
      for (const ev of settled) opts.onEvent(ev)
      notifyExit(null, null, msg)
    })

    proc.on("close", (code, signal) => {
      if (child !== proc) {
        cleanupProcMcp()
        return
      }
      flushStdoutBuf()
      cleanupProcMcp()
      child = null
      if (!turnSettler.isSettled()) {
        const reason = userStopped ? "stopped" : code === 0 ? "process_exit" : "failed"
        const settled = turnSettler.settleOnAbort({
          reason,
          message: userStopped
            ? ""
            : redactProviderSecrets(
                procStderrTail.trim() ||
                  `Claude Code exited unexpectedly (code=${String(code)}, signal=${String(signal)})`
              ),
          nowMs: opts.now?.()
        })
        for (const ev of settled) opts.onEvent(ev)
      }
      notifyExit(code, signal, procStderrTail.trim())
    })

    // Deliver initial user prompt over stream-json stdin
    if (!proc.stdin.destroyed && proc.stdin.writable) {
      proc.stdin.write(
        `${JSON.stringify({
          type: "user",
          message: { role: "user", content: input.task }
        })}\n`,
        "utf8"
      )
    }
  }

  const approve: SandboxDriverHandle["approve"] = async (req) => {
    const requestId = normalizer.resolveControlRequestId(req.ticket)
    const status = req.answer ? "approved" : "denied"
    emitThroughSettler(
      settler,
      [
        {
          kind: "approval",
          approvalStatus: status,
          ticket: req.ticket,
          text: req.why ?? "",
          createdAtMs: opts.now?.() ?? Date.now()
        }
      ],
      opts.onEvent
    )
    if (child && !child.stdin.destroyed && child.stdin.writable) {
      child.stdin.write(
        `${JSON.stringify({
          type: "control_response",
          response: {
            subtype: "success",
            request_id: requestId ?? `ticket-${req.ticket}`,
            response: req.answer
              ? { behavior: "allow", ...(req.option ? { option: req.option } : {}) }
              : { behavior: "deny", message: req.why || "Denied by user" }
          }
        })}\n`,
        "utf8"
      )
    }
  }

  const steer: SandboxDriverHandle["steer"] = async (req) => {
    if (child && !child.stdin.destroyed && child.stdin.writable) {
      child.stdin.write(
        `${JSON.stringify({
          type: "user",
          message: { role: "user", content: req.steer }
        })}\n`,
        "utf8"
      )
    }
  }

  const stop: SandboxDriverHandle["stop"] = async () => {
    userStopped = true
    if (!settler.isSettled()) {
      const settled = settler.settleOnAbort({
        reason: "stopped",
        message: "",
        nowMs: opts.now?.()
      })
      for (const ev of settled) opts.onEvent(ev)
    }
    const prevChild = child
    const prevMcp = tempMcpConfigPath
    child = null
    tempMcpConfigPath = null
    await killChildGracefully(prevChild)
    safeUnlink(prevMcp)
  }

  const forkThread: NonNullable<SandboxDriverHandle["forkThread"]> = async (forkOpts) => {
    const baseId = forkOpts?.threadId || lastClaudeSessionId
    if (!baseId) {
      throw new Error("No active Claude Code session available to fork.")
    }
    return { threadId: baseId }
  }

  return {
    harness: "claude-code",
    capabilities,
    sendTurn,
    approve,
    steer,
    stop,
    forkThread,
    dispose: async () => {
      userStopped = true
      const prevChild = child
      const prevMcp = tempMcpConfigPath
      child = null
      tempMcpConfigPath = null
      await killChildGracefully(prevChild)
      safeUnlink(prevMcp)
    }
  }
}

// ---- 2. `codex-app-server` Driver ----

const createCodexAppServerDriver = (opts: CreateSandboxDriverOptions): SandboxDriverHandle => {
  const capabilities = getProviderCapabilities("codex-app-server")
  const fetchFn = opts.fetchImpl ?? fetch
  const rpcTimeoutMs = opts.rpcTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS

  let child: ChildProcessWithoutNullStreams | null = null
  let rpc: JsonRpcLineTransport | null = null
  let initialized = false
  let settler: TurnLifecycleSettler = createTurnLifecycleSettler()
  let normalizer = createCodexAppServerNormalizer({ provider: "openai", now: opts.now })
  let tempCodexHomeDir: string | null = null
  let tempAuthFilePath: string | null = null
  let activeThreadId = ""
  let activeTurnId = ""
  let turnStarted = false
  let pendingStopBeforeTurnStart = false
  let userStopped = false
  let lastLoopbackBaseUrl = ""
  let lastProviderTokenSecret = ""

  const ensureInitializedProcess = async (input: SandboxDriverStartTurnInput): Promise<void> => {
    if (initialized && child && child.exitCode === null && !child.killed && rpc) {
      return
    }
    initialized = false
    const prevChild = child
    const prevHomeDir = tempCodexHomeDir
    const prevAuthPath = tempAuthFilePath
    child = null
    rpc = null
    tempCodexHomeDir = null
    tempAuthFilePath = null
    if (prevChild) {
      await killChildGracefully(prevChild)
    }
    safeUnlink(prevAuthPath)
    safeUnlink(prevHomeDir)
    if (userStopped) return

    const binary = (opts.binary ?? process.env["OA_CODEX_BIN"] ?? "codex").trim()
    const cwd = canonicalizeCwd(input.cwd)
    const args = [...(opts.args ?? ["app-server"])]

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

    let procHomeDir: string | null = null
    let procAuthFilePath: string | null = null
    const unlinkProcAuthJson = () => {
      if (!procAuthFilePath) return
      const target = procAuthFilePath
      procAuthFilePath = null
      if (tempAuthFilePath === target) tempAuthFilePath = null
      safeUnlink(target)
    }
    const cleanupProcCodexHome = () => {
      unlinkProcAuthJson()
      if (!procHomeDir) return
      const target = procHomeDir
      procHomeDir = null
      if (tempCodexHomeDir === target) tempCodexHomeDir = null
      safeUnlink(target)
    }

    const isOAuth = input.authKind === "oauth_subscription"
    if (input.localConfigDir && input.localConfigDir.trim().length > 0) {
      envOverrides["CODEX_HOME"] = input.localConfigDir.trim()
      envOverrides["OPENAI_API_KEY"] = undefined
      envOverrides["OPENAI_BASE_URL"] = undefined
    } else if (isOAuth) {
      // Request short-lived access token via `/local/provider-token` (NEVER a refresh token!).
      // Stage strictly inside a `0700` temp `CODEX_HOME` with `0600` `auth.json`, then
      // immediately unlink `auth.json` after `initialize` completes (and in `finally`)!
      const brokered = await fetchShortLivedToken({
        loopbackBaseUrl: input.loopbackBaseUrl,
        providerTokenSecret: input.providerTokenSecret,
        forceRefresh: false,
        fetchImpl: fetchFn
      })
      if (userStopped) return
      try {
        const tmpBase = resolveTempDir(input.isolationEnv?.["TMPDIR"] ?? opts.tempRoot)
        const homeDir = fs.mkdtempSync(path.join(tmpBase, "oa-codex-home-"))
        fs.chmodSync(homeDir, 0o700)
        if (input.uid !== undefined && input.gid !== undefined) {
          try {
            fs.chownSync(homeDir, input.uid, input.gid)
          } catch {
            // ignore if non-root
          }
        }
        procHomeDir = homeDir
        tempCodexHomeDir = homeDir
        const authJsonPath = path.join(homeDir, "auth.json")
        fs.writeFileSync(
          authJsonPath,
          JSON.stringify({
            auth_mode: "chatgpt",
            tokens: {
              access_token: brokered.token
            }
          }),
          { mode: 0o600 }
        )
        if (input.uid !== undefined && input.gid !== undefined) {
          try {
            fs.chownSync(authJsonPath, input.uid, input.gid)
          } catch {
            // ignore if non-root
          }
        }
        procAuthFilePath = authJsonPath
        tempAuthFilePath = authJsonPath
        envOverrides["CODEX_HOME"] = homeDir
        envOverrides["OPENAI_API_KEY"] = undefined
      } catch (err) {
        cleanupProcCodexHome()
        throw err
      }
    } else {
      envOverrides["OPENAI_BASE_URL"] = `${input.loopbackBaseUrl.replace(/\/+$/, "")}/local/providers/openai`
      envOverrides["OPENAI_API_KEY"] = input.providerProxySecret
    }

    const childEnv = buildSanitizedChildEnv(process.env, envOverrides, {
      stripGoogleAppCredentials: true
    })

    let proc: ChildProcessWithoutNullStreams
    try {
      proc = spawn(binary, args, {
        cwd,
        stdio: ["pipe", "pipe", "pipe"],
        env: childEnv,
        ...(input.uid !== undefined ? { uid: input.uid } : {}),
        ...(input.gid !== undefined ? { gid: input.gid } : {})
      })
      trackChildLifecycle(proc)
    } catch (err) {
      cleanupProcCodexHome()
      child = null
      rpc = null
      initialized = false
      throw err
    }
    child = proc

    let procStderrTail = ""
    proc.stderr.setEncoding("utf8")
    proc.stderr.on("data", (chunk: string) => {
      if (child !== proc) return
      procStderrTail = (procStderrTail + chunk).slice(-4096)
    })

    let exitNotified = false
    const notifyExit = (code: number | null, signal: NodeJS.Signals | null, errText: string) => {
      if (exitNotified) return
      exitNotified = true
      opts.onExit?.(code, signal, errText)
    }

    const transport = createJsonRpcLineTransport(
      proc,
      (msg) => {
        if (child !== proc) return
        const method = typeof msg["method"] === "string" ? msg["method"] : ""
        const rpcId =
          typeof msg["id"] === "string" || typeof msg["id"] === "number" ? msg["id"] : undefined

        // Handle short-lived token refresh callback directly in bridge (zero refresh tokens exposed to Codex!)
        if (method === "account/chatgptAuthTokens/refresh" && rpcId !== undefined) {
          void fetchShortLivedToken({
            loopbackBaseUrl: lastLoopbackBaseUrl,
            providerTokenSecret: lastProviderTokenSecret,
            forceRefresh: true,
            fetchImpl: fetchFn
          })
            .then((refreshed) => {
              if (child !== proc) return
              transport.sendResponse(rpcId, {
                access_token: refreshed.token,
                token_type: "Bearer",
                ...(refreshed.expiresAtMs !== undefined ? { expires_at_ms: refreshed.expiresAtMs } : {})
              })
            })
            .catch((err) => {
              if (child !== proc) return
              transport.sendErrorResponse(
                rpcId,
                -32000,
                redactProviderSecrets(err instanceof Error ? err.message : String(err))
              )
            })
          return
        }

        if (method === "turn/started") {
          turnStarted = true
          const params = msg["params"] as Record<string, unknown> | undefined
          const tId = typeof params?.["turnId"] === "string" ? params["turnId"] : ""
          if (tId.length > 0) activeTurnId = tId
          if (pendingStopBeforeTurnStart) {
            pendingStopBeforeTurnStart = false
            transport.sendNotification("turn/interrupt", {
              threadId: activeThreadId,
              turnId: activeTurnId
            })
          }
        }

        const canonical = normalizer.push(msg)
        emitThroughSettler(settler, canonical, opts.onEvent)
      },
      rpcTimeoutMs
    )
    rpc = transport

    proc.on("error", (err) => {
      cleanupProcCodexHome()
      const msg = redactProviderSecrets(
        `Codex binary "${binary}" is unavailable or failed to start: ${err.message}`
      )
      transport.failAllPending(msg)
      if (child !== proc) return
      child = null
      rpc = null
      initialized = false
      activeThreadId = ""
      activeTurnId = ""
      if (!settler.isSettled()) {
        const settled = settler.settleOnAbort({
          reason: "failed",
          message: msg,
          nowMs: opts.now?.()
        })
        for (const ev of settled) opts.onEvent(ev)
      }
      notifyExit(null, null, msg)
    })

    proc.on("close", (code, signal) => {
      if (child !== proc) {
        cleanupProcCodexHome()
        transport.failAllPending(`Codex exited (code=${String(code)}, signal=${String(signal)})`)
        return
      }
      transport.flushBuffer()
      cleanupProcCodexHome()
      transport.failAllPending(`Codex exited (code=${String(code)}, signal=${String(signal)})`)
      child = null
      rpc = null
      initialized = false
      activeThreadId = ""
      activeTurnId = ""
      if (!settler.isSettled()) {
        const settled = settler.settleOnAbort({
          reason: userStopped ? "stopped" : code === 0 ? "process_exit" : "failed",
          message: userStopped
            ? ""
            : redactProviderSecrets(
                procStderrTail.trim() ||
                  `Codex app-server exited unexpectedly (code=${String(code)}, signal=${String(signal)})`
              ),
          nowMs: opts.now?.()
        })
        for (const ev of settled) opts.onEvent(ev)
      }
      notifyExit(code, signal, procStderrTail.trim())
    })

    try {
      await transport.sendRequest("initialize", {
        clientInfo: { name: "openagents", version: "1.0.0" }
      })
      transport.sendNotification("initialized", {})
      if (child === proc) {
        initialized = true
      }
    } catch (err) {
      if (child === proc) {
        initialized = false
        child = null
        rpc = null
        activeThreadId = ""
        activeTurnId = ""
      }
      transport.failAllPending("Codex initialize failed")
      await killChildGracefully(proc)
      cleanupProcCodexHome()
      throw err
    } finally {
      // Immediately unlink ephemeral auth.json right after initialize handshake (even on error!)
      unlinkProcAuthJson()
    }
  }

  const sendTurn: SandboxDriverHandle["sendTurn"] = async (input) => {
    userStopped = false
    turnStarted = false
    pendingStopBeforeTurnStart = false
    lastLoopbackBaseUrl = input.loopbackBaseUrl
    lastProviderTokenSecret = input.providerTokenSecret
    const turnSettler = createTurnLifecycleSettler()
    settler = turnSettler
    normalizer = createCodexAppServerNormalizer({
      provider: input.provider === "openagents" ? "openai" : input.provider,
      providerAccountId: input.providerAccountId,
      now: opts.now
    })

    try {
      await ensureInitializedProcess(input)
      if (userStopped) return
      if (!rpc) throw new Error("Codex RPC transport unavailable")

      const cwd = canonicalizeCwd(input.cwd)
      const model = stripProviderModelPrefix(input.model)
      const mcpCfg = buildHarnessMcpGatewayConfig({
        gatewayUrl: input.mcpGatewayUrl,
        sessionSecret: input.mcpGatewaySecret
      })
      const approvalPolicy =
        !input.gated && input.permissionMode === "bypass"
          ? "never"
          : input.permissionMode === "auto"
            ? "on-failure"
            : "on-request"

      if (!activeThreadId) {
        const threadRes = await rpc.sendRequest("thread/start", {
          cwd,
          ...(model.length > 0 && model.toLowerCase() !== "default" ? { model } : {}),
          approvalPolicy,
          mcp_servers: mcpCfg.codexMcpServers
        })
        const resultObj = threadRes["result"] as Record<string, unknown> | undefined
        const threadObj = resultObj?.["thread"] as Record<string, unknown> | undefined
        activeThreadId =
          (typeof resultObj?.["threadId"] === "string" && resultObj["threadId"]) ||
          (typeof threadObj?.["id"] === "string" && threadObj["id"]) ||
          input.sessionId
        if (userStopped) return
      }

      if (userStopped) return

      const instructions = buildProjectInstructionsBlock(input)
      const additionalContext = splitCodexAdditionalContext(instructions, 4000)

      const turnRes = await rpc.sendRequest("turn/start", {
        threadId: activeThreadId,
        input: [{ type: "text", text: input.task }],
        ...(model.length > 0 && model.toLowerCase() !== "default" ? { model } : {}),
        ...(input.effort ? { reasoningEffort: input.effort } : {}),
        ...(Object.keys(additionalContext).length > 0 ? { additionalContext } : {})
      })
      const turnResult = turnRes["result"] as Record<string, unknown> | undefined
      const turnObj = turnResult?.["turn"] as Record<string, unknown> | undefined
      activeTurnId =
        (typeof turnResult?.["turnId"] === "string" && turnResult["turnId"]) ||
        (typeof turnObj?.["id"] === "string" && turnObj["id"]) ||
        input.turnId

      if ((userStopped || pendingStopBeforeTurnStart) && turnStarted && rpc && activeThreadId) {
        pendingStopBeforeTurnStart = false
        rpc.sendNotification("turn/interrupt", {
          threadId: activeThreadId,
          turnId: activeTurnId
        })
      }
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

  const approve: SandboxDriverHandle["approve"] = async (req) => {
    const pending = normalizer.resolveApprovalRequest(req.ticket)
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
    if (!rpc || !pending) return
    if (pending.method === "item/tool/requestUserInput") {
      rpc.sendResponse(pending.rpcId, {
        answer: req.option ?? req.why ?? (req.answer ? "yes" : "no"),
        approved: req.answer
      })
      return
    }
    const decision = req.answer
      ? req.option === "allow_session" || req.option === "acceptForSession"
        ? "acceptForSession"
        : "accept"
      : req.option === "cancel"
        ? "cancel"
        : "decline"
    rpc.sendResponse(pending.rpcId, { decision })
  }

  const steer: SandboxDriverHandle["steer"] = async (req) => {
    if (!rpc || !activeThreadId) return
    await rpc.sendRequest("turn/steer", {
      threadId: activeThreadId,
      turnId: activeTurnId,
      input: [{ type: "text", text: req.steer }]
    })
  }

  const stop: SandboxDriverHandle["stop"] = async () => {
    userStopped = true
    if (rpc && activeThreadId && turnStarted) {
      rpc.sendNotification("turn/interrupt", {
        threadId: activeThreadId,
        turnId: activeTurnId
      })
    } else {
      // Gate early interrupt on turn-started signal even before activeThreadId is assigned
      pendingStopBeforeTurnStart = true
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

  const forkThread: NonNullable<SandboxDriverHandle["forkThread"]> = async (forkOpts) => {
    if (!rpc) throw new Error("Codex app-server is not running.")
    const sourceId = forkOpts?.threadId || activeThreadId
    if (!sourceId) throw new Error("No active Codex thread to fork.")
    const res = await rpc.sendRequest("thread/fork", { threadId: sourceId })
    const result = res["result"] as Record<string, unknown> | undefined
    const forkedId =
      (typeof result?.["threadId"] === "string" && result["threadId"]) ||
      (typeof (result?.["thread"] as Record<string, unknown> | undefined)?.["id"] === "string"
        ? String((result!["thread"] as Record<string, unknown>)["id"])
        : `${sourceId}-fork`)
    return { threadId: forkedId }
  }

  const rollbackThread: NonNullable<SandboxDriverHandle["rollbackThread"]> = async (rbOpts) => {
    if (!rpc) throw new Error("Codex app-server is not running.")
    if (!activeThreadId) throw new Error("No active Codex thread to rollback.")
    await rpc.sendRequest("thread/revert", {
      threadId: activeThreadId,
      ...(rbOpts.turnId !== undefined ? { turnId: rbOpts.turnId } : {}),
      ...(rbOpts.count !== undefined ? { count: rbOpts.count } : {})
    })
  }

  return {
    harness: "codex-app-server",
    capabilities,
    sendTurn,
    approve,
    steer,
    stop,
    forkThread,
    rollbackThread,
    dispose: async () => {
      userStopped = true
      const prevChild = child
      const prevHomeDir = tempCodexHomeDir
      const prevAuthPath = tempAuthFilePath
      child = null
      rpc = null
      initialized = false
      activeThreadId = ""
      activeTurnId = ""
      tempCodexHomeDir = null
      tempAuthFilePath = null
      await killChildGracefully(prevChild)
      safeUnlink(prevAuthPath)
      safeUnlink(prevHomeDir)
    }
  }
}

// ---- 3. ACP Drivers (`gemini-acp`, `antigravity-acp`, strict generic `acp`) ----
// Powered by first-class Effect v4 `src/acp/` (`makeAcpStdioTransport` + `makeAcpClient` +
// `attachAcpClientCapabilities` + `createAcpEventNormalizer` / `normalizeAcpUpdateToCanonicalEvents`).

interface PendingAcpPermissionEntry {
  readonly options: ReadonlyArray<{ readonly optionId: string; readonly kind: string }>
  readonly deferred: Deferred.Deferred<Readonly<Record<string, unknown>>>
}

const asPlainRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null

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
  const pendingPermissions = new Map<number, PendingAcpPermissionEntry>()

  const cancelAllPendingPermissions = () => {
    for (const [ticket, entry] of pendingPermissions.entries()) {
      pendingPermissions.delete(ticket)
      Deferred.doneUnsafe(entry.deferred, Exit.succeed({ outcome: { outcome: "cancelled" } }))
    }
  }

  const teardownActiveRuntime = async (): Promise<void> => {
    const scopeToClose = activeScope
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
        args: opts.args ?? ["acp"]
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
      if (input.localConfigDir && input.localConfigDir.trim().length > 0) {
        envOverrides["GEMINI_HOME"] = input.localConfigDir.trim()
      } else {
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

          // Wire default `session/request_permission` bridge unless caller overrode it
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

          // Listen for all `session/update` notifications (supporting both strict v1/v2 envelopes
          // carrying `sessionId` and legacy adapters that omit `sessionId` on `session/update`).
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

      // Strict ACP purity: vendor extension check ONLY for `antigravity-acp`, NEVER generic `acp`!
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

        // Only attach Antigravity `_meta` when flavor is `antigravity-acp` AND agent advertised support.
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

        const sessionRes = await Effect.runPromise(
          client.session.new(
            {
              cwd,
              mcpServers,
              ...(antigravityMeta !== undefined ? { _meta: antigravityMeta } : {})
            },
            { timeoutMs: rpcTimeoutMs }
          )
        )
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

    if (!req.answer) {
      const rejectOpt = pending.options.find(
        (o) =>
          (req.option && o.optionId === req.option) ||
          o.kind === "reject_once" ||
          o.kind === "reject_always"
      )
      Deferred.doneUnsafe(
        pending.deferred,
        Exit.succeed(
          rejectOpt
            ? { outcome: { outcome: "selected", optionId: rejectOpt.optionId } }
            : { outcome: { outcome: "cancelled" } }
        )
      )
      return
    }

    const chosen =
      (req.option && pending.options.find((o) => o.optionId === req.option)) ||
      pending.options.find((o) => o.kind === "allow_once" || o.kind === "allow_always") ||
      pending.options[0]

    Deferred.doneUnsafe(
      pending.deferred,
      Exit.succeed(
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

const createAcpDriver = createAcpSandboxDriver

// ---- Multi-Instance ACP Driver Pool (#44 / ACP-3) ----

export interface MultiInstanceAcpDriverPool {
  readonly getOrCreate: (
    sessionKey: string,
    harness: AcpHarnessFlavor,
    opts: CreateSandboxDriverOptions
  ) => SandboxDriverHandle
  readonly get: (sessionKey: string) => SandboxDriverHandle | undefined
  readonly size: () => number
  readonly disposeOne: (sessionKey: string) => Promise<void>
  readonly disposeAll: () => Promise<void>
}

export const createMultiInstanceAcpDriverPool = (): MultiInstanceAcpDriverPool => {
  const handles = new Map<string, SandboxDriverHandle>()
  return {
    getOrCreate: (sessionKey, harness, opts) => {
      const key = `${sessionKey}::${opts.runtimeLaunch?.runtimeId ?? harness}`
      const existing = handles.get(key)
      if (existing) return existing
      const created = createAcpDriver(harness, opts)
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

// ---- Factory ----

export const createSandboxDriver = (
  harness: NativeProviderHarness,
  opts: CreateSandboxDriverOptions
): SandboxDriverHandle => {
  switch (harness) {
    case "claude-code":
      return createClaudeCodeDriver(opts)
    case "codex-app-server":
      return createCodexAppServerDriver(opts)
    case "gemini-acp":
    case "antigravity-acp":
    case "acp":
      return createAcpDriver(harness, opts)
  }
}
