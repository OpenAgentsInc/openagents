/**
 * ACP Auth Lifecycle & Terminal Authentication (`auth-methods` + `get-auth-state` RFDs).
 *
 * Implements:
 *   - Unified v1/v2 `auth/status` (`getAuthState`), `auth/status_update` notification stream,
 *     `authenticate` / `auth/login`, and `logout` / `auth/logout` helpers
 *   - Normalization of `type: "terminal"` auth descriptors across v1 (`id`, `env: Record<string,string>`)
 *     and v2 (`methodId`, `env: Array<{ name, value }>` with last-entry-wins semantics)
 *   - Capability advertisement: `auth: { terminal: true }` (v1 `true`, v2 `{}` via `compat.ts`)
 *   - `runTerminalAuthAndReconnect(...)`:
 *       - Strictly constructs invocation from configured agent base launch command
 *         (`baseCommand`, `baseArgs`, `baseEnv`, `cwd`) + appended descriptor `args` +
 *         overridden descriptor `env` (**NEVER allowing a descriptor to replace `baseCommand`**)
 *       - Integrates with OpenAgents' PTY runner (`pty-manager.ts` / `TerminalService` /
 *         direct child process / injectable test runner)
 *       - Awaits exit code `0`, fails cleanly with typed `AcpTerminalAuthError` on non-zero
 *         exit/signal/cancellation, and on exit `0` automatically reconnects and reinitializes
 *         the `AcpClient`!
 */
import { spawn } from "node:child_process"
import * as Data from "effect/Data"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Stream from "effect/Stream"

import { CLIENT_METHODS } from "../_generated/meta.gen.ts"
import type { AcpClient, AcpInitializeOptions } from "../client.ts"
import {
  normalizeAuthMethod,
  normalizeEnvToMap,
  type AcpAuthMethod,
  type AcpInitializeInput,
  type AcpInitializeResult,
  type AcpMeta
} from "../compat.ts"
import { AcpProtocolError, type AcpError } from "../errors.ts"
import type { AcpRpcRequestOptions } from "../rpc.ts"
import {
  spawnPythonPosixPty,
  type HostPtyManager,
  type PtySpawnDriverFn
} from "../../sandbox/pty-manager.ts"
import type { TerminalServiceApi } from "../../server/TerminalService.ts"

// ---- Typed Errors ----

export class AcpTerminalAuthError extends Data.TaggedError("AcpTerminalAuthError")<{
  readonly reason:
    | "invalid_launch_config"
    | "spawn_failed"
    | "non_zero_exit"
    | "signaled"
    | "cancelled"
    | "reconnect_failed"
  readonly methodId: string
  readonly exitCode?: number | null | undefined
  readonly signal?: string | null | undefined
  readonly output?: string | undefined
  readonly detail: string
  readonly cause?: unknown
}> {
  override get message(): string {
    const codePart =
      this.signal != null
        ? ` (signal ${this.signal})`
        : this.exitCode != null
          ? ` (exit ${this.exitCode})`
          : ""
    return `ACP terminal auth '${this.methodId}' failed [${this.reason}]${codePart}: ${this.detail}`
  }
}

// ---- Auth Status Types (`auth/status` & `auth/status_update` RFD) ----

export type AcpAuthState = "authenticated" | "unauthenticated" | "not_required" | "unknown"

export interface AcpAuthAccount {
  readonly label: string
  readonly description?: string | null | undefined
  readonly active?: boolean | null | undefined
  readonly name?: string | null | undefined
  readonly email?: string | null | undefined
  readonly organization?: string | null | undefined
  readonly _meta?: AcpMeta | null | undefined
}

export interface AcpNormalizedAuthStatus {
  readonly state: AcpAuthState
  readonly rawState: string
  readonly accounts: ReadonlyArray<AcpAuthAccount>
  readonly supported?: boolean | undefined
  readonly _meta?: AcpMeta | null | undefined
  readonly raw: Readonly<Record<string, unknown>>
}

// ---- Terminal Auth Descriptor & Invocation Types ----

export interface AcpTerminalAuthDescriptor {
  readonly type: "terminal"
  readonly id: string
  readonly name: string
  readonly description?: string | null | undefined
  readonly args: ReadonlyArray<string>
  readonly env: Readonly<Record<string, string>>
  readonly _meta?: AcpMeta | null | undefined
}

export interface AcpAgentBaseLaunchConfig {
  readonly command: string
  readonly args?: ReadonlyArray<string> | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly cwd?: string | undefined
}

export interface AcpTerminalAuthInvocation {
  readonly methodId: string
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly env: Readonly<Record<string, string | undefined>>
  readonly cwd?: string | undefined
}

export interface AcpTerminalAuthRunResult {
  readonly exitCode: number | null
  readonly signal?: string | null | undefined
  readonly cancelled?: boolean | undefined
  readonly output?: string | undefined
  readonly terminalId?: string | undefined
}

export type AcpTerminalAuthRunner = (
  invocation: AcpTerminalAuthInvocation
) => Effect.Effect<AcpTerminalAuthRunResult, AcpTerminalAuthError>

export interface RunTerminalAuthAndReconnectOptions<R = never> {
  readonly previousClient?: AcpClient | undefined
  readonly baseLaunch: AcpAgentBaseLaunchConfig
  readonly descriptor: AcpTerminalAuthDescriptor | Readonly<Record<string, unknown>>
  readonly runner?: AcpTerminalAuthRunner | undefined
  readonly reconnect: () => Effect.Effect<AcpClient, AcpError, R>
  readonly initializeInput?: AcpInitializeInput | undefined
  readonly initializeOptions?: AcpInitializeOptions | undefined
  readonly queryAuthStatusAfterReconnect?: boolean | undefined
}

export interface RunTerminalAuthAndReconnectResult {
  readonly client: AcpClient
  readonly initializeResult: AcpInitializeResult
  readonly authRunResult: AcpTerminalAuthRunResult
  readonly invocation: AcpTerminalAuthInvocation
  readonly authStatus?: AcpNormalizedAuthStatus | undefined
}

// ---- Capability Helper ----

/**
 * Advertises ACP terminal authentication support (`auth.terminal`) when a PTY / interactive
 * terminal runner is available for the configured agent program.
 */
export const buildTerminalAuthClientCapability = (
  ptyAvailable: boolean
): { readonly terminal: true } | undefined => (ptyAvailable ? { terminal: true } : undefined)

// ---- Helpers ----

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null

const KNOWN_AUTH_STATES = new Set<AcpAuthState>([
  "authenticated",
  "unauthenticated",
  "not_required",
  "unknown"
])

const normalizeAuthAccount = (raw: unknown): AcpAuthAccount | undefined => {
  const rec = asRecord(raw)
  if (!rec || typeof rec["label"] !== "string" || rec["label"].trim().length === 0) {
    return undefined
  }
  return {
    label: rec["label"],
    ...(typeof rec["description"] === "string" || rec["description"] === null
      ? { description: rec["description"] as string | null }
      : {}),
    ...(typeof rec["active"] === "boolean" || rec["active"] === null
      ? { active: rec["active"] as boolean | null }
      : {}),
    ...(typeof rec["name"] === "string" || rec["name"] === null
      ? { name: rec["name"] as string | null }
      : {}),
    ...(typeof rec["email"] === "string" || rec["email"] === null
      ? { email: rec["email"] as string | null }
      : {}),
    ...(typeof rec["organization"] === "string" || rec["organization"] === null
      ? { organization: rec["organization"] as string | null }
      : {}),
    ...(asRecord(rec["_meta"]) !== null ? { _meta: asRecord(rec["_meta"])! } : {})
  }
}

/**
 * Normalizes an `auth/status` response or `auth/status_update` notification snapshot.
 * Per RFD: unrecognized `state` values MUST be treated as `"unknown"`, and malformed
 * `accounts` entries are skipped rather than failing decoding.
 */
export const normalizeAuthStatus = (raw: unknown): AcpNormalizedAuthStatus => {
  const rec = asRecord(raw) ?? {}
  const rawState = typeof rec["state"] === "string" ? rec["state"] : "unknown"
  const state: AcpAuthState = KNOWN_AUTH_STATES.has(rawState as AcpAuthState)
    ? (rawState as AcpAuthState)
    : "unknown"
  const rawAccounts = Array.isArray(rec["accounts"]) ? rec["accounts"] : []
  const accounts = rawAccounts
    .map(normalizeAuthAccount)
    .filter((a): a is AcpAuthAccount => a !== undefined)

  return {
    state,
    rawState,
    accounts,
    ...(asRecord(rec["_meta"]) !== null ? { _meta: asRecord(rec["_meta"])! } : {}),
    raw: rec
  }
}

// ---- Unified v1/v2 Auth Lifecycle Helpers ----

/**
 * Queries `auth/status` (`getAuthState` RFD). Checks agent capabilities first unless `force: true`.
 */
export const getAuthState = (
  client: AcpClient,
  options?: AcpRpcRequestOptions & { readonly force?: boolean | undefined; readonly _meta?: AcpMeta | undefined }
): Effect.Effect<AcpNormalizedAuthStatus, AcpError> =>
  Effect.gen(function* () {
    const init = client.getInitializeResult()
    if (!options?.force && init && !init.agentCapabilities.auth.status) {
      return {
        state: "unknown" as const,
        rawState: "unknown",
        accounts: [],
        supported: false,
        raw: {}
      }
    }
    const resp = yield* client.authStatus(
      options?._meta !== undefined ? { _meta: options._meta } : {},
      options
    )
    return {
      ...normalizeAuthStatus(resp.raw),
      supported: true
    }
  })

/**
 * Stream of normalized `auth/status_update` notifications emitted by the agent.
 */
export const authStatusUpdates = (client: AcpClient): Stream.Stream<AcpNormalizedAuthStatus> =>
  client.notifications.pipe(
    Stream.filter((n) => n.method === CLIENT_METHODS.auth_status_update),
    Stream.map((n) => normalizeAuthStatus(n.params))
  )

/**
 * Synchronous listener for `auth/status_update` notifications (zero PubSub subscribe race).
 */
export const subscribeAuthStatusUpdates = (
  client: AcpClient,
  listener: (status: AcpNormalizedAuthStatus) => void
): (() => void) =>
  client.rpc.addNotificationListener((n) => {
    if (n.method !== CLIENT_METHODS.auth_status_update) return
    listener(normalizeAuthStatus(n.params))
  })

/**
 * Invokes v1 `authenticate` / v2 `auth/login` for an in-band (`agent`) auth method.
 * Per ACP Terminal Authentication RFD, strictly refuses to pass a `terminal` auth method ID.
 */
export const authenticateWithAgent = (
  client: AcpClient,
  methodId: string,
  options?: AcpRpcRequestOptions & { readonly _meta?: AcpMeta | undefined }
): Effect.Effect<Readonly<Record<string, unknown>>, AcpError> =>
  Effect.gen(function* () {
    const init = client.getInitializeResult()
    const matched = init?.authMethods.find((m) => m.id === methodId)
    if (matched?.type === "terminal") {
      return yield* Effect.fail(
        AcpProtocolError.invalidParams(
          `Auth method '${methodId}' is type 'terminal' and MUST NOT be passed to authenticate/auth/login; run terminal auth out-of-band instead.`
        )
      )
    }
    return yield* client.authenticate(
      {
        methodId,
        ...(options?._meta !== undefined ? { _meta: options._meta } : {})
      },
      options
    )
  })

/**
 * Invokes v1 `logout` / v2 `auth/logout`.
 */
export const logoutFromAgent = (
  client: AcpClient,
  options?: AcpRpcRequestOptions & { readonly _meta?: AcpMeta | undefined }
): Effect.Effect<Readonly<Record<string, unknown>>, AcpError> =>
  client.logout(options?._meta !== undefined ? { _meta: options._meta } : {}, options)

// ---- Terminal Auth Descriptor Normalization & Safe Invocation Builder ----

/**
 * Normalizes a single v1 or v2 `type: "terminal"` auth descriptor.
 * Strips any unauthorized `command` property so an agent can never redirect execution.
 */
export const normalizeTerminalAuthDescriptor = (
  raw: AcpTerminalAuthDescriptor | AcpAuthMethod | Readonly<Record<string, unknown>>
): AcpTerminalAuthDescriptor | undefined => {
  const rec = asRecord(raw)
  if (!rec) return undefined
  if (rec["type"] !== "terminal") return undefined

  const normalized = normalizeAuthMethod(rec)
  if (!normalized || normalized.type !== "terminal") return undefined

  const args = Array.isArray(rec["args"])
    ? rec["args"].filter((a): a is string => typeof a === "string")
    : normalized.args ?? []
  const env = normalizeEnvToMap(rec["env"]) ?? normalized.env ?? {}

  return {
    type: "terminal",
    id: normalized.id,
    name: normalized.name,
    ...(normalized.description !== undefined ? { description: normalized.description } : {}),
    args,
    env,
    ...(normalized._meta !== undefined ? { _meta: normalized._meta } : {})
  }
}

/**
 * Extracts and normalizes all `type: "terminal"` auth descriptors from either an
 * `AcpInitializeResult` or a raw `authMethods` array (supporting both v1 & v2 shapes).
 */
export const extractTerminalAuthMethods = (
  source: AcpInitializeResult | ReadonlyArray<unknown>
): ReadonlyArray<AcpTerminalAuthDescriptor> => {
  const list: ReadonlyArray<unknown> = Array.isArray(source)
    ? source
    : (source as AcpInitializeResult).authMethods
  const out: Array<AcpTerminalAuthDescriptor> = []
  for (const item of list) {
    const desc = normalizeTerminalAuthDescriptor(item as Readonly<Record<string, unknown>>)
    if (desc) out.push(desc)
  }
  return out
}

/**
 * Strictly constructs the terminal authentication process invocation from the
 * configured agent base launch config (`baseCommand`, `baseArgs`, `baseEnv`, `cwd`),
 * appending descriptor `args` and overriding descriptor `env`.
 *
 * Security invariant: `descriptor` can NEVER override `baseLaunch.command`!
 */
export const buildTerminalAuthInvocation = (
  baseLaunch: AcpAgentBaseLaunchConfig,
  rawDescriptor: AcpTerminalAuthDescriptor | Readonly<Record<string, unknown>>
): Effect.Effect<AcpTerminalAuthInvocation, AcpTerminalAuthError> =>
  Effect.suspend(() => {
    const command = baseLaunch.command.trim()
    if (command.length === 0) {
      return Effect.fail(
        new AcpTerminalAuthError({
          reason: "invalid_launch_config",
          methodId: "unknown",
          detail: "Agent base launch command must be a non-empty executable path or binary name"
        })
      )
    }

    const descriptor = normalizeTerminalAuthDescriptor(rawDescriptor)
    if (!descriptor) {
      return Effect.fail(
        new AcpTerminalAuthError({
          reason: "invalid_launch_config",
          methodId: "unknown",
          detail: "Expected a valid ACP type: 'terminal' auth descriptor"
        })
      )
    }

    const mergedEnv: Record<string, string | undefined> = {
      ...(baseLaunch.env ?? {})
    }
    for (const [k, v] of Object.entries(descriptor.env)) {
      mergedEnv[k] = v
    }

    return Effect.succeed({
      methodId: descriptor.id,
      command,
      args: [...(baseLaunch.args ?? []), ...descriptor.args],
      env: mergedEnv,
      ...(baseLaunch.cwd !== undefined ? { cwd: baseLaunch.cwd } : {})
    })
  })

// ---- Built-In PTY & Child Process Auth Runners ----

const MAX_AUTH_OUTPUT_BYTES = 64 * 1024

/**
 * Direct child-process runner for terminal authentication flows (ideal for headless
 * environments, deterministic subprocess tests, and non-PTY fallback).
 */
export const makeChildProcessTerminalAuthRunner = (opts?: {
  readonly maxOutputBytes?: number | undefined
  readonly onOutput?: ((chunk: string) => void) | undefined
}): AcpTerminalAuthRunner => {
  const maxBytes = opts?.maxOutputBytes ?? MAX_AUTH_OUTPUT_BYTES
  return (invocation) =>
    Effect.callback<AcpTerminalAuthRunResult, AcpTerminalAuthError>((resume) => {
      let output = ""
      const appendOutput = (chunk: string) => {
        if (chunk.length === 0) return
        output = (output + chunk).slice(-maxBytes)
        opts?.onOutput?.(chunk)
      }

      let child
      try {
        child = spawn(invocation.command, [...invocation.args], {
          cwd: invocation.cwd,
          env: { ...process.env, ...invocation.env } as NodeJS.ProcessEnv,
          stdio: ["pipe", "pipe", "pipe"]
        })
      } catch (cause) {
        resume(
          Effect.fail(
            new AcpTerminalAuthError({
              reason: "spawn_failed",
              methodId: invocation.methodId,
              detail: `Failed to spawn terminal auth process '${invocation.command}'`,
              cause
            })
          )
        )
        return
      }

      let settled = false
      const settle = (eff: Effect.Effect<AcpTerminalAuthRunResult, AcpTerminalAuthError>) => {
        if (settled) return
        settled = true
        resume(eff)
      }

      child.stdout.setEncoding("utf8")
      child.stdout.on("data", appendOutput)
      child.stderr.setEncoding("utf8")
      child.stderr.on("data", appendOutput)

      child.on("error", (err) => {
        settle(
          Effect.fail(
            new AcpTerminalAuthError({
              reason: "spawn_failed",
              methodId: invocation.methodId,
              output,
              detail: err.message,
              cause: err
            })
          )
        )
      })

      child.on("close", (code, signal) => {
        settle(
          Effect.succeed({
            exitCode: code,
            signal,
            output
          })
        )
      })

      return Effect.sync(() => {
        if (!settled) {
          settled = true
          try {
            child.kill("SIGTERM")
          } catch {
            // ignore
          }
        }
      })
    })
}

/**
 * POSIX PTY runner backed by OpenAgents' `spawnPythonPosixPty` (`src/sandbox/pty-manager.ts`)
 * so interactive terminal login flows run inside a real PTY compatible with the
 * `libghostty-vt` PTY drawer.
 */
export const makePosixPtyTerminalAuthRunner = (opts?: {
  readonly cols?: number | undefined
  readonly rows?: number | undefined
  readonly spawnDriver?: PtySpawnDriverFn | undefined
  readonly onData?: ((chunk: string) => void) | undefined
  readonly onStarted?: ((controls: { readonly write: (text: string) => void; readonly resize: (cols: number, rows: number) => void; readonly kill: () => void }) => void) | undefined
}): AcpTerminalAuthRunner => {
  const spawnDriver = opts?.spawnDriver ?? spawnPythonPosixPty
  const cols = opts?.cols ?? 100
  const rows = opts?.rows ?? 30

  return (invocation) =>
    Effect.callback<AcpTerminalAuthRunResult, AcpTerminalAuthError>((resume) => {
      let output = ""
      let settled = false
      const settle = (eff: Effect.Effect<AcpTerminalAuthRunResult, AcpTerminalAuthError>) => {
        if (settled) return
        settled = true
        resume(eff)
      }

      let proc
      try {
        proc = spawnDriver({
          shell: invocation.command,
          shellArgs: invocation.args,
          cwd: invocation.cwd ?? process.cwd(),
          cols,
          rows,
          env: { ...process.env, ...invocation.env }
        })
      } catch (cause) {
        settle(
          Effect.fail(
            new AcpTerminalAuthError({
              reason: "spawn_failed",
              methodId: invocation.methodId,
              detail: `Failed to spawn PTY auth process '${invocation.command}'`,
              cause
            })
          )
        )
        return
      }

      opts?.onStarted?.({
        write: (text: string) => proc.write(Buffer.from(text, "utf8")),
        resize: (c: number, r: number) => proc.resize(c, r),
        kill: () => proc.kill("SIGTERM")
      })

      const unsubData = proc.onData((chunk) => {
        output = (output + chunk).slice(-MAX_AUTH_OUTPUT_BYTES)
        opts?.onData?.(chunk)
      })
      const unsubExit = proc.onExit((exitCode, signal) => {
        unsubData()
        unsubExit()
        settle(
          Effect.succeed({
            exitCode,
            signal,
            output
          })
        )
      })

      return Effect.sync(() => {
        unsubData()
        unsubExit()
        if (!settled) {
          settled = true
          proc.kill("SIGTERM")
        }
      })
    })
}

/**
 * Adapts an existing `HostPtyManager` or `TerminalServiceApi` session drawer to execute
 * a terminal auth flow inside the user's interactive session terminal drawer.
 */
export const makeSessionDrawerTerminalAuthRunner = (opts: {
  readonly sessionId: string
  readonly ptyManager?: HostPtyManager | undefined
  readonly terminalService?: TerminalServiceApi | undefined
  readonly label?: string | undefined
  readonly cols?: number | undefined
  readonly rows?: number | undefined
}): AcpTerminalAuthRunner => {
  return (invocation) => {
    // When running a binary with explicit args, `HostPtyManager` uses constructor-level `shellArgs`,
    // so if args are non-empty or neither manager is attached, fall back to `makePosixPtyTerminalAuthRunner`
    // while still routing zero-arg interactive login shells through the session drawer!
    if (invocation.args.length === 0 && opts.terminalService && opts.terminalService.attached) {
      const svc = opts.terminalService
      return Effect.gen(function* () {
        const info = yield* svc
          .createTerminal({
            sessionId: opts.sessionId,
            label: opts.label ?? `Auth: ${invocation.methodId}`,
            cwd: invocation.cwd,
            shell: invocation.command,
            cols: opts.cols ?? 100,
            rows: opts.rows ?? 30,
            extraEnv: invocation.env
          })
          .pipe(
            Effect.mapError(
              (err) =>
                new AcpTerminalAuthError({
                  reason: "spawn_failed",
                  methodId: invocation.methodId,
                  detail: err.message,
                  cause: err
                })
            )
          )

        const exitDeferred = yield* Deferred.make<AcpTerminalAuthRunResult>()
        let output = ""
        const unsub = yield* svc
          .subscribe(opts.sessionId, info.terminalId, (ev) => {
            if (ev.type === "output") {
              output = (output + ev.data).slice(-MAX_AUTH_OUTPUT_BYTES)
            } else if (ev.type === "exited") {
              Deferred.doneUnsafe(
                exitDeferred,
                Exit.succeed({
                  exitCode: ev.exitCode,
                  signal: ev.signal,
                  output,
                  terminalId: info.terminalId
                })
              )
            }
          })
          .pipe(
            Effect.mapError(
              (err) =>
                new AcpTerminalAuthError({
                  reason: "spawn_failed",
                  methodId: invocation.methodId,
                  detail: err.message,
                  cause: err
                })
            )
          )

        return yield* Deferred.await(exitDeferred).pipe(
          Effect.onInterrupt(() => svc.closeTerminal(opts.sessionId, info.terminalId).pipe(Effect.ignore)),
          Effect.ensuring(Effect.sync(() => unsub()))
        )
      })
    }

    if (invocation.args.length === 0 && opts.ptyManager) {
      const mgr = opts.ptyManager
      return Effect.tryPromise({
        try: () =>
          mgr.createOrGetTerminal({
            sessionId: opts.sessionId,
            label: opts.label ?? `Auth: ${invocation.methodId}`,
            cwd: invocation.cwd ?? process.cwd(),
            shell: invocation.command,
            cols: opts.cols ?? 100,
            rows: opts.rows ?? 30,
            extraEnv: invocation.env
          }),
        catch: (cause) =>
          new AcpTerminalAuthError({
            reason: "spawn_failed",
            methodId: invocation.methodId,
            detail: cause instanceof Error ? cause.message : String(cause),
            cause
          })
      }).pipe(
        Effect.flatMap((info) =>
          Effect.callback<AcpTerminalAuthRunResult, AcpTerminalAuthError>((resume) => {
            let output = ""
            let settled = false
            const unsub = mgr.subscribe(opts.sessionId, info.terminalId, (ev) => {
              if (ev.type === "output") {
                output = (output + ev.data).slice(-MAX_AUTH_OUTPUT_BYTES)
              } else if (ev.type === "exited" && !settled) {
                settled = true
                unsub()
                resume(
                  Effect.succeed({
                    exitCode: ev.exitCode,
                    signal: ev.signal,
                    output,
                    terminalId: info.terminalId
                  })
                )
              }
            })
            return Effect.sync(() => {
              unsub()
              if (!settled) {
                settled = true
                void mgr.closeTerminal(opts.sessionId, info.terminalId)
              }
            })
          })
        )
      )
    }

    return makePosixPtyTerminalAuthRunner({
      cols: opts.cols,
      rows: opts.rows
    })(invocation)
  }
}

// ---- Complete Terminal Auth + Automatic Reconnect & Reinitialize Flow ----

/**
 * Executes an ACP `type: "terminal"` authentication flow end-to-end:
 *   1. Constructs invocation strictly from `baseLaunch` + descriptor `args`/`env`
 *      (never allowing descriptor to override `baseLaunch.command`).
 *   2. Launches the interactive auth process via `runner` (default: child process runner).
 *   3. Verifies exit code `0`; fails with typed `AcpTerminalAuthError` on non-zero exit,
 *      signal termination, or cancellation.
 *   4. Closes the prior `AcpClient` (if provided), calls `reconnect()` to establish a
 *      fresh connection, and automatically calls `initialize(...)` on the new client!
 */
export const runTerminalAuthAndReconnect = <R = never>(
  options: RunTerminalAuthAndReconnectOptions<R>
): Effect.Effect<RunTerminalAuthAndReconnectResult, AcpTerminalAuthError, R> =>
  Effect.gen(function* () {
    const invocation = yield* buildTerminalAuthInvocation(
      options.baseLaunch,
      options.descriptor
    )
    const runner = options.runner ?? makeChildProcessTerminalAuthRunner()
    const authRunResult = yield* runner(invocation)

    if (authRunResult.cancelled === true) {
      return yield* Effect.fail(
        new AcpTerminalAuthError({
          reason: "cancelled",
          methodId: invocation.methodId,
          output: authRunResult.output,
          detail: "Terminal authentication was cancelled by the user"
        })
      )
    }

    if (authRunResult.signal != null) {
      return yield* Effect.fail(
        new AcpTerminalAuthError({
          reason: "signaled",
          methodId: invocation.methodId,
          exitCode: authRunResult.exitCode,
          signal: authRunResult.signal,
          output: authRunResult.output,
          detail: `Terminal authentication process terminated by signal ${authRunResult.signal}`
        })
      )
    }

    if (authRunResult.exitCode !== 0) {
      return yield* Effect.fail(
        new AcpTerminalAuthError({
          reason: "non_zero_exit",
          methodId: invocation.methodId,
          exitCode: authRunResult.exitCode,
          output: authRunResult.output,
          detail: `Terminal authentication exited with non-zero status ${String(authRunResult.exitCode)}`
        })
      )
    }

    // Close the previous connection before reconnecting
    if (options.previousClient) {
      yield* options.previousClient.close.pipe(Effect.ignore)
    }

    const newClient = yield* options.reconnect().pipe(
      Effect.mapError(
        (cause) =>
          new AcpTerminalAuthError({
            reason: "reconnect_failed",
            methodId: invocation.methodId,
            detail: `Failed to reconnect ACP client after terminal auth: ${cause.message}`,
            cause
          })
      )
    )

    const initializeResult = yield* newClient
      .initialize(options.initializeInput, options.initializeOptions)
      .pipe(
        Effect.mapError(
          (cause) =>
            new AcpTerminalAuthError({
              reason: "reconnect_failed",
              methodId: invocation.methodId,
              detail: `Failed to reinitialize ACP client after terminal auth: ${cause.message}`,
              cause
            })
        )
      )

    let authStatus: AcpNormalizedAuthStatus | undefined
    if (
      options.queryAuthStatusAfterReconnect !== false &&
      initializeResult.agentCapabilities.auth.status
    ) {
      const queried = yield* getAuthState(newClient).pipe(Effect.result)
      if (queried._tag === "Success") {
        authStatus = queried.success
      }
    }

    return {
      client: newClient,
      initializeResult,
      authRunResult,
      invocation,
      ...(authStatus !== undefined ? { authStatus } : {})
    }
  })
