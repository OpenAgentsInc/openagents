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
import { Data, Duration, Effect, Option } from "effect"
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { randomBytes } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  buildHarnessMcpGatewayConfig,
  createClaudeStreamNormalizer,
  createCodexAppServerNormalizer,
  createTurnLifecycleSettler,
  getProviderCapabilities,
  splitCodexAdditionalContext,
  stripProviderModelPrefix,
  type CanonicalCloudEventInput,
  type ProviderPermissionMode,
  type TurnLifecycleSettler
} from "@openagentsinc/shared/provider-adapter-core.ts"
import { buildSanitizedChildEnv, redactProviderSecrets } from "@openagentsinc/shared/provider-security.ts"
import {
  createAcpSandboxDriver,
  createMultiInstanceAcpDriverPool
} from "./acp-sandbox-driver.ts"
import type {
  AcpRuntimeLaunchSpec,
  CreateSandboxDriverOptions,
  MultiInstanceAcpDriverPool,
  NativeProviderHarness,
  SandboxDriverApproveInput,
  SandboxDriverHandle,
  SandboxDriverStartTurnInput,
  SandboxDriverSteerInput
} from "./driver-types.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { sandboxRuntime } from "./sandbox-runtime.ts"

export {
  createAcpSandboxDriver,
  createMultiInstanceAcpDriverPool,
  type AcpRuntimeLaunchSpec,
  type CreateSandboxDriverOptions,
  type MultiInstanceAcpDriverPool,
  type NativeProviderHarness,
  type SandboxDriverApproveInput,
  type SandboxDriverHandle,
  type SandboxDriverStartTurnInput,
  type SandboxDriverSteerInput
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
  } catch (err) { recordNonFatalError("provider-drivers", err) }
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

export const killChildGracefullyEffect = (
  child: Pick<
    ChildProcessWithoutNullStreams,
    "pid" | "exitCode" | "signalCode" | "kill" | "once" | "removeListener"
  > | null,
  opts?: {
    readonly termDelayMs?: number | undefined
    readonly killDelayMs?: number | undefined
    readonly postCloseDelayMs?: number | undefined
  }
): Effect.Effect<void> =>
  Effect.gen(function*() {
    if (
      !child ||
      closedChildren.has(child as ChildProcessWithoutNullStreams) ||
      child.pid === undefined
    ) {
      return
    }
    const termDelayMs = Math.max(1, opts?.termDelayMs ?? 250)
    const killDelayMs = Math.max(termDelayMs + 1, opts?.killDelayMs ?? 1_500)
    const postCloseDelayMs = Math.max(1, opts?.postCloseDelayMs ?? 500)

    const waitClose = Effect.callback<void>((resume) => {
      let settled = false
      const onClose = () => {
        if (settled) return
        settled = true
        child.removeListener("close", onClose)
        resume(Effect.void)
      }
      child.once("close", onClose)
      return Effect.sync(() => {
        settled = true
        child.removeListener("close", onClose)
      })
    })

    const alreadyExited = child.exitCode !== null || child.signalCode !== null
    if (alreadyExited) {
      yield* waitClose.pipe(
        Effect.timeoutOption(Duration.millis(postCloseDelayMs)),
        Effect.asVoid
      )
      return
    }

    const waitExit = Effect.callback<void>((resume) => {
      let settled = false
      const onExit = () => {
        if (settled) return
        settled = true
        child.removeListener("exit", onExit)
        resume(Effect.void)
      }
      child.once("exit", onExit)
      return Effect.sync(() => {
        settled = true
        child.removeListener("exit", onExit)
      })
    })

    const escalation = Effect.gen(function*() {
      yield* Effect.sync(() => {
        try {
          child.kill("SIGINT")
        } catch (err) {
          recordNonFatalError("provider-drivers", err, "killChild.sigint")
        }
      })
      const exitedBeforeTerm = yield* waitExit.pipe(
        Effect.timeoutOption(Duration.millis(termDelayMs))
      )
      if (Option.isNone(exitedBeforeTerm)) {
        yield* Effect.sync(() => {
          if (child.exitCode === null && child.signalCode === null) {
            try {
              child.kill("SIGTERM")
            } catch (err) {
              recordNonFatalError("provider-drivers", err, "killChild.sigterm")
            }
          }
        })
        const exitedBeforeKill = yield* waitExit.pipe(
          Effect.timeoutOption(Duration.millis(Math.max(1, killDelayMs - termDelayMs)))
        )
        if (Option.isNone(exitedBeforeKill)) {
          yield* Effect.sync(() => {
            if (child.exitCode === null && child.signalCode === null) {
              try {
                child.kill("SIGKILL")
              } catch (err) {
                recordNonFatalError("provider-drivers", err, "killChild.sigkill")
              }
            }
          })
        }
      }
      // Bounded post-exit / post-SIGKILL fallback so an orphaned grandchild
      // holding stdout/stderr open can never deadlock `killChildGracefully`.
      yield* Effect.sleep(Duration.millis(postCloseDelayMs))
    })

    yield* Effect.raceFirst(waitClose, escalation)
  })

const killChildGracefully = (child: ChildProcessWithoutNullStreams | null): Promise<void> =>
  sandboxRuntime.runPromise(killChildGracefullyEffect(child))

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

export class ProviderDriverRpcError extends Data.TaggedError("ProviderDriverRpcError")<{
  readonly message: string
}> {}

export interface JsonRpcLineTransport {
  readonly sendRequest: (method: string, params?: unknown) => Promise<Record<string, unknown>>
  readonly sendRequestEffect: (
    method: string,
    params?: unknown
  ) => Effect.Effect<Record<string, unknown>, ProviderDriverRpcError>
  readonly sendNotification: (method: string, params?: unknown) => void
  readonly sendResponse: (id: string | number, result: unknown) => void
  readonly sendErrorResponse: (id: string | number, code: number, message: string) => void
  readonly flushBuffer: () => void
  readonly failAllPending: (reason: string) => void
}

export const createJsonRpcLineTransport = (
  child: ChildProcessWithoutNullStreams,
  onIncoming: (msg: Record<string, unknown>) => void,
  timeoutMs: number
): JsonRpcLineTransport => {
  let nextId = 1
  const pending = new Map<
    number,
    {
      readonly resolve: (msg: Record<string, unknown>) => void
      readonly reject: (err: ProviderDriverRpcError) => void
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
          entry.resolve(msg)
        } else {
          onIncoming(msg)
        }
      }
    } catch (err) { recordNonFatalError("provider-drivers", err) }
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
      pending.delete(id)
      entry.reject(new ProviderDriverRpcError({ message: reason }))
    }
  }

  const sendRequestEffect = (
    method: string,
    params?: unknown
  ): Effect.Effect<Record<string, unknown>, ProviderDriverRpcError> =>
    Effect.suspend(() => {
      if (child.killed || child.exitCode !== null || child.stdin.destroyed || !child.stdin.writable) {
        return Effect.fail(
          new ProviderDriverRpcError({
            message: `Cannot send JSON-RPC "${method}": process stdin is closed`
          })
        )
      }
      const id = nextId++
      return Effect.callback<Record<string, unknown>, ProviderDriverRpcError>((resume) => {
        let settled = false
        const cleanup = () => {
          pending.delete(id)
        }
        pending.set(id, {
          resolve: (msg) => {
            if (settled) return
            settled = true
            cleanup()
            resume(Effect.succeed(msg))
          },
          reject: (err) => {
            if (settled) return
            settled = true
            cleanup()
            resume(Effect.fail(err))
          }
        })
        writeJson({
          jsonrpc: "2.0",
          id,
          method,
          ...(params !== undefined ? { params } : {})
        })
        return Effect.sync(() => {
          settled = true
          cleanup()
        })
      }).pipe(
        Effect.timeoutOption(Duration.millis(Math.max(1, timeoutMs))),
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.fail(
                new ProviderDriverRpcError({
                  message: `JSON-RPC "${method}" timed out after ${timeoutMs}ms`
                })
              ),
            onSome: Effect.succeed
          })
        )
      )
    })

  return {
    sendRequest: (method, params) => sandboxRuntime.runPromise(sendRequestEffect(method, params)),
    sendRequestEffect,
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
        } catch (err) { recordNonFatalError("provider-drivers", err) }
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
      } catch (err) { recordNonFatalError("provider-drivers", err) }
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
          } catch (err) { recordNonFatalError("provider-drivers", err) }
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
          } catch (err) { recordNonFatalError("provider-drivers", err) }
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
      return createAcpSandboxDriver(harness, opts)
  }
}
