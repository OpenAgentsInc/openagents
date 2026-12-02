/**
 * ACP Client Capability: Policy-Gated Terminal Bridge (`terminal/*`).
 *
 * Implements all 5 official ACP client terminal methods:
 *   - `terminal/create`: Spawns command inside workspace-confined `cwd`, enforces
 *     `ManagedPolicy` & optional approval gate, captures bounded UTF-8 ring output
 *     up to `outputByteLimit`, enforces max concurrent terminals cap, returns `{ terminalId }`.
 *   - `terminal/output`: Returns `{ output, truncated, exitStatus? }`.
 *   - `terminal/wait_for_exit`: Interruptibly awaits exit via Effect `Deferred`, returning
 *     `{ exitCode, signal }`.
 *   - `terminal/kill`: Terminates running process (`SIGTERM` -> `SIGKILL`) WITHOUT releasing buffer.
 *   - `terminal/release`: Kills if still running and frees terminal state + buffer.
 *
 * Enforces workspace `cwd` confinement (rejecting `../`, outside paths, and symlink escapes)
 * and registers automatic `Scope` cleanup on session close.
 */
import { spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import type * as Scope from "effect/Scope"

import { CLIENT_METHODS } from "../_generated/meta.gen.ts"
import type { AcpClient } from "../client.ts"
import { normalizeEnvToMap } from "../compat.ts"
import { AcpProtocolError, type AcpError } from "../errors.ts"
import { spawnPythonPosixPty, type PtySpawnDriverFn } from "../../sandbox/pty-manager.ts"
import { isInsideRealRoot } from "../../sandbox/workspace.ts"
import {
  clampRuntimeModeToPolicy,
  isSettingLockedByPolicy,
  type ManagedPolicyDocument,
  type ManagedPolicySummary,
  type ManagedRuntimeMode
} from "@openagentsinc/shared/managed-policy.ts"
import { buildSanitizedChildEnv } from "@openagentsinc/shared/provider-security.ts"

// ---- Constants ----

export const DEFAULT_ACP_MAX_CONCURRENT_TERMINALS = 8
export const DEFAULT_ACP_TERMINAL_OUTPUT_BYTE_LIMIT = 256 * 1024 // 256 KiB
export const MAX_ACP_TERMINAL_OUTPUT_BYTE_LIMIT = 4 * 1024 * 1024 // 4 MiB
const DEFAULT_KILL_GRACE_MS = 250

// ---- Types ----

export interface AcpTerminalExitStatus {
  readonly exitCode: number | null
  readonly signal: string | null
}

export interface AcpTerminalProcessHandle {
  readonly pid?: number | null | undefined
  readonly onOutput: (listener: (chunk: Buffer) => void) => () => void
  readonly onExit: (listener: (status: AcpTerminalExitStatus) => void) => () => void
  readonly kill: (signal?: NodeJS.Signals) => void
}

export interface AcpTerminalSpawnSpec {
  readonly sessionId: string
  readonly terminalId: string
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Readonly<Record<string, string | undefined>>
}

export type AcpTerminalProcessBackend = (
  spec: AcpTerminalSpawnSpec
) => Effect.Effect<AcpTerminalProcessHandle, AcpError>

export interface AcpTerminalApprovalRequest {
  readonly sessionId: string
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly envKeys: ReadonlyArray<string>
}

export interface AcpTerminalBridgeOptions {
  readonly workspaceRoot: string
  readonly enabled?: boolean | undefined
  readonly maxConcurrentTerminals?: number | undefined
  readonly defaultOutputByteLimit?: number | undefined
  readonly maxOutputByteLimit?: number | undefined
  readonly killGraceMs?: number | undefined
  readonly baseEnv?: Readonly<Record<string, string | undefined>> | undefined
  readonly managedPolicy?: ManagedPolicySummary | ManagedPolicyDocument | null | undefined
  readonly runtimeMode?: ManagedRuntimeMode | undefined
  readonly usePosixPty?: boolean | undefined
  readonly ptySpawnDriver?: PtySpawnDriverFn | undefined
  /**
   * Injectable process backend (defaults to sanitized `child_process.spawn`, or
   * `spawnPythonPosixPty` when `usePosixPty: true`).
   */
  readonly backend?: AcpTerminalProcessBackend | undefined
  /**
   * Optional approval gate invoked before spawning a terminal command.
   */
  readonly requestApproval?:
    | ((
        req: AcpTerminalApprovalRequest
      ) => Effect.Effect<{ readonly approved: boolean; readonly reason?: string | undefined }>)
    | undefined
}

export interface AcpTerminalBridgeAttachment {
  readonly capability: boolean
  readonly getActiveTerminalCount: () => number
  readonly listTerminalIds: () => ReadonlyArray<string>
  readonly dispose: Effect.Effect<void>
}

// ---- UTF-8 Boundary-Safe Bounded Output Ring ----

interface BoundedUtf8OutputBuffer {
  readonly push: (chunk: Buffer) => void
  readonly snapshot: () => { readonly output: string; readonly truncated: boolean }
}

const dropIncompleteLeadingUtf8ContinuationBytes = (buf: Buffer): Buffer => {
  let offset = 0
  // UTF-8 continuation bytes have bit pattern 10xxxxxx (0x80..0xBF)
  while (offset < buf.byteLength && (buf[offset]! & 0xc0) === 0x80) {
    offset += 1
  }
  return offset > 0 ? buf.subarray(offset) : buf
}

const createBoundedUtf8OutputBuffer = (byteLimit: number): BoundedUtf8OutputBuffer => {
  const limit = Math.max(0, Math.floor(byteLimit))
  let buf: Buffer = Buffer.alloc(0)
  let truncated = false

  return {
    push: (chunk: Buffer) => {
      if (chunk.byteLength === 0) return
      if (limit === 0) {
        truncated = true
        return
      }
      if (buf.byteLength + chunk.byteLength <= limit) {
        buf = buf.byteLength === 0 ? Buffer.from(chunk) : Buffer.concat([buf, chunk])
        return
      }
      truncated = true
      if (chunk.byteLength >= limit) {
        const sliced = chunk.subarray(chunk.byteLength - limit)
        buf = Buffer.from(dropIncompleteLeadingUtf8ContinuationBytes(sliced))
        return
      }
      const combined = Buffer.concat([buf, chunk])
      const sliced = combined.subarray(combined.byteLength - limit)
      buf = Buffer.from(dropIncompleteLeadingUtf8ContinuationBytes(sliced))
    },
    snapshot: () => ({
      output: buf.toString("utf8"),
      truncated
    })
  }
}

// ---- Default Backends ----

const makeChildProcessBackend = (): AcpTerminalProcessBackend => (spec) =>
  Effect.try({
    try: () => {
      const child = spawn(spec.command, [...spec.args], {
        cwd: spec.cwd,
        env: spec.env as NodeJS.ProcessEnv,
        stdio: ["ignore", "pipe", "pipe"]
      })

      const outListeners = new Set<(chunk: Buffer) => void>()
      const exitListeners = new Set<(status: AcpTerminalExitStatus) => void>()
      let exitedStatus: AcpTerminalExitStatus | null = null

      const emitChunk = (chunk: Buffer) => {
        for (const l of outListeners) l(chunk)
      }
      const emitExit = (status: AcpTerminalExitStatus) => {
        if (exitedStatus !== null) return
        exitedStatus = status
        for (const l of exitListeners) l(status)
        outListeners.clear()
        exitListeners.clear()
      }

      child.stdout.on("data", (c: Buffer) => emitChunk(Buffer.isBuffer(c) ? c : Buffer.from(c)))
      child.stderr.on("data", (c: Buffer) => emitChunk(Buffer.isBuffer(c) ? c : Buffer.from(c)))
      child.on("error", (err) => {
        emitChunk(Buffer.from(`${err.message}\n`, "utf8"))
        emitExit({ exitCode: 127, signal: null })
      })
      child.on("close", (code, signal) => {
        emitExit({ exitCode: code, signal })
      })

      return {
        pid: child.pid ?? null,
        onOutput: (listener) => {
          if (exitedStatus !== null) return () => undefined
          outListeners.add(listener)
          return () => {
            outListeners.delete(listener)
          }
        },
        onExit: (listener) => {
          if (exitedStatus !== null) {
            listener(exitedStatus)
            return () => undefined
          }
          exitListeners.add(listener)
          return () => {
            exitListeners.delete(listener)
          }
        },
        kill: (signal: NodeJS.Signals = "SIGTERM") => {
          if (exitedStatus !== null) return
          try {
            child.kill(signal)
          } catch {
            // already exited
          }
        }
      }
    },
    catch: (cause) =>
      AcpProtocolError.internalError(
        `Failed to spawn terminal command '${spec.command}': ${cause instanceof Error ? cause.message : String(cause)}`
      )
  })

const makePosixPtyBackend = (spawnDriver: PtySpawnDriverFn): AcpTerminalProcessBackend => (spec) =>
  Effect.try({
    try: () => {
      const pty = spawnDriver({
        shell: spec.command,
        shellArgs: spec.args,
        cwd: spec.cwd,
        cols: 120,
        rows: 36,
        env: spec.env
      })
      return {
        pid: pty.pid,
        onOutput: (listener) => pty.onData((text) => listener(Buffer.from(text, "utf8"))),
        onExit: (listener) => pty.onExit((exitCode, signal) => listener({ exitCode, signal })),
        kill: (signal = "SIGTERM") => pty.kill(signal)
      }
    },
    catch: (cause) =>
      AcpProtocolError.internalError(
        `Failed to spawn PTY terminal command '${spec.command}': ${cause instanceof Error ? cause.message : String(cause)}`
      )
  })

// ---- Helpers ----

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/

const isTerminalDisabledByPolicy = (
  policy: ManagedPolicySummary | ManagedPolicyDocument | null | undefined,
  runtimeMode: ManagedRuntimeMode | undefined
): { readonly blocked: boolean; readonly reason?: string | undefined } => {
  const effectiveMode = clampRuntimeModeToPolicy(runtimeMode ?? "ask", policy?.maxRuntimeMode)
  if (effectiveMode === "plan") {
    return {
      blocked: true,
      reason: "Terminal execution is disabled in read-only 'plan' mode"
    }
  }
  if (
    isSettingLockedByPolicy("terminal", policy?.lockedSettings) ||
    isSettingLockedByPolicy("terminal.exec", policy?.lockedSettings)
  ) {
    return {
      blocked: true,
      reason: "Terminal execution is locked by organization managed policy"
    }
  }
  return { blocked: false }
}

export const buildTerminalBridgeClientCapability = (
  options: Pick<AcpTerminalBridgeOptions, "enabled" | "managedPolicy" | "runtimeMode">
): boolean => {
  if (options.enabled === false) return false
  return !isTerminalDisabledByPolicy(options.managedPolicy, options.runtimeMode).blocked
}

/**
 * Resolves and strictly confines a requested `cwd` to `workspaceRoot`, rejecting
 * `../` traversal, outside-workspace paths, symlink escapes, and non-directory targets.
 */
const resolveConfinedCwd = (
  workspaceRoot: string,
  rawCwd: string | null | undefined
): Effect.Effect<string, AcpProtocolError> =>
  Effect.tryPromise({
    try: async () => {
      let realRoot: string
      try {
        realRoot = await fs.realpath(workspaceRoot)
      } catch {
        throw AcpProtocolError.resourceNotFound(
          `Workspace root '${workspaceRoot}' is unavailable`
        )
      }

      if (rawCwd === undefined || rawCwd === null || rawCwd.trim().length === 0) {
        return realRoot
      }

      if (rawCwd.includes("\0") || CONTROL_CHAR_RE.test(rawCwd)) {
        throw AcpProtocolError.invalidParams("Terminal 'cwd' contains invalid control characters")
      }
      if (rawCwd.includes("\\")) {
        throw AcpProtocolError.invalidParams("Backslashes are not permitted in terminal 'cwd'")
      }

      const trimmed = rawCwd.trim()
      if (trimmed.split("/").includes("..")) {
        throw AcpProtocolError.invalidParams("Path traversal ('..') is forbidden in terminal 'cwd'")
      }

      const resolvedWorkspaceRoot = path.resolve(workspaceRoot)
      let candidate: string
      if (path.isAbsolute(trimmed)) {
        const normAbs = path.resolve(trimmed)
        if (isInsideRealRoot(realRoot, normAbs, { allowEqual: true })) {
          candidate = normAbs
        } else if (isInsideRealRoot(resolvedWorkspaceRoot, normAbs, { allowEqual: true })) {
          const rel = path.relative(resolvedWorkspaceRoot, normAbs)
          candidate = rel.length > 0 ? path.resolve(realRoot, rel) : realRoot
        } else {
          throw AcpProtocolError.invalidParams(
            `Terminal cwd '${trimmed}' escapes workspace root`
          )
        }
      } else {
        candidate = path.resolve(realRoot, trimmed)
        if (!isInsideRealRoot(realRoot, candidate, { allowEqual: true })) {
          throw AcpProtocolError.invalidParams(
            `Terminal cwd '${trimmed}' escapes workspace root`
          )
        }
      }

      let realCandidate: string
      try {
        realCandidate = await fs.realpath(candidate)
      } catch {
        throw AcpProtocolError.resourceNotFound(`Terminal cwd does not exist: ${trimmed}`)
      }

      if (!isInsideRealRoot(realRoot, realCandidate, { allowEqual: true })) {
        throw AcpProtocolError.invalidParams(
          `Terminal cwd '${trimmed}' resolves via symlink outside workspace root`
        )
      }

      const st = await fs.stat(realCandidate)
      if (!st.isDirectory()) {
        throw AcpProtocolError.invalidParams(`Terminal cwd '${trimmed}' is not a directory`)
      }

      return realCandidate
    },
    catch: (err) =>
      err instanceof AcpProtocolError
        ? err
        : AcpProtocolError.internalError(
            `Failed to resolve terminal cwd: ${err instanceof Error ? err.message : String(err)}`
          )
  })

// ---- Terminal Entry & Attachment ----

interface ManagedTerminalEntry {
  readonly terminalId: string
  readonly sessionId: string
  readonly process: AcpTerminalProcessHandle
  readonly buffer: BoundedUtf8OutputBuffer
  readonly exitDeferred: Deferred.Deferred<AcpTerminalExitStatus>
  readonly unsubOutput: () => void
  readonly unsubExit: () => void
  exitStatus: AcpTerminalExitStatus | null
  killTimer: ReturnType<typeof setTimeout> | null
  released: boolean
}

/**
 * Attaches all 5 official ACP client terminal methods (`terminal/create`, `terminal/output`,
 * `terminal/wait_for_exit`, `terminal/kill`, `terminal/release`) to an `AcpClient`,
 * with automatic `Scope` cleanup when the session/client closes.
 */
export const attachAcpTerminalBridge = (
  client: AcpClient,
  options: AcpTerminalBridgeOptions
): Effect.Effect<AcpTerminalBridgeAttachment, never, Scope.Scope> =>
  Effect.gen(function* () {
    const capability = buildTerminalBridgeClientCapability(options)
    const maxConcurrent = Math.max(
      1,
      options.maxConcurrentTerminals ?? DEFAULT_ACP_MAX_CONCURRENT_TERMINALS
    )
    const maxByteLimit = Math.max(
      1,
      options.maxOutputByteLimit ?? MAX_ACP_TERMINAL_OUTPUT_BYTE_LIMIT
    )
    const defaultByteLimit = Math.min(
      maxByteLimit,
      Math.max(1, options.defaultOutputByteLimit ?? DEFAULT_ACP_TERMINAL_OUTPUT_BYTE_LIMIT)
    )
    const killGraceMs = Math.max(20, options.killGraceMs ?? DEFAULT_KILL_GRACE_MS)
    const backend: AcpTerminalProcessBackend =
      options.backend ??
      (options.usePosixPty
        ? makePosixPtyBackend(options.ptySpawnDriver ?? spawnPythonPosixPty)
        : makeChildProcessBackend())

    const terminals = new Map<string, ManagedTerminalEntry>()
    let counter = 0

    const killEntryProcess = (entry: ManagedTerminalEntry): void => {
      if (entry.exitStatus !== null) return
      entry.process.kill("SIGTERM")
      if (entry.killTimer === null) {
        entry.killTimer = setTimeout(() => {
          entry.killTimer = null
          if (entry.exitStatus === null) {
            entry.process.kill("SIGKILL")
          }
        }, killGraceMs)
        entry.killTimer.unref?.()
      }
    }

    const releaseEntry = (entry: ManagedTerminalEntry): void => {
      if (entry.released) return
      entry.released = true
      terminals.delete(entry.terminalId)
      killEntryProcess(entry)
      if (entry.killTimer !== null && entry.exitStatus !== null) {
        clearTimeout(entry.killTimer)
        entry.killTimer = null
      }
      entry.unsubOutput()
      entry.unsubExit()
      if (entry.exitStatus === null) {
        Deferred.doneUnsafe(entry.exitDeferred, Exit.succeed({ exitCode: null, signal: "SIGTERM" }))
      }
    }

    const lookupEntry = (
      rawParams: unknown,
      methodName: string
    ): Effect.Effect<ManagedTerminalEntry, AcpProtocolError> =>
      Effect.suspend(() => {
        const rec = asRecord(rawParams)
        const sessionId = typeof rec?.["sessionId"] === "string" ? rec["sessionId"].trim() : ""
        const terminalId = typeof rec?.["terminalId"] === "string" ? rec["terminalId"].trim() : ""
        if (sessionId.length === 0 || terminalId.length === 0) {
          return Effect.fail(
            AcpProtocolError.invalidParams(
              `${methodName} requires non-empty string 'sessionId' and 'terminalId'`
            )
          )
        }
        const entry = terminals.get(terminalId)
        if (!entry || entry.sessionId !== sessionId) {
          return Effect.fail(
            AcpProtocolError.resourceNotFound(
              `Terminal '${terminalId}' not found for session '${sessionId}'`
            )
          )
        }
        return Effect.succeed(entry)
      })

    const handleCreate = (rawParams: unknown): Effect.Effect<unknown, AcpError> =>
      Effect.gen(function* () {
        if (!capability) {
          const policyBlock = isTerminalDisabledByPolicy(
            options.managedPolicy,
            options.runtimeMode
          )
          return yield* Effect.fail(
            AcpProtocolError.invalidParams(
              policyBlock.reason ?? "Client terminal capability is disabled"
            )
          )
        }

        const rec = asRecord(rawParams)
        if (!rec) {
          return yield* Effect.fail(
            AcpProtocolError.invalidParams("terminal/create params must be an object")
          )
        }

        const sessionId = typeof rec["sessionId"] === "string" ? rec["sessionId"].trim() : ""
        const command = typeof rec["command"] === "string" ? rec["command"].trim() : ""
        if (sessionId.length === 0 || command.length === 0) {
          return yield* Effect.fail(
            AcpProtocolError.invalidParams(
              "terminal/create requires non-empty string 'sessionId' and 'command'"
            )
          )
        }

        let args: ReadonlyArray<string> = []
        if (rec["args"] !== undefined && rec["args"] !== null) {
          if (!Array.isArray(rec["args"]) || !rec["args"].every((a) => typeof a === "string")) {
            return yield* Effect.fail(
              AcpProtocolError.invalidParams("terminal/create 'args' must be an array of strings")
            )
          }
          args = rec["args"] as ReadonlyArray<string>
        }

        let outputByteLimit = defaultByteLimit
        if (rec["outputByteLimit"] !== undefined && rec["outputByteLimit"] !== null) {
          if (
            typeof rec["outputByteLimit"] !== "number" ||
            !Number.isInteger(rec["outputByteLimit"]) ||
            rec["outputByteLimit"] < 0
          ) {
            return yield* Effect.fail(
              AcpProtocolError.invalidParams(
                "terminal/create 'outputByteLimit' must be a non-negative integer"
              )
            )
          }
          outputByteLimit = Math.min(rec["outputByteLimit"], maxByteLimit)
        }

        if (terminals.size >= maxConcurrent) {
          return yield* Effect.fail(
            AcpProtocolError.resourceLimitExceeded(
              `Maximum concurrent terminals reached (${maxConcurrent})`
            )
          )
        }

        const rawCwd =
          rec["cwd"] === undefined || rec["cwd"] === null
            ? undefined
            : typeof rec["cwd"] === "string"
              ? rec["cwd"]
              : null
        if (rawCwd === null) {
          return yield* Effect.fail(
            AcpProtocolError.invalidParams("terminal/create 'cwd' must be a string or null")
          )
        }

        const confinedCwd = yield* resolveConfinedCwd(options.workspaceRoot, rawCwd)
        const extraEnv = normalizeEnvToMap(rec["env"]) ?? {}

        if (options.requestApproval) {
          const approval = yield* options.requestApproval({
            sessionId,
            command,
            args,
            cwd: confinedCwd,
            envKeys: Object.keys(extraEnv)
          })
          if (!approval.approved) {
            return yield* Effect.fail(
              AcpProtocolError.invalidParams(
                approval.reason ?? `Terminal command '${command}' was denied by approval policy`
              )
            )
          }
        }

        // Re-check cap after async approval
        if (terminals.size >= maxConcurrent) {
          return yield* Effect.fail(
            AcpProtocolError.resourceLimitExceeded(
              `Maximum concurrent terminals reached (${maxConcurrent})`
            )
          )
        }

        counter += 1
        const terminalId = `acp_term_${counter}_${randomBytes(4).toString("hex")}`
        const sanitizedEnv = buildSanitizedChildEnv(
          options.baseEnv ?? process.env,
          {
            SSH_CONNECTION: "1",
            GIT_TERMINAL_PROMPT: "0",
            ...extraEnv
          },
          { stripGoogleAppCredentials: true }
        )

        const proc = yield* backend({
          sessionId,
          terminalId,
          command,
          args,
          cwd: confinedCwd,
          env: sanitizedEnv
        })

        const buffer = createBoundedUtf8OutputBuffer(outputByteLimit)
        const exitDeferred = yield* Deferred.make<AcpTerminalExitStatus>()

        const entry: ManagedTerminalEntry = {
          terminalId,
          sessionId,
          process: proc,
          buffer,
          exitDeferred,
          unsubOutput: () => undefined,
          unsubExit: () => undefined,
          exitStatus: null,
          killTimer: null,
          released: false
        }

        const unsubOutput = proc.onOutput((chunk) => {
          if (!entry.released) {
            entry.buffer.push(chunk)
          }
        })
        const unsubExit = proc.onExit((status) => {
          if (entry.killTimer !== null) {
            clearTimeout(entry.killTimer)
            entry.killTimer = null
          }
          entry.exitStatus = status
          Deferred.doneUnsafe(entry.exitDeferred, Exit.succeed(status))
        })

        ;(entry as { unsubOutput: () => void }).unsubOutput = unsubOutput
        ;(entry as { unsubExit: () => void }).unsubExit = unsubExit
        terminals.set(terminalId, entry)

        return { terminalId }
      })

    const handleOutput = (rawParams: unknown): Effect.Effect<unknown, AcpError> =>
      lookupEntry(rawParams, CLIENT_METHODS.terminal_output).pipe(
        Effect.map((entry) => {
          const snap = entry.buffer.snapshot()
          return {
            output: snap.output,
            truncated: snap.truncated,
            ...(entry.exitStatus !== null ? { exitStatus: entry.exitStatus } : {})
          }
        })
      )

    const handleWaitForExit = (rawParams: unknown): Effect.Effect<unknown, AcpError> =>
      lookupEntry(rawParams, CLIENT_METHODS.terminal_wait_for_exit).pipe(
        Effect.flatMap((entry) => Deferred.await(entry.exitDeferred)),
        Effect.map((status) => ({
          exitCode: status.exitCode,
          signal: status.signal
        }))
      )

    const handleKill = (rawParams: unknown): Effect.Effect<unknown, AcpError> =>
      lookupEntry(rawParams, CLIENT_METHODS.terminal_kill).pipe(
        Effect.tap((entry) => Effect.sync(() => killEntryProcess(entry))),
        Effect.as({})
      )

    const handleRelease = (rawParams: unknown): Effect.Effect<unknown, AcpError> =>
      lookupEntry(rawParams, CLIENT_METHODS.terminal_release).pipe(
        Effect.tap((entry) => Effect.sync(() => releaseEntry(entry))),
        Effect.as({})
      )

    const unregCreate = yield* client.registerRequestHandler(
      CLIENT_METHODS.terminal_create,
      handleCreate
    )
    const unregOutput = yield* client.registerRequestHandler(
      CLIENT_METHODS.terminal_output,
      handleOutput
    )
    const unregWait = yield* client.registerRequestHandler(
      CLIENT_METHODS.terminal_wait_for_exit,
      handleWaitForExit
    )
    const unregKill = yield* client.registerRequestHandler(
      CLIENT_METHODS.terminal_kill,
      handleKill
    )
    const unregRelease = yield* client.registerRequestHandler(
      CLIENT_METHODS.terminal_release,
      handleRelease
    )

    const dispose: Effect.Effect<void> = Effect.sync(() => {
      unregCreate()
      unregOutput()
      unregWait()
      unregKill()
      unregRelease()
      for (const entry of [...terminals.values()]) {
        releaseEntry(entry)
      }
      terminals.clear()
    })

    yield* Effect.addFinalizer(() => dispose)

    return {
      capability,
      getActiveTerminalCount: () => terminals.size,
      listTerminalIds: () => Array.from(terminals.keys()),
      dispose
    }
  })
