/**
 * Declarative lifecycle Hook System — Execution backends (`command`, `http`, `prompt`, `agent`),
 * immutable `HookOnlyCopies` runtime enforcement (`#14929` `PLG-02`), pre-`JSON.parse`
 * `mcpWireGuard` output validation, protected-path `hook_write_deny` guards, and `HookRunner`.
 */
import { spawn } from "node:child_process"
import fs from "node:fs"
import type { ModWorkerSupervisor } from "@openagentsinc/agent/plugin/modWorker.ts"
import { normalizePluginCapabilities } from "@openagentsinc/shared/plugin-vnext.ts"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { ChatEndpoint } from "../chat/provider.ts"
import type { ReconciledPluginEntry } from "../plugins/reconciler.ts"
import { assertLocalPsionicEndpointUrl } from "../runtime/localInferenceGuard.ts"
import { assertSafePublicUrl, type WebFetchDnsLookup } from "../tools/extraTools.ts"
import type { WorkspaceTool } from "../tools/workspaceTools.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"
import {
  AsyncHookRegistry, formatAsyncHookCompletionsAttachment,
  type AsyncHookCompletion, type AsyncHookHandle, type AsyncHookRegistryOptions,
  type AsyncHookSnapshot, type AsyncHookStatus
} from "./asyncRegistry.ts"
import {
  HookOnlyCopies, captureProtectedPathsBaseline, clampPluginHookOutput,
  createHookOnlyCopiesSnapshot, getPinnedScriptCopiesForHook,
  inspectHookCommandForProtectedWrite, parseGuardedHookOutputJson,
  validateHookOutputAgainstProtectedPaths, verifyAndRestoreProtectedPathsAfterHook,
  type AdmittedPluginHookSource, type ParsedGuardedHookJsonResult, type QuarantinedHookRejection
} from "./hookOnlyCopies.ts"
import {
  HookOutputSchema, composeHookDecisions, dryRunHooks, extractSubjectForEvent, formatHookDryRunReport,
  matchesHookSpec,
  type AnyHookDefinition, type ComposedHookDecision, type HookDefinition,
  type HookDryRunEntry, type HookDryRunReport, type HookDryRunSkipReason,
  type HookEventName, type HookEventPayload, type HookExecutionResult, type HookOutput
} from "./schema.ts"

export * from "./hookOnlyCopies.ts"
export {
  AsyncHookRegistry, dryRunHooks, formatAsyncHookCompletionsAttachment, formatHookDryRunReport,
  type AsyncHookCompletion, type AsyncHookHandle, type AsyncHookRegistryOptions,
  type AsyncHookSnapshot, type AsyncHookStatus, type HookDryRunEntry,
  type HookDryRunReport, type HookDryRunSkipReason
}

declare module "./schema.ts" {
  interface HookExecutionResult {
    readonly systemMessage?: string | undefined
  }
}

export const DEFAULT_HOOK_TIMEOUT_MS = 10_000
export const DEFAULT_AGENT_HOOK_TIMEOUT_MS = 30_000
export const MIN_HOOK_TIMEOUT_MS = 50
export const MAX_HOOK_TIMEOUT_MS = 60_000
export const MAX_AGENT_HOOK_TIMEOUT_MS = 120_000
export const DEFAULT_AGENT_HOOK_MAX_TURNS = 3
export const MAX_AGENT_HOOK_TURNS = 6
export const DEFAULT_AGENT_HOOK_TOOL_ALLOWLIST = ["read", "list", "glob", "grep"] as const

const HOOK_PROCESS_SIGKILL_DELAY_MS = 150
const HOOK_MAX_STDOUT_BYTES = 256 * 1024
const HOOK_MAX_REDIRECTS = 5
const HOOK_REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const FORBIDDEN_HEADER_NAMES = new Set(["host", "content-length", "transfer-encoding", "connection"])
const VALID_HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
const BASELINE_ENV_KEYS = ["PATH", "HOME", "TMPDIR", "TEMP", "TMP", "USER", "LOGNAME", "SHELL"] as const

export function clampHookTimeoutMs(raw?: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return DEFAULT_HOOK_TIMEOUT_MS
  return Math.max(MIN_HOOK_TIMEOUT_MS, Math.min(MAX_HOOK_TIMEOUT_MS, Math.round(raw)))
}

export function clampAgentHookTimeoutMs(raw?: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return DEFAULT_AGENT_HOOK_TIMEOUT_MS
  return Math.max(MIN_HOOK_TIMEOUT_MS, Math.min(MAX_AGENT_HOOK_TIMEOUT_MS, Math.round(raw)))
}

export function clampAgentHookMaxTurns(raw?: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return DEFAULT_AGENT_HOOK_MAX_TURNS
  return Math.max(1, Math.min(MAX_AGENT_HOOK_TURNS, Math.floor(raw)))
}

function getHookDisplayName(hook: AnyHookDefinition, index?: number): string {
  if (hook.name && hook.name.trim().length > 0) return hook.name.trim()
  return `${hook.event}:${hook.type}${index !== undefined ? `#${index + 1}` : ""}`
}

function combineSignals(timeoutMs: number, callerSignal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  return callerSignal ? AbortSignal.any([callerSignal, timeoutSignal]) : timeoutSignal
}

function makeFailureResult(
  hook: AnyHookDefinition,
  hookName: string,
  payload: HookEventPayload,
  durationMs: number,
  error: string,
  extra: {
    readonly exitCode?: number | undefined
    readonly forceBlock?: boolean | undefined
    readonly ssrfBlocked?: boolean | undefined
    readonly wireGuardBlocked?: boolean | undefined
    readonly protectedWriteBlocked?: boolean | undefined
  } = {}
): HookExecutionResult {
  const shouldBlock = extra.forceBlock === true || hook.onFailure === "block"
  const subjectToolName = extractSubjectForEvent(payload)
  let effectiveDecision: HookExecutionResult["decision"] = shouldBlock ? "deny" : undefined
  let effectiveReason: string | undefined = shouldBlock ? error : undefined
  let clampedPluginDecision: HookExecutionResult["clampedPluginDecision"]

  if (shouldBlock && hook.source === "plugin" && extra.protectedWriteBlocked !== true) {
    const clamped = clampPluginHookOutput(hook, payload, {
      decision: "deny",
      reason: error,
      continue: false
    })
    effectiveDecision = clamped.output.decision
    effectiveReason = clamped.output.reason
    clampedPluginDecision = clamped.clampedDecision
  }

  return {
    hookName,
    event: hook.event,
    backend: hook.type,
    ...(hook.source !== undefined ? { source: hook.source } : {}),
    ...(hook.pluginId !== undefined ? { pluginId: hook.pluginId } : {}),
    ...(subjectToolName !== undefined ? { subjectToolName } : {}),
    ok: false,
    durationMs,
    ...(effectiveDecision !== undefined ? { decision: effectiveDecision } : {}),
    ...(effectiveReason !== undefined ? { reason: effectiveReason } : {}),
    ...(clampedPluginDecision !== undefined ? { clampedPluginDecision } : {}),
    ...(extra.exitCode !== undefined ? { exitCode: extra.exitCode } : {}),
    ...(extra.ssrfBlocked === true ? { ssrfBlocked: true } : {}),
    ...(extra.wireGuardBlocked === true ? { wireGuardBlocked: true } : {}),
    ...(extra.protectedWriteBlocked === true ? { protectedWriteBlocked: true } : {}),
    error
  }
}

function finalizeVerifiedHookOutput(params: {
  readonly hook: AnyHookDefinition
  readonly hookName: string
  readonly backend: HookExecutionResult["backend"]
  readonly payload: HookEventPayload
  readonly cwd: string
  readonly durationMs: number
  readonly parsed: ParsedGuardedHookJsonResult
  readonly exitCode?: number | undefined
  readonly turnsUsed?: number | undefined
  readonly toolCallsUsed?: number | undefined
}): HookExecutionResult {
  const { hook, hookName, backend, payload, cwd, durationMs, parsed } = params
  if (!parsed.ok) {
    return makeFailureResult(hook, hookName, payload, durationMs, parsed.error, {
      exitCode: params.exitCode,
      forceBlock: parsed.wireGuardBlocked === true,
      wireGuardBlocked: parsed.wireGuardBlocked
    })
  }

  const protectedViolation = validateHookOutputAgainstProtectedPaths(parsed.output, cwd)
  if (protectedViolation) {
    return makeFailureResult(
      hook,
      hookName,
      payload,
      durationMs,
      `[hook_write_deny] Hook '${hookName}' attempted to mutate protected path '${protectedViolation}'.`,
      { exitCode: params.exitCode, forceBlock: true, protectedWriteBlocked: true }
    )
  }

  const clamped = clampPluginHookOutput(hook, payload, parsed.output)
  const out = clamped.output
  const subjectToolName = extractSubjectForEvent(payload)
  return {
    hookName,
    event: hook.event,
    backend,
    ...(hook.source !== undefined ? { source: hook.source } : {}),
    ...(hook.pluginId !== undefined ? { pluginId: hook.pluginId } : {}),
    ...(subjectToolName !== undefined ? { subjectToolName } : {}),
    ok: true,
    durationMs,
    ...(params.exitCode !== undefined ? { exitCode: params.exitCode } : {}),
    ...(params.turnsUsed !== undefined ? { turnsUsed: params.turnsUsed } : {}),
    ...(params.toolCallsUsed !== undefined ? { toolCallsUsed: params.toolCallsUsed } : {}),
    ...(out.decision !== undefined ? { decision: out.decision } : {}),
    ...(out.reason !== undefined ? { reason: out.reason } : {}),
    ...(out.additionalContext !== undefined ? { additionalContext: out.additionalContext } : {}),
    ...(parsed.systemMessage !== undefined ? { systemMessage: parsed.systemMessage } : {}),
    ...(out.updatedInput !== undefined ? { updatedInput: out.updatedInput } : {}),
    ...(out.updatedCommand !== undefined ? { updatedCommand: out.updatedCommand } : {}),
    ...(out.updatedToolOutput !== undefined ? { updatedToolOutput: out.updatedToolOutput } : {}),
    ...(out.continue !== undefined ? { continue: out.continue } : {}),
    ...(clamped.clampedDecision !== undefined ? { clampedPluginDecision: clamped.clampedDecision } : {})
  }
}

export function sanitizeHeaderToken(raw: string): string {
  return raw.replace(/[\r\n\0]+/g, "").trim()
}

export function sanitizeHeaderValue(raw: string): string {
  return raw.replace(/[\r\n\0]+/g, " ").trim()
}

export function buildSanitizedHookHeaders(
  rawHeaders: Readonly<Record<string, string>> | undefined,
  envAllowlist: ReadonlyArray<string> | undefined,
  env: Readonly<Record<string, string | undefined>> = process.env
): Record<string, string> {
  const allowed = new Set((envAllowlist ?? []).map((v) => v.trim()).filter((v) => v.length > 0))
  const out: Record<string, string> = {
    "content-type": "application/json",
    "user-agent": `PsionicCode-Hooks/${PSIONIC_CODE_VERSION}`
  }
  if (!rawHeaders) return out

  for (const [rawKey, rawVal] of Object.entries(rawHeaders)) {
    const cleanKey = sanitizeHeaderToken(rawKey)
    if (
      cleanKey.length === 0 ||
      !VALID_HEADER_NAME_RE.test(cleanKey) ||
      FORBIDDEN_HEADER_NAMES.has(cleanKey.toLowerCase())
    ) {
      continue
    }
    const interpolated = rawVal.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_m, varName: string) =>
      allowed.has(varName) ? (env[varName] ?? "") : ""
    )
    out[cleanKey] = sanitizeHeaderValue(interpolated)
  }
  return out
}

export interface AgentHookExecutorInput {
  readonly hook: AnyHookDefinition
  readonly hookName: string
  readonly prompt: string
  readonly model: string
  readonly maxTurns: number
  readonly allowedTools: ReadonlyArray<string>
  readonly agentTools?: ReadonlyArray<WorkspaceTool> | undefined
  readonly payload: HookEventPayload
  readonly cwd: string
  readonly endpoint?: ChatEndpoint | undefined
  readonly signal: AbortSignal
  readonly timeoutMs: number
}

export interface AgentHookExecutorOutput {
  readonly output?: (HookOutput & { readonly systemMessage?: string | undefined }) | undefined
  readonly rawText?: string | undefined
  readonly systemMessage?: string | undefined
  readonly turnsUsed?: number | undefined
  readonly toolCallsUsed?: number | undefined
}

export type AgentHookExecutor = (input: AgentHookExecutorInput) => Promise<AgentHookExecutorOutput>

export interface HookRuntimeContext {
  readonly cwd: string
  readonly endpoint?: ChatEndpoint | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly lookupImpl?: WebFetchDnsLookup | undefined
  readonly signal?: AbortSignal | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly agentExecutor?: AgentHookExecutor | undefined
  readonly agentTools?: ReadonlyArray<WorkspaceTool> | undefined
  readonly hookOnlyCopies?: HookOnlyCopies | undefined
}

function buildCommandEnv(
  hook: AnyHookDefinition,
  payload: HookEventPayload,
  baseEnv: Readonly<Record<string, string | undefined>>
): Record<string, string> {
  const out: Record<string, string> = {}
  if (hook.envAllowlist && hook.envAllowlist.length > 0) {
    for (const key of BASELINE_ENV_KEYS) if (baseEnv[key] !== undefined) out[key] = baseEnv[key]!
    for (const key of hook.envAllowlist) if (baseEnv[key] !== undefined) out[key] = baseEnv[key]!
  } else {
    for (const [key, val] of Object.entries(baseEnv)) if (val !== undefined) out[key] = val
  }
  out["PSIONIC_HOOK_EVENT"] = payload.event
  out["PSIONIC_SESSION_ID"] = payload.sessionId
  out["PSIONIC_CWD"] = payload.cwd
  return out
}

function verifyPinnedCopiesForCommandHook(hook: AnyHookDefinition, hookOnlyCopies?: HookOnlyCopies): string | undefined {
  try {
    if (hookOnlyCopies) hookOnlyCopies.verifyIntegrity()
    for (const rec of getPinnedScriptCopiesForHook(hook)) {
      const stat = fs.lstatSync(rec.copiedPath)
      if (stat.isSymbolicLink() || !stat.isFile()) return `Immutable hook copy '${rec.copiedPath}' is invalid.`
      if (process.platform !== "win32" && (stat.mode & 0o222) !== 0) {
        return `Immutable hook copy '${rec.copiedPath}' lost 0o400 read-only protection.`
      }
    }
    return undefined
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
}

export function executeCommandHook(
  hook: AnyHookDefinition,
  payload: HookEventPayload,
  context: HookRuntimeContext,
  hookIndex?: number
): Effect.Effect<HookExecutionResult> {
  const hookName = getHookDisplayName(hook, hookIndex)
  const startedAt = Date.now()
  const command = hook.command?.trim()
  if (!command) {
    return Effect.succeed(makeFailureResult(hook, hookName, payload, 0, `Command hook '${hookName}' is missing 'command'.`))
  }

  const copyErr = verifyPinnedCopiesForCommandHook(hook, context.hookOnlyCopies)
  if (copyErr) {
    return Effect.succeed(makeFailureResult(hook, hookName, payload, Date.now() - startedAt, copyErr, { forceBlock: true }))
  }

  const staticProtectedTarget = inspectHookCommandForProtectedWrite(hook, context.cwd)
  if (staticProtectedTarget) {
    return Effect.succeed(
      makeFailureResult(
        hook,
        hookName,
        payload,
        Date.now() - startedAt,
        `[hook_write_deny] Hook '${hookName}' is forbidden from mutating protected path '${staticProtectedTarget}'.`,
        { forceBlock: true, protectedWriteBlocked: true }
      )
    )
  }

  const timeoutMs = clampHookTimeoutMs(hook.timeoutMs)
  const stdinPayload = `${JSON.stringify(payload)}\n`
  const childEnv = buildCommandEnv(hook, payload, context.env ?? process.env)

  return Effect.promise(
    () =>
      new Promise<HookExecutionResult>((resolve) => {
        if (context.signal?.aborted) {
          resolve(makeFailureResult(hook, hookName, payload, Date.now() - startedAt, "Hook execution aborted."))
          return
        }

        const protectedBaseline = captureProtectedPathsBaseline(context.cwd)
        const useProcessGroup = process.platform !== "win32"
        const shellCmd = process.platform === "win32" ? "cmd.exe" : "sh"
        const shellArgs = process.platform === "win32" ? ["/d", "/s", "/c", command] : ["-c", command]

        let child: ReturnType<typeof spawn>
        try {
          child = spawn(shellCmd, shellArgs, {
            cwd: context.cwd,
            env: childEnv,
            detached: useProcessGroup,
            stdio: ["pipe", "pipe", "pipe"]
          })
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          resolve(makeFailureResult(hook, hookName, payload, Date.now() - startedAt, `Failed to spawn hook '${hookName}': ${msg}`))
          return
        }

        const stdoutChunks: Array<Buffer> = []
        const stderrChunks: Array<Buffer> = []
        let stdoutBytes = 0
        let stderrBytes = 0
        let settled = false
        let timedOut = false
        let aborted = false
        let timeoutTimer: ReturnType<typeof setTimeout> | undefined
        let sigkillTimer: ReturnType<typeof setTimeout> | undefined

        const sendGroupSignal = (sig: NodeJS.Signals): void => {
          const pid = child.pid
          if (pid === undefined) return
          if (useProcessGroup) {
            try {
              process.kill(-pid, sig)
              return
            } catch {
              // Fall back to direct child kill
            }
          }
          try {
            child.kill(sig)
          } catch {
            // Already exited
          }
        }

        const terminateGroup = (): void => {
          sendGroupSignal("SIGTERM")
          if (!sigkillTimer) {
            sigkillTimer = setTimeout(() => {
              sigkillTimer = undefined
              sendGroupSignal("SIGKILL")
            }, HOOK_PROCESS_SIGKILL_DELAY_MS)
            sigkillTimer.unref?.()
          }
        }

        const cleanup = (): void => {
          if (timeoutTimer) clearTimeout(timeoutTimer)
          if (sigkillTimer) clearTimeout(sigkillTimer)
          timeoutTimer = undefined
          sigkillTimer = undefined
          if (context.signal) context.signal.removeEventListener("abort", onAbort)
        }

        const finish = (exitCode: number | null, spawnError?: Error): void => {
          if (settled) return
          settled = true
          cleanup()
          const durationMs = Date.now() - startedAt
          const stdout = Buffer.concat(stdoutChunks).toString("utf8")
          const stderr = Buffer.concat(stderrChunks).toString("utf8")

          const protectedPostCheck = verifyAndRestoreProtectedPathsAfterHook(context.cwd, protectedBaseline)
          if (protectedPostCheck.violated) {
            resolve(
              makeFailureResult(
                hook,
                hookName,
                payload,
                durationMs,
                `[hook_write_deny] Hook '${hookName}' attempted to mutate protected path '${protectedPostCheck.mutatedPaths[0]}' (rolled back).`,
                { exitCode: exitCode ?? undefined, forceBlock: true, protectedWriteBlocked: true }
              )
            )
            return
          }

          if (spawnError) {
            resolve(makeFailureResult(hook, hookName, payload, durationMs, `Hook '${hookName}' error: ${spawnError.message}`))
            return
          }
          if (timedOut) {
            resolve(makeFailureResult(hook, hookName, payload, durationMs, `Hook '${hookName}' timed out after ${timeoutMs}ms.`))
            return
          }
          if (aborted) {
            resolve(makeFailureResult(hook, hookName, payload, durationMs, `Hook '${hookName}' aborted.`))
            return
          }

          if (exitCode === 2) {
            const parsed = parseGuardedHookOutputJson(stdout)
            if (!parsed.ok && parsed.wireGuardBlocked) {
              resolve(
                makeFailureResult(hook, hookName, payload, durationMs, parsed.error, {
                  exitCode: 2,
                  forceBlock: true,
                  wireGuardBlocked: true
                })
              )
              return
            }
            const reason =
              (parsed.ok && parsed.output.reason) ||
              stderr.trim() ||
              stdout.trim() ||
              `Blocked by hook '${hookName}' (exit code 2).`
            const clampedExit2 = clampPluginHookOutput(hook, payload, {
              decision: "deny",
              reason,
              ...(parsed.ok && parsed.output.additionalContext !== undefined
                ? { additionalContext: parsed.output.additionalContext }
                : {})
            })
            const subjectToolName = extractSubjectForEvent(payload)
            resolve({
              hookName,
              event: hook.event,
              backend: "command",
              ...(hook.source !== undefined ? { source: hook.source } : {}),
              ...(hook.pluginId !== undefined ? { pluginId: hook.pluginId } : {}),
              ...(subjectToolName !== undefined ? { subjectToolName } : {}),
              ok: true,
              durationMs,
              ...(clampedExit2.output.decision !== undefined ? { decision: clampedExit2.output.decision } : {}),
              ...(clampedExit2.output.reason !== undefined ? { reason: clampedExit2.output.reason } : {}),
              ...(clampedExit2.output.additionalContext !== undefined
                ? { additionalContext: clampedExit2.output.additionalContext }
                : {}),
              ...(parsed.ok && parsed.systemMessage !== undefined ? { systemMessage: parsed.systemMessage } : {}),
              ...(clampedExit2.clampedDecision !== undefined
                ? { clampedPluginDecision: clampedExit2.clampedDecision }
                : {}),
              exitCode: 2
            })
            return
          }

          if (exitCode !== 0) {
            const detail = stderr.trim() || stdout.trim() || `exit code ${exitCode ?? "null"}`
            resolve(
              makeFailureResult(
                hook,
                hookName,
                payload,
                durationMs,
                `Hook '${hookName}' failed (${exitCode ?? "signal"}): ${detail.slice(0, 240)}`,
                { exitCode: exitCode ?? undefined }
              )
            )
            return
          }

          resolve(
            finalizeVerifiedHookOutput({
              hook,
              hookName,
              backend: "command",
              payload,
              cwd: context.cwd,
              durationMs,
              parsed: parseGuardedHookOutputJson(stdout),
              exitCode: 0
            })
          )
        }

        const onAbort = (): void => {
          if (settled || aborted) return
          aborted = true
          terminateGroup()
        }

        if (context.signal) context.signal.addEventListener("abort", onAbort, { once: true })
        timeoutTimer = setTimeout(() => {
          if (settled) return
          timedOut = true
          terminateGroup()
        }, timeoutMs)
        timeoutTimer.unref?.()

        child.stdout?.on("data", (chunk: Buffer) => {
          if (stdoutBytes >= HOOK_MAX_STDOUT_BYTES) return
          const slice = chunk.subarray(0, Math.min(chunk.length, HOOK_MAX_STDOUT_BYTES - stdoutBytes))
          stdoutChunks.push(slice)
          stdoutBytes += slice.length
        })
        child.stderr?.on("data", (chunk: Buffer) => {
          if (stderrBytes >= HOOK_MAX_STDOUT_BYTES) return
          const slice = chunk.subarray(0, Math.min(chunk.length, HOOK_MAX_STDOUT_BYTES - stderrBytes))
          stderrChunks.push(slice)
          stderrBytes += slice.length
        })

        child.on("error", (err) => finish(null, err))
        child.on("close", (code) => finish(code))
        if (child.stdin) {
          child.stdin.on("error", () => {})
          try {
            child.stdin.end(stdinPayload)
          } catch {
            // Ignore write errors on already-closed pipe
          }
        }
      })
  )
}

export function executeHttpHook(
  hook: AnyHookDefinition,
  payload: HookEventPayload,
  context: HookRuntimeContext,
  hookIndex?: number
): Effect.Effect<HookExecutionResult> {
  const hookName = getHookDisplayName(hook, hookIndex)
  const startedAt = Date.now()
  const rawUrl = hook.url?.trim()
  if (!rawUrl) {
    return Effect.succeed(makeFailureResult(hook, hookName, payload, 0, `HTTP hook '${hookName}' is missing 'url'.`))
  }

  const fetchImpl = context.fetchImpl ?? fetch
  const timeoutMs = clampHookTimeoutMs(hook.timeoutMs)
  const headers = buildSanitizedHookHeaders(hook.headers, hook.envAllowlist, context.env ?? process.env)
  const body = JSON.stringify(payload)

  return Effect.promise(async (): Promise<HookExecutionResult> => {
    try {
      const initialCheck = await assertSafePublicUrl(rawUrl, context.lookupImpl)
      if (!initialCheck.ok) {
        return makeFailureResult(
          hook,
          hookName,
          payload,
          Date.now() - startedAt,
          `HTTP hook '${hookName}' blocked by SSRF guard: ${initialCheck.content}`,
          { ssrfBlocked: true }
        )
      }

      let currentUrl = initialCheck.url
      let res: Response | undefined
      const signal = combineSignals(timeoutMs, context.signal)

      for (let hop = 0; hop <= HOOK_MAX_REDIRECTS; hop += 1) {
        res = await fetchImpl(currentUrl.toString(), { method: "POST", redirect: "manual", headers, body, signal })
        if (HOOK_REDIRECT_STATUSES.has(res.status)) {
          const location = res.headers.get("location")
          if (!location) {
            return makeFailureResult(hook, hookName, payload, Date.now() - startedAt, `HTTP hook '${hookName}' received redirect (${res.status}) without Location header.`)
          }
          if (hop === HOOK_MAX_REDIRECTS) {
            return makeFailureResult(hook, hookName, payload, Date.now() - startedAt, `HTTP hook '${hookName}' exceeded max redirects (${HOOK_MAX_REDIRECTS}).`)
          }
          let nextUrlStr: string
          try {
            nextUrlStr = new URL(location, currentUrl).toString()
          } catch {
            return makeFailureResult(hook, hookName, payload, Date.now() - startedAt, `HTTP hook '${hookName}' received malformed redirect Location '${location}'.`)
          }
          const hopCheck = await assertSafePublicUrl(nextUrlStr, context.lookupImpl)
          if (!hopCheck.ok) {
            return makeFailureResult(
              hook,
              hookName,
              payload,
              Date.now() - startedAt,
              `HTTP hook '${hookName}' redirect blocked by SSRF guard: ${hopCheck.content}`,
              { ssrfBlocked: true }
            )
          }
          currentUrl = hopCheck.url
          continue
        }
        break
      }

      if (!res || !res.ok) {
        return makeFailureResult(hook, hookName, payload, Date.now() - startedAt, `HTTP hook '${hookName}' returned HTTP ${res?.status ?? 0}.`)
      }

      return finalizeVerifiedHookOutput({
        hook,
        hookName,
        backend: "http",
        payload,
        cwd: context.cwd,
        durationMs: Date.now() - startedAt,
        parsed: parseGuardedHookOutputJson(await res.text())
      })
    } catch (err) {
      return makeFailureResult(hook, hookName, payload, Date.now() - startedAt, `HTTP hook '${hookName}' failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  })
}

const PROMPT_HOOK_SYSTEM_PROMPT = [
  "You are a deterministic lifecycle policy evaluator for Psionic Code.",
  "Evaluate the provided lifecycle event JSON against the hook instruction.",
  "Respond with ONLY a single valid JSON object (no markdown, no prose) matching:",
  '{"decision": "allow" | "deny" | "ask" | "defer", "reason": "concise explanation", "additionalContext": "optional extra context"}'
].join(" ")

function extractPromptLlmText(rawBody: string): string {
  try {
    const parsed: unknown = JSON.parse(rawBody)
    if (typeof parsed !== "object" || parsed === null) return rawBody
    const obj = parsed as Record<string, unknown>
    if (Array.isArray(obj["choices"]) && obj["choices"].length > 0) {
      const first = obj["choices"][0] as Record<string, unknown> | undefined
      const message = first?.["message"] as Record<string, unknown> | undefined
      if (typeof message?.["content"] === "string") return message["content"]
      if (typeof first?.["text"] === "string") return first["text"]
    }
    if (Array.isArray(obj["content"]) && obj["content"].length > 0) {
      const first = obj["content"][0] as Record<string, unknown> | undefined
      if (typeof first?.["text"] === "string") return first["text"]
    }
    if ("decision" in obj || "reason" in obj || "additionalContext" in obj || "systemMessage" in obj || "hookSpecificOutput" in obj || "continue" in obj) {
      return rawBody
    }
  } catch {
    // Fall through to rawBody
  }
  return rawBody
}

export function executePromptHook(
  hook: AnyHookDefinition,
  payload: HookEventPayload,
  context: HookRuntimeContext,
  hookIndex?: number
): Effect.Effect<HookExecutionResult> {
  const hookName = getHookDisplayName(hook, hookIndex)
  const startedAt = Date.now()
  const promptText = hook.prompt?.trim()
  if (!promptText) return Effect.succeed(makeFailureResult(hook, hookName, payload, 0, `Prompt hook '${hookName}' is missing 'prompt'.`))
  const endpoint = context.endpoint
  if (!endpoint) return Effect.succeed(makeFailureResult(hook, hookName, payload, 0, `Prompt hook '${hookName}' has no active LLM endpoint configured.`))

  const fetchImpl = context.fetchImpl ?? fetch
  const timeoutMs = clampHookTimeoutMs(hook.timeoutMs)
  const model = hook.model?.trim() || endpoint.model
  try {
    assertLocalPsionicEndpointUrl(endpoint.baseUrl, { context: "Prompt hook" })
  } catch (err) {
    return Effect.succeed(makeFailureResult(hook, hookName, payload, 0, err instanceof Error ? err.message : String(err)))
  }
  const url = `${endpoint.baseUrl.replace(/\/+$/, "")}/chat/completions`
  const headers: Record<string, string> = { "content-type": "application/json" }
  if (endpoint.apiKey) headers["authorization"] = `Bearer ${endpoint.apiKey}`

  const requestBody = JSON.stringify({
    model,
    temperature: 0,
    max_tokens: 512,
    stream: false,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: PROMPT_HOOK_SYSTEM_PROMPT },
      { role: "user", content: `Hook instruction:\n${promptText}\n\nLifecycle event payload (JSON):\n${JSON.stringify(payload)}` }
    ]
  })

  return Effect.promise(async (): Promise<HookExecutionResult> => {
    try {
      const res = await fetchImpl(url, { method: "POST", headers, body: requestBody, signal: combineSignals(timeoutMs, context.signal) })
      if (!res.ok) {
        return makeFailureResult(hook, hookName, payload, Date.now() - startedAt, `Prompt hook '${hookName}' LLM call failed with HTTP ${res.status}.`)
      }
      const finalized = finalizeVerifiedHookOutput({
        hook,
        hookName,
        backend: "prompt",
        payload,
        cwd: context.cwd,
        durationMs: Date.now() - startedAt,
        parsed: parseGuardedHookOutputJson(extractPromptLlmText(await res.text()))
      })
      const { updatedInput: _ui, updatedToolOutput: _uto, ...promptSafe } = finalized
      return promptSafe
    } catch (err) {
      return makeFailureResult(hook, hookName, payload, Date.now() - startedAt, `Prompt hook '${hookName}' failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  })
}

const AGENT_HOOK_SYSTEM_PROMPT = [
  "You are a scoped verification sub-agent for a Psionic Code lifecycle hook.",
  "Inspect the provided lifecycle event and use any available read-only tools if needed.",
  "When done, respond with ONLY a single valid JSON object (no markdown fences, no extra prose) matching:",
  '{"decision": "allow" | "deny" | "ask" | "defer", "reason": "concise explanation", "additionalContext": "optional extra context"}'
].join(" ")

interface AgentWireToolCall {
  readonly id: string
  readonly name: string
  readonly arguments: string
}

function parseAgentLlmResponse(rawBody: string): { readonly text: string; readonly toolCalls: ReadonlyArray<AgentWireToolCall> } {
  try {
    const parsed: unknown = JSON.parse(rawBody)
    if (typeof parsed !== "object" || parsed === null) return { text: rawBody, toolCalls: [] }
    const obj = parsed as Record<string, unknown>
    if (Array.isArray(obj["choices"]) && obj["choices"].length > 0) {
      const first = obj["choices"][0] as Record<string, unknown> | undefined
      const message = first?.["message"] as Record<string, unknown> | undefined
      const text =
        typeof message?.["content"] === "string"
          ? message["content"]
          : typeof first?.["text"] === "string"
            ? first["text"]
            : ""
      const rawCalls = Array.isArray(message?.["tool_calls"]) ? message["tool_calls"] : []
      const toolCalls: Array<AgentWireToolCall> = []
      for (let i = 0; i < rawCalls.length; i += 1) {
        const entry = rawCalls[i] as Record<string, unknown> | undefined
        const fn = entry?.["function"] as Record<string, unknown> | undefined
        const name = typeof fn?.["name"] === "string" ? fn["name"].trim() : ""
        if (name.length === 0) continue
        const id = typeof entry?.["id"] === "string" && entry["id"].trim().length > 0 ? entry["id"] : `agent_hook_call_${i + 1}`
        const args =
          typeof fn?.["arguments"] === "string"
            ? fn["arguments"]
            : fn?.["arguments"] !== undefined
              ? JSON.stringify(fn["arguments"])
              : "{}"
        toolCalls.push({ id, name, arguments: args })
      }
      return { text, toolCalls }
    }
    return { text: extractPromptLlmText(rawBody), toolCalls: [] }
  } catch {
    return { text: rawBody, toolCalls: [] }
  }
}

export function executeAgentHook(
  hook: AnyHookDefinition,
  payload: HookEventPayload,
  context: HookRuntimeContext,
  hookIndex?: number
): Effect.Effect<HookExecutionResult> {
  const hookName = getHookDisplayName(hook, hookIndex)
  const startedAt = Date.now()
  const promptText = hook.prompt?.trim()
  if (!promptText) return Effect.succeed(makeFailureResult(hook, hookName, payload, 0, `Agent hook '${hookName}' is missing 'prompt'.`))

  const timeoutMs = clampAgentHookTimeoutMs(hook.timeoutMs)
  const maxTurns = clampAgentHookMaxTurns(hook.maxTurns)
  const allowedTools = hook.tools && hook.tools.length > 0 ? [...hook.tools] : [...DEFAULT_AGENT_HOOK_TOOL_ALLOWLIST]
  const allowedSet = new Set(allowedTools)
  const scopedTools = (context.agentTools ?? []).filter((t) => t.readOnly && allowedSet.has(t.name))
  const model = hook.model?.trim() || context.endpoint?.model || "local/pq4a"

  if (context.agentExecutor) {
    const executor = context.agentExecutor
    return Effect.promise(async (): Promise<HookExecutionResult> => {
      const signal = combineSignals(timeoutMs, context.signal)
      try {
        if (context.endpoint) assertLocalPsionicEndpointUrl(context.endpoint.baseUrl, { context: "Agent hook" })
        const execResult = await executor({
          hook, hookName, prompt: promptText, model, maxTurns, allowedTools,
          agentTools: scopedTools, payload, cwd: context.cwd, endpoint: context.endpoint, signal, timeoutMs
        })
        let parsed: ParsedGuardedHookJsonResult
        if (execResult.output !== undefined) {
          const decoded = Schema.decodeUnknownOption(HookOutputSchema)(execResult.output)
          if (Option.isNone(decoded)) {
            return makeFailureResult(hook, hookName, payload, Date.now() - startedAt, `Agent hook '${hookName}' returned invalid HookOutput object.`)
          }
          const sysMsg =
            (typeof execResult.systemMessage === "string" && execResult.systemMessage.trim().length > 0
              ? execResult.systemMessage.trim()
              : undefined) ??
            (typeof execResult.output.systemMessage === "string" && execResult.output.systemMessage.trim().length > 0
              ? execResult.output.systemMessage.trim()
              : undefined)
          parsed = { ok: true, output: decoded.value, ...(sysMsg !== undefined ? { systemMessage: sysMsg } : {}) }
        } else {
          const rawParsed = parseGuardedHookOutputJson(execResult.rawText ?? "")
          const explicitSys =
            typeof execResult.systemMessage === "string" && execResult.systemMessage.trim().length > 0
              ? execResult.systemMessage.trim()
              : undefined
          parsed = rawParsed.ok && explicitSys !== undefined && rawParsed.systemMessage === undefined
            ? { ...rawParsed, systemMessage: explicitSys }
            : rawParsed
        }

        return finalizeVerifiedHookOutput({
          hook, hookName, backend: "agent", payload, cwd: context.cwd,
          durationMs: Date.now() - startedAt, parsed,
          turnsUsed: execResult.turnsUsed, toolCallsUsed: execResult.toolCallsUsed
        })
      } catch (err) {
        return makeFailureResult(hook, hookName, payload, Date.now() - startedAt, `Agent hook '${hookName}' failed: ${err instanceof Error ? err.message : String(err)}`)
      }
    })
  }

  const endpoint = context.endpoint
  if (!endpoint) {
    return Effect.succeed(makeFailureResult(hook, hookName, payload, 0, `Agent hook '${hookName}' has no active local Psionic endpoint or agentExecutor configured.`))
  }
  try {
    assertLocalPsionicEndpointUrl(endpoint.baseUrl, { context: "Agent hook" })
  } catch (err) {
    return Effect.succeed(makeFailureResult(hook, hookName, payload, 0, err instanceof Error ? err.message : String(err)))
  }

  const fetchImpl = context.fetchImpl ?? fetch
  const url = `${endpoint.baseUrl.replace(/\/+$/, "")}/chat/completions`
  const headers: Record<string, string> = { "content-type": "application/json" }
  if (endpoint.apiKey) headers["authorization"] = `Bearer ${endpoint.apiKey}`

  const toolByName = new Map<string, WorkspaceTool>(scopedTools.map((t) => [t.name, t]))
  const wireTools = scopedTools.map((t) => ({
    type: "function" as const,
    function: { name: t.name, description: t.description, parameters: t.parameters }
  }))

  return Effect.gen(function* () {
    const signal = combineSignals(timeoutMs, context.signal)
    const messages: Array<Record<string, unknown>> = [
      { role: "system", content: AGENT_HOOK_SYSTEM_PROMPT },
      { role: "user", content: `Hook verification task:\n${promptText}\n\nLifecycle event payload (JSON):\n${JSON.stringify(payload)}` }
    ]
    let turnsUsed = 0
    let toolCallsUsed = 0

    for (let turn = 0; turn < maxTurns; turn += 1) {
      turnsUsed += 1
      const isLastTurn = turn === maxTurns - 1
      const bodyObj: Record<string, unknown> = {
        model, temperature: 0, max_tokens: 768, stream: false, messages,
        ...(wireTools.length > 0 && !isLastTurn ? { tools: wireTools } : { response_format: { type: "json_object" } })
      }
      const fetchStep = yield* Effect.tryPromise({
        try: async () => {
          const res = await fetchImpl(url, { method: "POST", headers, body: JSON.stringify(bodyObj), signal })
          return { ok: res.ok, status: res.status, rawBody: res.ok ? await res.text() : "" }
        },
        catch: (err) => (err instanceof Error ? err.message : String(err))
      }).pipe(
        Effect.match({
          onSuccess: (v) => ({ ok: true as const, value: v }),
          onFailure: (error) => ({ ok: false as const, error })
        })
      )
      if (!fetchStep.ok) return makeFailureResult(hook, hookName, payload, Date.now() - startedAt, `Agent hook '${hookName}' failed: ${fetchStep.error}`)
      if (!fetchStep.value.ok) {
        return makeFailureResult(hook, hookName, payload, Date.now() - startedAt, `Agent hook '${hookName}' local LLM call failed with HTTP ${fetchStep.value.status}.`)
      }
      const { text, toolCalls } = parseAgentLlmResponse(fetchStep.value.rawBody)

      if (toolCalls.length > 0 && !isLastTurn) {
        messages.push({
          role: "assistant",
          content: text || null,
          tool_calls: toolCalls.map((tc) => ({
            id: tc.id,
            type: "function",
            function: { name: tc.name, arguments: tc.arguments }
          }))
        })
        for (const tc of toolCalls) {
          toolCallsUsed += 1
          const tool = toolByName.get(tc.name)
          if (!tool) {
            messages.push({ role: "tool", tool_call_id: tc.id, content: `Tool '${tc.name}' is not permitted in this scoped agent hook.` })
            continue
          }
          const toolOut = yield* tool.executeRaw(tc.arguments, {
            cwd: context.cwd,
            sessionId: payload.sessionId,
            agentId: payload.agentId ?? "hook-agent",
            signal
          })
          messages.push({ role: "tool", tool_call_id: tc.id, content: toolOut.content.slice(0, 4_000) })
        }
        continue
      }

      return finalizeVerifiedHookOutput({
        hook, hookName, backend: "agent", payload, cwd: context.cwd,
        durationMs: Date.now() - startedAt, parsed: parseGuardedHookOutputJson(text),
        turnsUsed, toolCallsUsed
      })
    }

    return makeFailureResult(
      hook, hookName, payload, Date.now() - startedAt,
      `Agent hook '${hookName}' exhausted maxTurns (${maxTurns}) without a final JSON decision.`
    )
  })
}

export function executeHookDefinition(
  hook: AnyHookDefinition,
  payload: HookEventPayload,
  context: HookRuntimeContext,
  hookIndex?: number
): Effect.Effect<HookExecutionResult> {
  switch (hook.type) {
    case "command": return executeCommandHook(hook, payload, context, hookIndex)
    case "http": return executeHttpHook(hook, payload, context, hookIndex)
    case "prompt": return executePromptHook(hook, payload, context, hookIndex)
    case "agent": return executeAgentHook(hook, payload, context, hookIndex)
  }
}

export interface HookRunnerOptions {
  readonly cwd: string
  readonly homeDir?: string | undefined
  readonly sessionId?: string | undefined
  readonly hookCopiesBaseTmpDir?: string | undefined
  readonly hookOnlyCopies?: HookOnlyCopies | undefined
  readonly admittedPlugins?: ReadonlyArray<ReconciledPluginEntry | AdmittedPluginHookSource> | undefined
  readonly pluginsRootDir?: string | undefined
  readonly autoReconcilePlugins?: boolean | undefined
  readonly sessionHooks?: ReadonlyArray<AnyHookDefinition> | undefined
  readonly managedHooks?: ReadonlyArray<AnyHookDefinition> | undefined
  readonly allowManagedHooksOnly?: boolean | undefined
  readonly loadSettingsHooks?: boolean | undefined
  readonly trustWorkspaceHooks?: boolean | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly lookupImpl?: WebFetchDnsLookup | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly agentExecutor?: AgentHookExecutor | undefined
  readonly agentTools?: ReadonlyArray<WorkspaceTool> | undefined
  readonly asyncRegistry?: AsyncHookRegistry | undefined
  readonly modWorker?:
    | ModWorkerSupervisor
    | (() => ModWorkerSupervisor | undefined)
    | undefined
  readonly ensureModWorkerReady?: (() => Promise<ModWorkerSupervisor | undefined>) | undefined
  readonly postApprovalImmutableModHooks?: boolean | undefined
}

export interface HookReloadResult {
  readonly version: number
  readonly previousCount: number
  readonly nextCount: number
  readonly loadedFiles: ReadonlyArray<string>
  readonly capturedAt: string
}

export interface HookDispatchResult {
  readonly matchedCount: number
  readonly results: ReadonlyArray<HookExecutionResult>
  readonly composed: ComposedHookDecision
  readonly asyncHandles?: ReadonlyArray<AsyncHookHandle> | undefined
}

const EMPTY_COMPOSED_DECISION: ComposedHookDecision = Object.freeze({ continue: true, blockingErrors: [] })
const MAX_RECENT_RECEIPTS = 64

export function formatAsyncHookSystemReminder(completions: ReadonlyArray<AsyncHookCompletion>): string | undefined {
  const meaningful = completions.filter((c) => {
    if (c.status === "aborted") return false
    const r = c.result
    return (
      !r.ok ||
      (r.exitCode !== undefined && r.exitCode !== 0) ||
      (r.additionalContext !== undefined && r.additionalContext.trim().length > 0) ||
      (r.systemMessage !== undefined && r.systemMessage.trim().length > 0) ||
      (r.reason !== undefined && r.reason.trim().length > 0) ||
      (r.error !== undefined && r.error.trim().length > 0) ||
      r.decision !== undefined
    )
  })
  if (meaningful.length === 0) return undefined

  const lines: Array<string> = ["<system-reminder>", `<async-hook-results count="${meaningful.length}">`]
  for (const item of meaningful) {
    const r = item.result
    const outcome = r.decision ?? (r.ok ? "ok" : "error")
    const exitPart = r.exitCode !== undefined && r.exitCode !== 0 ? ` exit=${r.exitCode}` : ""
    lines.push(`[hook:${item.hookName} event=${item.event} backend=${item.backend} outcome=${outcome}${exitPart} duration=${r.durationMs}ms]`)
    if (r.additionalContext && r.additionalContext.trim().length > 0) lines.push(r.additionalContext.trim())
    if (r.systemMessage && r.systemMessage.trim().length > 0) lines.push(`System message: ${r.systemMessage.trim()}`)
    if (r.reason && r.reason.trim().length > 0) lines.push(`Reason: ${r.reason.trim()}`)
    if (!r.ok && r.error && r.error.trim().length > 0 && r.error.trim() !== r.reason?.trim()) lines.push(`Error: ${r.error.trim()}`)
  }
  lines.push("</async-hook-results>", "</system-reminder>")
  return lines.join("\n")
}

export class HookRunner {
  private readonly cwd: string
  private readonly homeDir: string | undefined
  private readonly sessionId: string | undefined
  private readonly hookCopiesBaseTmpDir: string | undefined
  private readonly pluginsRootDir: string | undefined
  private readonly autoReconcilePlugins: boolean
  private admittedPlugins: ReadonlyArray<ReconciledPluginEntry | AdmittedPluginHookSource> | undefined
  private readonly externalHookCopies: HookOnlyCopies | undefined
  private ownedHookCopies: HookOnlyCopies | undefined
  private readonly sessionHooks: ReadonlyArray<AnyHookDefinition>
  private managedHooks: ReadonlyArray<AnyHookDefinition>
  private allowManagedHooksOnly: boolean
  private readonly loadSettingsHooks: boolean
  private readonly trustWorkspaceHooks: boolean
  private readonly defaultFetchImpl: typeof fetch | undefined
  private readonly defaultLookupImpl: WebFetchDnsLookup | undefined
  private readonly defaultEnv: Readonly<Record<string, string | undefined>> | undefined
  private readonly defaultAgentExecutor: AgentHookExecutor | undefined
  private defaultAgentTools: ReadonlyArray<WorkspaceTool> | undefined
  private modWorkerSource:
    | ModWorkerSupervisor
    | (() => ModWorkerSupervisor | undefined)
    | undefined
  private ensureModWorkerReady: (() => Promise<ModWorkerSupervisor | undefined>) | undefined
  private readonly postApprovalImmutableModHooks: boolean
  private readonly asyncRegistry: AsyncHookRegistry
  private readonly ownsAsyncRegistry: boolean

  private snapshot: ReadonlyArray<HookDefinition> = Object.freeze([])
  private allSnapshot: ReadonlyArray<AnyHookDefinition> = Object.freeze([])
  private loadedFiles: ReadonlyArray<string> = Object.freeze([])
  private quarantinedHooks: ReadonlyArray<QuarantinedHookRejection> = Object.freeze([])
  private snapshotVersion = 0
  private capturedAt = new Date().toISOString()
  private readonly recentReceipts: Array<HookExecutionResult> = []

  constructor(options: HookRunnerOptions) {
    this.cwd = options.cwd
    this.homeDir = options.homeDir
    this.sessionId = options.sessionId
    this.hookCopiesBaseTmpDir = options.hookCopiesBaseTmpDir
    this.pluginsRootDir = options.pluginsRootDir
    this.autoReconcilePlugins = options.autoReconcilePlugins === true
    this.admittedPlugins = options.admittedPlugins
    this.externalHookCopies = options.hookOnlyCopies
    this.sessionHooks = Object.freeze((options.sessionHooks ?? []).map((h) => Object.freeze({ ...h, source: h.source ?? "session" })))
    this.managedHooks = Object.freeze((options.managedHooks ?? []).map((h) => Object.freeze({ ...h, source: "policy" as const })))
    this.allowManagedHooksOnly = options.allowManagedHooksOnly === true
    this.loadSettingsHooks = options.loadSettingsHooks !== false
    this.trustWorkspaceHooks = options.trustWorkspaceHooks !== false
    this.defaultFetchImpl = options.fetchImpl
    this.defaultLookupImpl = options.lookupImpl
    this.defaultEnv = options.env
    this.defaultAgentExecutor = options.agentExecutor
    this.defaultAgentTools = options.agentTools
    this.modWorkerSource = options.modWorker
    this.ensureModWorkerReady = options.ensureModWorkerReady
    this.postApprovalImmutableModHooks = options.postApprovalImmutableModHooks !== false
    if (options.asyncRegistry) {
      this.asyncRegistry = options.asyncRegistry
      this.ownsAsyncRegistry = false
    } else {
      this.asyncRegistry = new AsyncHookRegistry({ onComplete: (completion) => this.recordReceipts([completion.result]) })
      this.ownsAsyncRegistry = true
    }
    this.captureSnapshot()
  }

  private captureSnapshot(): HookReloadResult {
    const previousCount = this.allSnapshot.length
    if (this.externalHookCopies && this.snapshotVersion === 0) {
      this.allSnapshot = this.externalHookCopies.hooks
      this.snapshot = this.allSnapshot
      this.loadedFiles = this.externalHookCopies.loadedFiles
      this.quarantinedHooks = this.externalHookCopies.quarantinedHooks
      this.snapshotVersion += 1
      this.capturedAt = new Date().toISOString()
      return { version: this.snapshotVersion, previousCount, nextCount: this.allSnapshot.length, loadedFiles: this.loadedFiles, capturedAt: this.capturedAt }
    }

    if (this.ownedHookCopies) {
      this.ownedHookCopies.dispose()
      this.ownedHookCopies = undefined
    }

    const copies = createHookOnlyCopiesSnapshot({
      cwd: this.cwd,
      homeDir: this.homeDir,
      sessionId: this.sessionId,
      baseTmpDir: this.hookCopiesBaseTmpDir,
      pluginsRootDir: this.pluginsRootDir,
      admittedPlugins: this.admittedPlugins,
      autoReconcilePlugins: this.autoReconcilePlugins,
      managedHooks: this.managedHooks,
      sessionHooks: this.sessionHooks,
      allowManagedHooksOnly: this.allowManagedHooksOnly,
      loadSettingsHooks: this.loadSettingsHooks,
      trustWorkspaceHooks: this.trustWorkspaceHooks
    })

    this.ownedHookCopies = copies
    this.allSnapshot = copies.hooks
    this.snapshot = copies.hooks
    this.loadedFiles = copies.loadedFiles
    this.quarantinedHooks = copies.quarantinedHooks
    this.snapshotVersion += 1
    this.capturedAt = new Date().toISOString()
    return { version: this.snapshotVersion, previousCount, nextCount: this.allSnapshot.length, loadedFiles: this.loadedFiles, capturedAt: this.capturedAt }
  }

  reload(): HookReloadResult { return this.captureSnapshot() }
  setAdmittedPlugins(plugins: ReadonlyArray<ReconciledPluginEntry | AdmittedPluginHookSource>): HookReloadResult {
    this.admittedPlugins = plugins
    return this.captureSnapshot()
  }
  setModWorker(
    modWorker: ModWorkerSupervisor | (() => ModWorkerSupervisor | undefined) | undefined,
    ensureReady?: (() => Promise<ModWorkerSupervisor | undefined>) | undefined
  ): void {
    this.modWorkerSource = modWorker
    if (ensureReady !== undefined) {
      this.ensureModWorkerReady = ensureReady
    }
  }

  getModWorker(): ModWorkerSupervisor | undefined {
    return typeof this.modWorkerSource === "function"
      ? this.modWorkerSource()
      : this.modWorkerSource
  }

  private hasAdmittedPluginMods(): boolean {
    if (!this.admittedPlugins || this.admittedPlugins.length === 0) return false
    for (const item of this.admittedPlugins) {
      if ("effectiveSnapshot" in item && item.blobDir !== null) {
        if (normalizePluginCapabilities(item.effectiveSnapshot.capabilities).mods.length > 0) {
          return true
        }
      }
    }
    return false
  }

  private isModHookEligibleEvent(event: HookEventPayload["event"]): boolean {
    return (
      event === "PreToolUse" ||
      event === "PostToolUse" ||
      event === "PostToolUseFailure"
    )
  }

  getHookOnlyCopies(): HookOnlyCopies | undefined { return this.externalHookCopies ?? this.ownedHookCopies }
  getQuarantinedHooks(): ReadonlyArray<QuarantinedHookRejection> { return this.quarantinedHooks }
  setAgentTools(tools: ReadonlyArray<WorkspaceTool>): void { this.defaultAgentTools = Object.freeze([...tools]) }
  getAgentTools(): ReadonlyArray<WorkspaceTool> { return this.defaultAgentTools ?? [] }
  getSnapshot(): ReadonlyArray<HookDefinition> { return this.snapshot }
  getAllHooksSnapshot(): ReadonlyArray<AnyHookDefinition> { return this.allSnapshot }
  getSnapshotVersion(): number { return this.snapshotVersion }
  getCapturedAt(): string { return this.capturedAt }
  getLoadedFiles(): ReadonlyArray<string> { return this.loadedFiles }
  getRecentReceipts(): ReadonlyArray<HookExecutionResult> { return [...this.recentReceipts] }
  hasHooksForEvent(event: HookEventPayload["event"]): boolean {
    if (this.allSnapshot.some((h) => h.event === event)) return true
    if (this.isModHookEligibleEvent(event)) {
      if (this.getModWorker() !== undefined) return true
      if (this.ensureModWorkerReady !== undefined && this.hasAdmittedPluginMods()) return true
    }
    return false
  }
  getAsyncRegistry(): AsyncHookRegistry { return this.asyncRegistry }
  drainAsyncHookResults(): ReadonlyArray<AsyncHookCompletion> { return this.asyncRegistry.drainCompleted() }
  drainAsyncHookAttachment(): string | undefined { return formatAsyncHookSystemReminder(this.asyncRegistry.drainCompleted()) }
  async waitForAsyncHooks(timeoutMs?: number): Promise<ReadonlyArray<AsyncHookCompletion>> { return this.asyncRegistry.waitForAll(timeoutMs) }

  async dispose(timeoutMs?: number): Promise<void> {
    if (this.ownedHookCopies) {
      this.ownedHookCopies.dispose()
      this.ownedHookCopies = undefined
    }
    if (this.ownsAsyncRegistry) await this.asyncRegistry.dispose(timeoutMs)
    else this.asyncRegistry.abortAll()
  }

  dryRun(payload: HookEventPayload): HookDryRunReport { return dryRunHooks(this.allSnapshot, payload) }

  private recordReceipts(results: ReadonlyArray<HookExecutionResult>): void {
    for (const r of results) this.recentReceipts.push(r)
    if (this.recentReceipts.length > MAX_RECENT_RECEIPTS) {
      this.recentReceipts.splice(0, this.recentReceipts.length - MAX_RECENT_RECEIPTS)
    }
  }

  dispatch(
    payload: HookEventPayload,
    overrides: {
      readonly endpoint?: ChatEndpoint | undefined
      readonly fetchImpl?: typeof fetch | undefined
      readonly lookupImpl?: WebFetchDnsLookup | undefined
      readonly signal?: AbortSignal | undefined
      readonly agentExecutor?: AgentHookExecutor | undefined
      readonly agentTools?: ReadonlyArray<WorkspaceTool> | undefined
      readonly postApprovalImmutable?: boolean | undefined
    } = {}
  ): Effect.Effect<HookDispatchResult> {
    const currentSnapshot = this.allSnapshot
    const syncMatched: Array<{ readonly hook: AnyHookDefinition; readonly index: number }> = []
    const asyncMatched: Array<{ readonly hook: AnyHookDefinition; readonly index: number }> = []
    for (let i = 0; i < currentSnapshot.length; i += 1) {
      const hook = currentSnapshot[i]!
      if (matchesHookSpec(hook, payload)) {
        if (hook.async === true) asyncMatched.push({ hook, index: i })
        else syncMatched.push({ hook, index: i })
      }
    }

    const shouldInvokeModWorker =
      this.isModHookEligibleEvent(payload.event) &&
      (this.getModWorker() !== undefined ||
        (this.ensureModWorkerReady !== undefined && this.hasAdmittedPluginMods()))
    const totalDeclarativeMatched = syncMatched.length + asyncMatched.length
    if (totalDeclarativeMatched === 0 && !shouldInvokeModWorker) {
      return Effect.succeed({ matchedCount: 0, results: [], composed: EMPTY_COMPOSED_DECISION })
    }

    const runtimeContext: HookRuntimeContext = {
      cwd: this.cwd,
      endpoint: overrides.endpoint,
      fetchImpl: overrides.fetchImpl ?? this.defaultFetchImpl,
      lookupImpl: overrides.lookupImpl ?? this.defaultLookupImpl,
      signal: overrides.signal,
      env: this.defaultEnv,
      agentExecutor: overrides.agentExecutor ?? this.defaultAgentExecutor,
      agentTools: overrides.agentTools ?? this.defaultAgentTools,
      hookOnlyCopies: this.getHookOnlyCopies()
    }

    const self = this
    return Effect.gen(function* () {
      const ctx = yield* Effect.context<never>()
      const asyncHandles: Array<AsyncHookHandle> = []
      for (const { hook, index } of asyncMatched) {
        const hookName = getHookDisplayName(hook, index)
        const handle = self.asyncRegistry.startEffect(ctx, {
          hookName,
          event: hook.event as HookEventName,
          backend: hook.type,
          callerSignal: overrides.signal,
          executeEffect: (signal) => executeHookDefinition(hook, payload, { ...runtimeContext, signal }, index)
        })
        if (!self.ownsAsyncRegistry) {
          void handle.promise.then((completion) => self.recordReceipts([completion.result]))
        }
        asyncHandles.push(handle)
      }

      const modResults: Array<HookExecutionResult> = []
      if (shouldInvokeModWorker) {
        let supervisor = self.getModWorker()
        if (!supervisor && self.ensureModWorkerReady && self.hasAdmittedPluginMods()) {
          supervisor = yield* Effect.promise(() => self.ensureModWorkerReady!())
        }
        if (
          supervisor &&
          (payload.event === "PreToolUse" ||
            payload.event === "PostToolUse" ||
            payload.event === "PostToolUseFailure")
        ) {
          const stage: "execute.before" | "execute.after" =
            payload.event === "PreToolUse" ? "execute.before" : "execute.after"
          const parsedRawInput = (() => {
            if (payload.toolInput !== undefined) return payload.toolInput
            try {
              const parsed: unknown = JSON.parse(payload.rawArgs || "{}")
              return typeof parsed === "object" && parsed !== null ? parsed : {}
            } catch {
              return {}
            }
          })()
          const modStart = Date.now()
          const modOutcome = yield* Effect.result(
            supervisor.invokeModHooksEffect({
              stage,
              postApprovalImmutable:
                stage === "execute.before" &&
                (overrides.postApprovalImmutable ?? self.postApprovalImmutableModHooks),
              event: {
                tool: payload.toolName,
                sessionID: payload.sessionId,
                callID: payload.toolCallId ?? "call_0",
                input: parsedRawInput,
                ...(payload.event === "PostToolUse"
                  ? { status: "completed" as const, result: payload.output }
                  : payload.event === "PostToolUseFailure"
                    ? { status: "error" as const, error: payload.error }
                    : {})
              }
            })
          )
          const durationMs = Date.now() - modStart
          if (modOutcome._tag === "Success") {
            modResults.push({
              hookName: `modWorker:${stage}`,
              event: payload.event,
              backend: "command",
              source: "plugin",
              subjectToolName: payload.toolName,
              ok: true,
              durationMs
            })
          } else {
            const err = modOutcome.failure
            const pluginId =
              "pluginId" in err && typeof err.pluginId === "string" ? err.pluginId : undefined
            const isSecurityViolation =
              err._tag === "PostApprovalMutationError" ||
              err._tag === "VmHardeningViolationError"
            const reason = `[modWorker] ${err._tag}: ${err.message}`
            modResults.push({
              hookName: `modWorker:${stage}`,
              event: payload.event,
              backend: "command",
              source: "plugin",
              ...(pluginId !== undefined ? { pluginId } : {}),
              subjectToolName: payload.toolName,
              ok: false,
              durationMs,
              ...(isSecurityViolation ? { protectedWriteBlocked: true } : {}),
              ...(stage === "execute.before"
                ? { decision: "deny" as const, reason, continue: false }
                : {}),
              error: reason
            })
          }
        }
      }

      const syncResults =
        syncMatched.length > 0
          ? yield* Effect.forEach(
              syncMatched,
              ({ hook, index }) => executeHookDefinition(hook, payload, runtimeContext, index),
              { concurrency: 8 }
            )
          : []

      const results = [...modResults, ...syncResults]
      const totalMatched = totalDeclarativeMatched + modResults.length
      if (results.length === 0) {
        return { matchedCount: totalMatched, results: [], composed: EMPTY_COMPOSED_DECISION, ...(asyncHandles.length > 0 ? { asyncHandles } : {}) }
      }
      self.recordReceipts(results)
      return { matchedCount: totalMatched, results, composed: composeHookDecisions(results), ...(asyncHandles.length > 0 ? { asyncHandles } : {}) }
    })
  }

  formatStatus(): string {
    const lines: Array<string> = [
      `Hooks snapshot: v${this.snapshotVersion} (${this.allSnapshot.length} active hook${this.allSnapshot.length === 1 ? "" : "s"}, captured ${this.capturedAt})`,
      `Workspace hooks trusted: ${this.trustWorkspaceHooks ? "yes" : "no"}`
    ]
    const copies = this.getHookOnlyCopies()
    if (copies) lines.push(`HookOnlyCopies snapshot: ${copies.snapshotDir} (${copies.copiedScripts.length} script(s))`)
    if (this.quarantinedHooks.length > 0) lines.push(`Quarantined plugin hooks blocked: ${this.quarantinedHooks.length}`)
    if (this.loadedFiles.length > 0) lines.push(`Loaded settings files: ${this.loadedFiles.join(", ")}`)
    if (this.allSnapshot.length === 0) {
      lines.push("Active hooks: (none)")
    } else {
      lines.push("Active hooks:")
      for (const h of this.allSnapshot.slice(0, 25)) {
        const matcherPart = h.matcher ? ` matcher=${h.matcher}` : ""
        const ifPart = h.if !== undefined ? ` if=${typeof h.if === "string" ? h.if : JSON.stringify(h.if)}` : ""
        const failPart = h.onFailure === "block" ? " onFailure=block" : ""
        const asyncPart = h.async === true ? " async=true" : ""
        const label = h.name ? `${h.name} ` : ""
        lines.push(`  • [${h.source ?? "session"}] ${h.event} (${h.type}) ${label}${matcherPart}${ifPart}${asyncPart}${failPart}`.replace(/\s+/g, " ").replace(" •", "  •"))
      }
      if (this.allSnapshot.length > 25) lines.push(`  … (+${this.allSnapshot.length - 25} more)`)
    }
    const inFlightAsync = this.asyncRegistry.getInFlightCount()
    const pendingAsync = this.asyncRegistry.getPendingCount()
    if (inFlightAsync > 0 || pendingAsync > 0) {
      lines.push(`Async hooks: ${inFlightAsync} running, ${pendingAsync} pending next-turn delivery`)
    }
    if (this.recentReceipts.length > 0) {
      lines.push(`Recent hook runs (${this.recentReceipts.length}):`)
      for (const r of this.recentReceipts.slice(-6)) {
        const outcome = r.decision ? r.decision : r.ok ? "ok" : "error"
        lines.push(`  • ${r.event} ${r.hookName} [${r.backend}] -> ${outcome} (${r.durationMs}ms)`)
      }
    }
    lines.push("Usage: /hooks [status|reload]")
    return lines.join("\n")
  }
}
