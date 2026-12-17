/**
 * Declarative lifecycle Hook System — Persisted execution backends (`command`, `http`, `prompt`, `agent`),
 * non-blocking `async: true` hook orchestration (`AsyncHookRegistry`), dry-run preview (`dryRunHooks`),
 * and immutable startup snapshot manager (`HookRunner`).
 */
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { ChatEndpoint } from "../chat/provider.ts"
import { assertLocalPsionicEndpointUrl } from "../runtime/localInferenceGuard.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"
import {
  assertSafePublicUrl,
  type WebFetchDnsLookup
} from "../tools/extraTools.ts"
import type { WorkspaceTool } from "../tools/workspaceTools.ts"
import {
  AsyncHookRegistry,
  formatAsyncHookCompletionsAttachment,
  type AsyncHookCompletion,
  type AsyncHookHandle,
  type AsyncHookRegistryOptions,
  type AsyncHookSnapshot,
  type AsyncHookStatus
} from "./asyncRegistry.ts"
import {
  HookOutputSchema,
  composeHookDecisions,
  extractSubjectForEvent,
  matchHookIfCondition,
  matchHookSubject,
  matchesHookSpec,
  parseHookDefinitionsFromSettingsJson,
  type ComposedHookDecision,
  type HookBackendType,
  type HookConfigSource,
  type HookDefinition,
  type HookEventName,
  type HookEventPayload,
  type HookExecutionResult,
  type HookOutput
} from "./schema.ts"

export {
  AsyncHookRegistry,
  formatAsyncHookCompletionsAttachment,
  type AsyncHookCompletion,
  type AsyncHookHandle,
  type AsyncHookRegistryOptions,
  type AsyncHookSnapshot,
  type AsyncHookStatus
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
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_HOOK_TIMEOUT_MS
  }
  return Math.max(MIN_HOOK_TIMEOUT_MS, Math.min(MAX_HOOK_TIMEOUT_MS, Math.round(raw)))
}

export function clampAgentHookTimeoutMs(raw?: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_AGENT_HOOK_TIMEOUT_MS
  }
  return Math.max(MIN_HOOK_TIMEOUT_MS, Math.min(MAX_AGENT_HOOK_TIMEOUT_MS, Math.round(raw)))
}

export function clampAgentHookMaxTurns(raw?: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_AGENT_HOOK_MAX_TURNS
  }
  return Math.max(1, Math.min(MAX_AGENT_HOOK_TURNS, Math.floor(raw)))
}

function getHookDisplayName(hook: HookDefinition, index?: number): string {
  if (hook.name && hook.name.trim().length > 0) {
    return hook.name.trim()
  }
  const suffix = index !== undefined ? `#${index + 1}` : ""
  return `${hook.event}:${hook.type}${suffix}`
}

function combineSignals(
  timeoutMs: number,
  callerSignal?: AbortSignal
): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  if (!callerSignal) return timeoutSignal
  return AbortSignal.any([callerSignal, timeoutSignal])
}

function parseHookOutputJson(rawText: string):
  | {
      readonly ok: true
      readonly output: HookOutput
      readonly systemMessage?: string | undefined
    }
  | { readonly ok: false; readonly error: string } {
  const trimmed = rawText.trim()
  if (trimmed.length === 0) {
    return { ok: true, output: {} }
  }

  // Strip optional markdown code fences (useful for `prompt` backend LLM responses)
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim()

  const tryDecode = (
    candidate: string
  ):
    | {
        readonly output: HookOutput
        readonly systemMessage?: string | undefined
      }
    | undefined => {
    try {
      const parsed: unknown = JSON.parse(candidate)
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return undefined
      }
      const decoded = Schema.decodeUnknownOption(HookOutputSchema)(parsed)
      if (Option.isNone(decoded)) return undefined
      const rec = parsed as Record<string, unknown>
      const rawSysMsg = rec["systemMessage"]
      const systemMessage =
        typeof rawSysMsg === "string" && rawSysMsg.trim().length > 0
          ? rawSysMsg.trim()
          : undefined
      let output = decoded.value
      if (
        output.additionalContext === undefined &&
        typeof rec["hookSpecificOutput"] === "object" &&
        rec["hookSpecificOutput"] !== null &&
        !Array.isArray(rec["hookSpecificOutput"])
      ) {
        const hso = rec["hookSpecificOutput"] as Record<string, unknown>
        if (typeof hso["additionalContext"] === "string" && hso["additionalContext"].trim().length > 0) {
          output = { ...output, additionalContext: hso["additionalContext"] }
        }
      }
      return {
        output,
        ...(systemMessage !== undefined ? { systemMessage } : {})
      }
    } catch {
      return undefined
    }
  }

  const direct = tryDecode(unfenced)
  if (direct !== undefined) {
    return { ok: true, ...direct }
  }

  // Fallback for noisy scripts that emit log lines before a final JSON line
  const lines = unfenced.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0)
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]!
    if (line.startsWith("{") && line.endsWith("}")) {
      const parsedLine = tryDecode(line)
      if (parsedLine !== undefined) {
        return { ok: true, ...parsedLine }
      }
    }
  }

  return { ok: false, error: `Invalid hook JSON output: ${trimmed.slice(0, 160)}` }
}

function makeFailureResult(
  hook: HookDefinition,
  hookName: string,
  durationMs: number,
  error: string,
  extra: {
    readonly exitCode?: number | undefined
    readonly forceBlock?: boolean | undefined
    readonly ssrfBlocked?: boolean | undefined
  } = {}
): HookExecutionResult {
  const shouldBlock = extra.forceBlock === true || hook.onFailure === "block"
  return {
    hookName,
    event: hook.event,
    backend: hook.type,
    ok: false,
    durationMs,
    ...(shouldBlock ? { decision: "deny" as const, reason: error } : {}),
    ...(extra.exitCode !== undefined ? { exitCode: extra.exitCode } : {}),
    ...(extra.ssrfBlocked === true ? { ssrfBlocked: true } : {}),
    error
  }
}

// ---------------------------------------------------------------------------
// Header Sanitization & Allowlisted Env Interpolation (`http` backend)
// ---------------------------------------------------------------------------

export function sanitizeHeaderToken(raw: string): string {
  return raw.replace(/[\r\n\0]+/g, "").trim()
}

export function sanitizeHeaderValue(raw: string): string {
  return raw.replace(/[\r\n\0]+/g, " ").trim()
}

/**
 * Interpolate `${VAR}` placeholders in configured HTTP hook headers ONLY for variables
 * explicitly present in `envAllowlist`, and strip all CRLF (`\r`, `\n`, `\0`) characters
 * from both header keys and interpolated values to prevent header injection.
 */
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
    const interpolated = rawVal.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, varName: string) => {
      if (!allowed.has(varName)) {
        return ""
      }
      return env[varName] ?? ""
    })
    out[cleanKey] = sanitizeHeaderValue(interpolated)
  }
  return out
}

// ---------------------------------------------------------------------------
// Backend 1: `command` — Bounded Subprocess with Process-Group Kill
// ---------------------------------------------------------------------------

export interface AgentHookExecutorInput {
  readonly hook: HookDefinition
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

export type AgentHookExecutor = (
  input: AgentHookExecutorInput
) => Promise<AgentHookExecutorOutput>

export interface HookRuntimeContext {
  readonly cwd: string
  readonly endpoint?: ChatEndpoint | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly lookupImpl?: WebFetchDnsLookup | undefined
  readonly signal?: AbortSignal | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly agentExecutor?: AgentHookExecutor | undefined
  readonly agentTools?: ReadonlyArray<WorkspaceTool> | undefined
}

function buildCommandEnv(
  hook: HookDefinition,
  payload: HookEventPayload,
  baseEnv: Readonly<Record<string, string | undefined>>
): Record<string, string> {
  const out: Record<string, string> = {}
  if (hook.envAllowlist && hook.envAllowlist.length > 0) {
    for (const key of BASELINE_ENV_KEYS) {
      const val = baseEnv[key]
      if (val !== undefined) out[key] = val
    }
    for (const key of hook.envAllowlist) {
      const val = baseEnv[key]
      if (val !== undefined) out[key] = val
    }
  } else {
    for (const [key, val] of Object.entries(baseEnv)) {
      if (val !== undefined) out[key] = val
    }
  }
  out["PSIONIC_HOOK_EVENT"] = payload.event
  out["PSIONIC_SESSION_ID"] = payload.sessionId
  out["PSIONIC_CWD"] = payload.cwd
  return out
}

export function executeCommandHook(
  hook: HookDefinition,
  payload: HookEventPayload,
  context: HookRuntimeContext,
  hookIndex?: number
): Effect.Effect<HookExecutionResult> {
  const hookName = getHookDisplayName(hook, hookIndex)
  const startedAt = Date.now()
  const command = hook.command?.trim()
  if (!command) {
    return Effect.succeed(
      makeFailureResult(hook, hookName, 0, `Command hook '${hookName}' is missing 'command'.`)
    )
  }

  const timeoutMs = clampHookTimeoutMs(hook.timeoutMs)
  const stdinPayload = `${JSON.stringify(payload)}\n`
  const childEnv = buildCommandEnv(hook, payload, context.env ?? process.env)

  return Effect.promise(
    () =>
      new Promise<HookExecutionResult>((resolve) => {
        if (context.signal?.aborted) {
          resolve(
            makeFailureResult(hook, hookName, Date.now() - startedAt, "Hook execution aborted.")
          )
          return
        }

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
          resolve(
            makeFailureResult(
              hook,
              hookName,
              Date.now() - startedAt,
              `Failed to spawn hook '${hookName}': ${msg}`
            )
          )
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
          if (timeoutTimer) {
            clearTimeout(timeoutTimer)
            timeoutTimer = undefined
          }
          if (sigkillTimer) {
            clearTimeout(sigkillTimer)
            sigkillTimer = undefined
          }
          if (context.signal) {
            context.signal.removeEventListener("abort", onAbort)
          }
        }

        const finish = (exitCode: number | null, spawnError?: Error): void => {
          if (settled) return
          settled = true
          cleanup()
          const durationMs = Date.now() - startedAt
          const stdout = Buffer.concat(stdoutChunks).toString("utf8")
          const stderr = Buffer.concat(stderrChunks).toString("utf8")

          if (spawnError) {
            resolve(
              makeFailureResult(
                hook,
                hookName,
                durationMs,
                `Hook '${hookName}' error: ${spawnError.message}`
              )
            )
            return
          }
          if (timedOut) {
            resolve(
              makeFailureResult(
                hook,
                hookName,
                durationMs,
                `Hook '${hookName}' timed out after ${timeoutMs}ms.`
              )
            )
            return
          }
          if (aborted) {
            resolve(
              makeFailureResult(hook, hookName, durationMs, `Hook '${hookName}' aborted.`)
            )
            return
          }

          // Exit code 2 is ALWAYS an explicit blocking denial (matching hook protocol semantics)
          if (exitCode === 2) {
            const parsed = parseHookOutputJson(stdout)
            const reason =
              (parsed.ok && parsed.output.reason) ||
              stderr.trim() ||
              stdout.trim() ||
              `Blocked by hook '${hookName}' (exit code 2).`
            resolve({
              hookName,
              event: hook.event,
              backend: "command",
              ok: true,
              durationMs,
              decision: "deny",
              reason,
              ...(parsed.ok && parsed.output.additionalContext !== undefined
                ? { additionalContext: parsed.output.additionalContext }
                : {}),
              ...(parsed.ok && parsed.systemMessage !== undefined
                ? { systemMessage: parsed.systemMessage }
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
                durationMs,
                `Hook '${hookName}' failed (${exitCode ?? "signal"}): ${detail.slice(0, 240)}`,
                { exitCode: exitCode ?? undefined }
              )
            )
            return
          }

          const parsed = parseHookOutputJson(stdout)
          if (!parsed.ok) {
            resolve(
              makeFailureResult(hook, hookName, durationMs, parsed.error, { exitCode: 0 })
            )
            return
          }

          const out = parsed.output
          resolve({
            hookName,
            event: hook.event,
            backend: "command",
            ok: true,
            durationMs,
            exitCode: 0,
            ...(out.decision !== undefined ? { decision: out.decision } : {}),
            ...(out.reason !== undefined ? { reason: out.reason } : {}),
            ...(out.additionalContext !== undefined
              ? { additionalContext: out.additionalContext }
              : {}),
            ...(parsed.systemMessage !== undefined
              ? { systemMessage: parsed.systemMessage }
              : {}),
            ...(out.updatedInput !== undefined ? { updatedInput: out.updatedInput } : {}),
            ...(out.updatedToolOutput !== undefined
              ? { updatedToolOutput: out.updatedToolOutput }
              : {}),
            ...(out.continue !== undefined ? { continue: out.continue } : {})
          })
        }

        const onAbort = (): void => {
          if (settled || aborted) return
          aborted = true
          terminateGroup()
        }

        if (context.signal) {
          context.signal.addEventListener("abort", onAbort, { once: true })
        }

        timeoutTimer = setTimeout(() => {
          if (settled) return
          timedOut = true
          terminateGroup()
        }, timeoutMs)
        timeoutTimer.unref?.()

        child.stdout?.on("data", (chunk: Buffer) => {
          if (stdoutBytes >= HOOK_MAX_STDOUT_BYTES) return
          const remaining = HOOK_MAX_STDOUT_BYTES - stdoutBytes
          const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk
          stdoutChunks.push(slice)
          stdoutBytes += slice.length
        })

        child.stderr?.on("data", (chunk: Buffer) => {
          if (stderrBytes >= HOOK_MAX_STDOUT_BYTES) return
          const remaining = HOOK_MAX_STDOUT_BYTES - stderrBytes
          const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk
          stderrChunks.push(slice)
          stderrBytes += slice.length
        })

        child.on("error", (err) => finish(null, err))
        child.on("close", (code) => finish(code))

        if (child.stdin) {
          child.stdin.on("error", () => {
            // Ignore EPIPE when hook script exits before consuming stdin
          })
          try {
            child.stdin.end(stdinPayload)
          } catch {
            // Ignore write errors on already-closed pipe
          }
        }
      })
  )
}

// ---------------------------------------------------------------------------
// Backend 2: `http` — Hardened SSRF-Safe Webhook POST
// ---------------------------------------------------------------------------

export function executeHttpHook(
  hook: HookDefinition,
  payload: HookEventPayload,
  context: HookRuntimeContext,
  hookIndex?: number
): Effect.Effect<HookExecutionResult> {
  const hookName = getHookDisplayName(hook, hookIndex)
  const startedAt = Date.now()
  const rawUrl = hook.url?.trim()
  if (!rawUrl) {
    return Effect.succeed(
      makeFailureResult(hook, hookName, 0, `HTTP hook '${hookName}' is missing 'url'.`)
    )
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
          Date.now() - startedAt,
          `HTTP hook '${hookName}' blocked by SSRF guard: ${initialCheck.content}`,
          { ssrfBlocked: true }
        )
      }

      let currentUrl = initialCheck.url
      let res: Response | undefined
      const signal = combineSignals(timeoutMs, context.signal)

      for (let hop = 0; hop <= HOOK_MAX_REDIRECTS; hop += 1) {
        res = await fetchImpl(currentUrl.toString(), {
          method: "POST",
          redirect: "manual",
          headers,
          body,
          signal
        })
        if (HOOK_REDIRECT_STATUSES.has(res.status)) {
          const location = res.headers.get("location")
          if (!location) {
            return makeFailureResult(
              hook,
              hookName,
              Date.now() - startedAt,
              `HTTP hook '${hookName}' received redirect (${res.status}) without Location header.`
            )
          }
          if (hop === HOOK_MAX_REDIRECTS) {
            return makeFailureResult(
              hook,
              hookName,
              Date.now() - startedAt,
              `HTTP hook '${hookName}' exceeded max redirects (${HOOK_MAX_REDIRECTS}).`
            )
          }
          let nextUrlStr: string
          try {
            nextUrlStr = new URL(location, currentUrl).toString()
          } catch {
            return makeFailureResult(
              hook,
              hookName,
              Date.now() - startedAt,
              `HTTP hook '${hookName}' received malformed redirect Location '${location}'.`
            )
          }
          const hopCheck = await assertSafePublicUrl(nextUrlStr, context.lookupImpl)
          if (!hopCheck.ok) {
            return makeFailureResult(
              hook,
              hookName,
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
        const status = res?.status ?? 0
        return makeFailureResult(
          hook,
          hookName,
          Date.now() - startedAt,
          `HTTP hook '${hookName}' returned HTTP ${status}.`
        )
      }

      const text = await res.text()
      const parsed = parseHookOutputJson(text)
      if (!parsed.ok) {
        return makeFailureResult(hook, hookName, Date.now() - startedAt, parsed.error)
      }

      const out = parsed.output
      return {
        hookName,
        event: hook.event,
        backend: "http",
        ok: true,
        durationMs: Date.now() - startedAt,
        ...(out.decision !== undefined ? { decision: out.decision } : {}),
        ...(out.reason !== undefined ? { reason: out.reason } : {}),
        ...(out.additionalContext !== undefined
          ? { additionalContext: out.additionalContext }
          : {}),
        ...(parsed.systemMessage !== undefined
          ? { systemMessage: parsed.systemMessage }
          : {}),
        ...(out.updatedInput !== undefined ? { updatedInput: out.updatedInput } : {}),
        ...(out.updatedToolOutput !== undefined
          ? { updatedToolOutput: out.updatedToolOutput }
          : {}),
        ...(out.continue !== undefined ? { continue: out.continue } : {})
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return makeFailureResult(
        hook,
        hookName,
        Date.now() - startedAt,
        `HTTP hook '${hookName}' failed: ${msg}`
      )
    }
  })
}

// ---------------------------------------------------------------------------
// Backend 3: `prompt` — Single-Shot Structured-JSON LLM Evaluation
// ---------------------------------------------------------------------------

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
    // OpenAI / OpenAgents chat completions shape
    if (Array.isArray(obj["choices"]) && obj["choices"].length > 0) {
      const first = obj["choices"][0] as Record<string, unknown> | undefined
      const message = first?.["message"] as Record<string, unknown> | undefined
      if (typeof message?.["content"] === "string") {
        return message["content"]
      }
      if (typeof first?.["text"] === "string") {
        return first["text"]
      }
    }
    // Anthropic messages shape
    if (Array.isArray(obj["content"]) && obj["content"].length > 0) {
      const first = obj["content"][0] as Record<string, unknown> | undefined
      if (typeof first?.["text"] === "string") {
        return first["text"]
      }
    }
    // Direct HookOutput JSON object
    if (
      "decision" in obj ||
      "reason" in obj ||
      "additionalContext" in obj ||
      "systemMessage" in obj ||
      "hookSpecificOutput" in obj ||
      "continue" in obj
    ) {
      return rawBody
    }
  } catch {
    // Fall through to rawBody
  }
  return rawBody
}

export function executePromptHook(
  hook: HookDefinition,
  payload: HookEventPayload,
  context: HookRuntimeContext,
  hookIndex?: number
): Effect.Effect<HookExecutionResult> {
  const hookName = getHookDisplayName(hook, hookIndex)
  const startedAt = Date.now()
  const promptText = hook.prompt?.trim()
  if (!promptText) {
    return Effect.succeed(
      makeFailureResult(hook, hookName, 0, `Prompt hook '${hookName}' is missing 'prompt'.`)
    )
  }
  const endpoint = context.endpoint
  if (!endpoint) {
    return Effect.succeed(
      makeFailureResult(
        hook,
        hookName,
        0,
        `Prompt hook '${hookName}' has no active LLM endpoint configured.`
      )
    )
  }

  const fetchImpl = context.fetchImpl ?? fetch
  const timeoutMs = clampHookTimeoutMs(hook.timeoutMs)
  const model = hook.model?.trim() || endpoint.model
  try {
    assertLocalPsionicEndpointUrl(endpoint.baseUrl, { context: "Prompt hook" })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return Effect.succeed(makeFailureResult(hook, hookName, 0, msg))
  }
  const url = `${endpoint.baseUrl.replace(/\/+$/, "")}/chat/completions`

  const headers: Record<string, string> = {
    "content-type": "application/json"
  }
  if (endpoint.apiKey) {
    headers["authorization"] = `Bearer ${endpoint.apiKey}`
  }

  const requestBody = JSON.stringify({
    model,
    temperature: 0,
    max_tokens: 512,
    stream: false,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: PROMPT_HOOK_SYSTEM_PROMPT },
      {
        role: "user",
        content: `Hook instruction:\n${promptText}\n\nLifecycle event payload (JSON):\n${JSON.stringify(payload)}`
      }
    ]
  })

  return Effect.promise(async (): Promise<HookExecutionResult> => {
    try {
      const res = await fetchImpl(url, {
        method: "POST",
        headers,
        body: requestBody,
        signal: combineSignals(timeoutMs, context.signal)
      })
      if (!res.ok) {
        return makeFailureResult(
          hook,
          hookName,
          Date.now() - startedAt,
          `Prompt hook '${hookName}' LLM call failed with HTTP ${res.status}.`
        )
      }
      const rawBody = await res.text()
      const candidateJson = extractPromptLlmText(rawBody)
      const parsed = parseHookOutputJson(candidateJson)
      if (!parsed.ok) {
        return makeFailureResult(hook, hookName, Date.now() - startedAt, parsed.error)
      }
      const out = parsed.output
      return {
        hookName,
        event: hook.event,
        backend: "prompt",
        ok: true,
        durationMs: Date.now() - startedAt,
        ...(out.decision !== undefined ? { decision: out.decision } : {}),
        ...(out.reason !== undefined ? { reason: out.reason } : {}),
        ...(out.additionalContext !== undefined
          ? { additionalContext: out.additionalContext }
          : {}),
        ...(parsed.systemMessage !== undefined
          ? { systemMessage: parsed.systemMessage }
          : {}),
        ...(out.continue !== undefined ? { continue: out.continue } : {})
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return makeFailureResult(
        hook,
        hookName,
        Date.now() - startedAt,
        `Prompt hook '${hookName}' failed: ${msg}`
      )
    }
  })
}

// ---------------------------------------------------------------------------
// Backend 4: `agent` — Scoped Local Sub-Turn / Agent Evaluation
// ---------------------------------------------------------------------------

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

function parseAgentLlmResponse(rawBody: string): {
  readonly text: string
  readonly toolCalls: ReadonlyArray<AgentWireToolCall>
} {
  try {
    const parsed: unknown = JSON.parse(rawBody)
    if (typeof parsed !== "object" || parsed === null) {
      return { text: rawBody, toolCalls: [] }
    }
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
        const id =
          typeof entry?.["id"] === "string" && entry["id"].trim().length > 0
            ? entry["id"]
            : `agent_hook_call_${i + 1}`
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
  hook: HookDefinition,
  payload: HookEventPayload,
  context: HookRuntimeContext,
  hookIndex?: number
): Effect.Effect<HookExecutionResult> {
  const hookName = getHookDisplayName(hook, hookIndex)
  const startedAt = Date.now()
  const promptText = hook.prompt?.trim()
  if (!promptText) {
    return Effect.succeed(
      makeFailureResult(hook, hookName, 0, `Agent hook '${hookName}' is missing 'prompt'.`)
    )
  }

  const timeoutMs = clampAgentHookTimeoutMs(hook.timeoutMs)
  const maxTurns = clampAgentHookMaxTurns(hook.maxTurns)
  const allowedTools =
    hook.tools && hook.tools.length > 0
      ? [...hook.tools]
      : [...DEFAULT_AGENT_HOOK_TOOL_ALLOWLIST]
  const allowedSet = new Set(allowedTools)
  const scopedTools = (context.agentTools ?? []).filter(
    (t) => t.readOnly && allowedSet.has(t.name)
  )
  const model = hook.model?.trim() || context.endpoint?.model || "local/pq4a"

  // Path A: Injected scoped local agent executor (e.g. from ChatSession or tests)
  if (context.agentExecutor) {
    const executor = context.agentExecutor
    return Effect.promise(async (): Promise<HookExecutionResult> => {
      const signal = combineSignals(timeoutMs, context.signal)
      try {
        if (context.endpoint) {
          assertLocalPsionicEndpointUrl(context.endpoint.baseUrl, { context: "Agent hook" })
        }
        const execResult = await executor({
          hook,
          hookName,
          prompt: promptText,
          model,
          maxTurns,
          allowedTools,
          agentTools: scopedTools,
          payload,
          cwd: context.cwd,
          endpoint: context.endpoint,
          signal,
          timeoutMs
        })
        let out: HookOutput
        let systemMessage: string | undefined =
          typeof execResult.systemMessage === "string" && execResult.systemMessage.trim().length > 0
            ? execResult.systemMessage.trim()
            : undefined
        if (execResult.output !== undefined) {
          const decoded = Schema.decodeUnknownOption(HookOutputSchema)(execResult.output)
          if (Option.isNone(decoded)) {
            return makeFailureResult(
              hook,
              hookName,
              Date.now() - startedAt,
              `Agent hook '${hookName}' returned invalid HookOutput object.`
            )
          }
          out = decoded.value
          if (
            systemMessage === undefined &&
            typeof execResult.output.systemMessage === "string" &&
            execResult.output.systemMessage.trim().length > 0
          ) {
            systemMessage = execResult.output.systemMessage.trim()
          }
        } else {
          const parsed = parseHookOutputJson(execResult.rawText ?? "")
          if (!parsed.ok) {
            return makeFailureResult(hook, hookName, Date.now() - startedAt, parsed.error)
          }
          out = parsed.output
          if (systemMessage === undefined && parsed.systemMessage !== undefined) {
            systemMessage = parsed.systemMessage
          }
        }
        return {
          hookName,
          event: hook.event,
          backend: "agent",
          ok: true,
          durationMs: Date.now() - startedAt,
          ...(out.decision !== undefined ? { decision: out.decision } : {}),
          ...(out.reason !== undefined ? { reason: out.reason } : {}),
          ...(out.additionalContext !== undefined
            ? { additionalContext: out.additionalContext }
            : {}),
          ...(systemMessage !== undefined ? { systemMessage } : {}),
          ...(out.updatedInput !== undefined ? { updatedInput: out.updatedInput } : {}),
          ...(out.updatedToolOutput !== undefined
            ? { updatedToolOutput: out.updatedToolOutput }
            : {}),
          ...(out.continue !== undefined ? { continue: out.continue } : {}),
          ...(execResult.turnsUsed !== undefined ? { turnsUsed: execResult.turnsUsed } : {}),
          ...(execResult.toolCallsUsed !== undefined
            ? { toolCallsUsed: execResult.toolCallsUsed }
            : {})
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        return makeFailureResult(
          hook,
          hookName,
          Date.now() - startedAt,
          `Agent hook '${hookName}' failed: ${msg}`
        )
      }
    })
  }

  // Path B: Built-in scoped local Psionic multi-turn agent loop
  const endpoint = context.endpoint
  if (!endpoint) {
    return Effect.succeed(
      makeFailureResult(
        hook,
        hookName,
        0,
        `Agent hook '${hookName}' has no active local Psionic endpoint or agentExecutor configured.`
      )
    )
  }

  try {
    assertLocalPsionicEndpointUrl(endpoint.baseUrl, { context: "Agent hook" })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return Effect.succeed(makeFailureResult(hook, hookName, 0, msg))
  }

  const fetchImpl = context.fetchImpl ?? fetch
  const url = `${endpoint.baseUrl.replace(/\/+$/, "")}/chat/completions`
  const headers: Record<string, string> = {
    "content-type": "application/json"
  }
  if (endpoint.apiKey) {
    headers["authorization"] = `Bearer ${endpoint.apiKey}`
  }

  const toolByName = new Map<string, WorkspaceTool>(scopedTools.map((t) => [t.name, t]))
  const wireTools = scopedTools.map((t) => ({
    type: "function" as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters
    }
  }))

  return Effect.promise(async (): Promise<HookExecutionResult> => {
    const signal = combineSignals(timeoutMs, context.signal)
    const messages: Array<Record<string, unknown>> = [
      { role: "system", content: AGENT_HOOK_SYSTEM_PROMPT },
      {
        role: "user",
        content: `Hook verification task:\n${promptText}\n\nLifecycle event payload (JSON):\n${JSON.stringify(payload)}`
      }
    ]
    let turnsUsed = 0
    let toolCallsUsed = 0

    try {
      for (let turn = 0; turn < maxTurns; turn += 1) {
        turnsUsed += 1
        const isLastTurn = turn === maxTurns - 1
        const bodyObj: Record<string, unknown> = {
          model,
          temperature: 0,
          max_tokens: 768,
          stream: false,
          messages,
          ...(wireTools.length > 0 && !isLastTurn ? { tools: wireTools } : { response_format: { type: "json_object" } })
        }
        const res = await fetchImpl(url, {
          method: "POST",
          headers,
          body: JSON.stringify(bodyObj),
          signal
        })
        if (!res.ok) {
          return makeFailureResult(
            hook,
            hookName,
            Date.now() - startedAt,
            `Agent hook '${hookName}' local LLM call failed with HTTP ${res.status}.`
          )
        }
        const rawBody = await res.text()
        const { text, toolCalls } = parseAgentLlmResponse(rawBody)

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
              messages.push({
                role: "tool",
                tool_call_id: tc.id,
                content: `Tool '${tc.name}' is not permitted in this scoped agent hook.`
              })
              continue
            }
            const toolOut = await Effect.runPromise(
              tool.executeRaw(tc.arguments, {
                cwd: context.cwd,
                sessionId: payload.sessionId,
                agentId: payload.agentId ?? "hook-agent",
                signal
              })
            )
            messages.push({
              role: "tool",
              tool_call_id: tc.id,
              content: toolOut.content.slice(0, 4_000)
            })
          }
          continue
        }

        const parsed = parseHookOutputJson(text)
        if (!parsed.ok) {
          return makeFailureResult(hook, hookName, Date.now() - startedAt, parsed.error)
        }
        const out = parsed.output
        return {
          hookName,
          event: hook.event,
          backend: "agent",
          ok: true,
          durationMs: Date.now() - startedAt,
          turnsUsed,
          toolCallsUsed,
          ...(out.decision !== undefined ? { decision: out.decision } : {}),
          ...(out.reason !== undefined ? { reason: out.reason } : {}),
          ...(out.additionalContext !== undefined
            ? { additionalContext: out.additionalContext }
            : {}),
          ...(parsed.systemMessage !== undefined
            ? { systemMessage: parsed.systemMessage }
            : {}),
          ...(out.updatedInput !== undefined ? { updatedInput: out.updatedInput } : {}),
          ...(out.updatedToolOutput !== undefined
            ? { updatedToolOutput: out.updatedToolOutput }
            : {}),
          ...(out.continue !== undefined ? { continue: out.continue } : {})
        }
      }

      return makeFailureResult(
        hook,
        hookName,
        Date.now() - startedAt,
        `Agent hook '${hookName}' exhausted maxTurns (${maxTurns}) without a final JSON decision.`
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return makeFailureResult(
        hook,
        hookName,
        Date.now() - startedAt,
        `Agent hook '${hookName}' failed: ${msg}`
      )
    }
  })
}

export function executeHookDefinition(
  hook: HookDefinition,
  payload: HookEventPayload,
  context: HookRuntimeContext,
  hookIndex?: number
): Effect.Effect<HookExecutionResult> {
  switch (hook.type) {
    case "command":
      return executeCommandHook(hook, payload, context, hookIndex)
    case "http":
      return executeHttpHook(hook, payload, context, hookIndex)
    case "prompt":
      return executePromptHook(hook, payload, context, hookIndex)
    case "agent":
      return executeAgentHook(hook, payload, context, hookIndex)
  }
}

// ---------------------------------------------------------------------------
// Dry-Run Preview Helper (`dryRunHooks`) — Zero Side Effects
// ---------------------------------------------------------------------------

export type HookDryRunSkipReason =
  | "event_mismatch"
  | "matcher_mismatch"
  | "if_condition_mismatch"

export interface HookDryRunEntry {
  readonly index: number
  readonly hookName: string
  readonly event: HookEventName
  readonly backend: HookBackendType
  readonly source: HookConfigSource
  readonly matched: boolean
  readonly async: boolean
  readonly wouldBlockOnFailure: boolean
  readonly timeoutMs: number
  readonly matcher?: string | undefined
  readonly skipReason?: HookDryRunSkipReason | undefined
  readonly targetSummary: string
  readonly validationError?: string | undefined
}

export interface HookDryRunReport {
  readonly event: HookEventName
  readonly subject?: string | undefined
  readonly totalHooks: number
  readonly matchedCount: number
  readonly syncMatchedCount: number
  readonly asyncMatchedCount: number
  readonly invalidMatchedCount: number
  readonly entries: ReadonlyArray<HookDryRunEntry>
}

function summarizeHookTarget(hook: HookDefinition): {
  readonly summary: string
  readonly validationError?: string | undefined
} {
  switch (hook.type) {
    case "command": {
      const cmd = hook.command?.trim()
      if (!cmd) {
        return { summary: "(missing command)", validationError: "Missing required 'command' field." }
      }
      return { summary: cmd.length > 72 ? `${cmd.slice(0, 72)}…` : cmd }
    }
    case "http": {
      const rawUrl = hook.url?.trim()
      if (!rawUrl) {
        return { summary: "(missing url)", validationError: "Missing required 'url' field." }
      }
      try {
        const parsed = new URL(rawUrl)
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          return {
            summary: rawUrl,
            validationError: `Unsupported protocol '${parsed.protocol}' (only http/https allowed).`
          }
        }
        return { summary: `${parsed.origin}${parsed.pathname}`.slice(0, 72) }
      } catch {
        return { summary: rawUrl, validationError: `Malformed URL '${rawUrl}'.` }
      }
    }
    case "prompt": {
      const p = hook.prompt?.trim()
      if (!p) {
        return { summary: "(missing prompt)", validationError: "Missing required 'prompt' field." }
      }
      return { summary: p.length > 72 ? `${p.slice(0, 72)}…` : p }
    }
    case "agent": {
      const p = hook.prompt?.trim()
      if (!p) {
        return { summary: "(missing prompt)", validationError: "Missing required 'prompt' field." }
      }
      const turns = clampAgentHookMaxTurns(hook.maxTurns)
      const snippet = p.length > 56 ? `${p.slice(0, 56)}…` : p
      return { summary: `[maxTurns=${turns}] ${snippet}` }
    }
  }
}

/**
 * Pure dry-run evaluator for hook testing and TUI/CLI previews.
 * Evaluates event, matcher, `if` condition, async mode, and config validity
 * WITHOUT spawning commands, sending HTTP webhooks, or invoking local models.
 */
export function dryRunHooks(
  hooks: ReadonlyArray<HookDefinition>,
  payload: HookEventPayload
): HookDryRunReport {
  const subject = extractSubjectForEvent(payload)
  const entries: Array<HookDryRunEntry> = []
  let matchedCount = 0
  let syncMatchedCount = 0
  let asyncMatchedCount = 0
  let invalidMatchedCount = 0

  for (let i = 0; i < hooks.length; i += 1) {
    const hook = hooks[i]!
    const hookName = getHookDisplayName(hook, i)
    const isAsync = hook.async === true
    const timeoutMs =
      hook.type === "agent"
        ? clampAgentHookTimeoutMs(hook.timeoutMs)
        : clampHookTimeoutMs(hook.timeoutMs)
    const { summary: targetSummary, validationError } = summarizeHookTarget(hook)

    let skipReason: HookDryRunSkipReason | undefined
    if (hook.event !== payload.event) {
      skipReason = "event_mismatch"
    } else if (
      hook.matcher !== undefined &&
      hook.matcher.trim().length > 0 &&
      hook.matcher.trim() !== "*" &&
      !matchHookSubject(hook.matcher, subject)
    ) {
      skipReason = "matcher_mismatch"
    } else if (hook.if !== undefined && !matchHookIfCondition(hook.if, payload)) {
      skipReason = "if_condition_mismatch"
    }

    const matched = skipReason === undefined
    if (matched) {
      matchedCount += 1
      if (isAsync) {
        asyncMatchedCount += 1
      } else {
        syncMatchedCount += 1
      }
      if (validationError !== undefined) {
        invalidMatchedCount += 1
      }
    }

    entries.push({
      index: i,
      hookName,
      event: hook.event,
      backend: hook.type,
      source: hook.source ?? "session",
      matched,
      async: isAsync,
      wouldBlockOnFailure: hook.onFailure === "block",
      timeoutMs,
      ...(hook.matcher !== undefined ? { matcher: hook.matcher } : {}),
      ...(skipReason !== undefined ? { skipReason } : {}),
      targetSummary,
      ...(validationError !== undefined ? { validationError } : {})
    })
  }

  return {
    event: payload.event,
    ...(subject !== undefined ? { subject } : {}),
    totalHooks: hooks.length,
    matchedCount,
    syncMatchedCount,
    asyncMatchedCount,
    invalidMatchedCount,
    entries
  }
}

export function formatHookDryRunReport(report: HookDryRunReport): string {
  const lines: Array<string> = [
    `Hook dry-run for ${report.event}${report.subject ? ` (subject: ${report.subject})` : ""}: ${report.matchedCount}/${report.totalHooks} matched (${report.syncMatchedCount} sync, ${report.asyncMatchedCount} async)`
  ]
  for (const entry of report.entries) {
    const status = entry.matched
      ? entry.validationError
        ? "MATCH [INVALID]"
        : entry.async
          ? "MATCH [async]"
          : "MATCH [sync]"
      : `SKIP (${entry.skipReason})`
    const detail = entry.validationError ? ` — ${entry.validationError}` : ` — ${entry.targetSummary}`
    lines.push(`  • ${status} ${entry.hookName} [${entry.backend}/${entry.source}]${detail}`)
  }
  return lines.join("\n")
}

// ---------------------------------------------------------------------------
// Persisted Settings Loader & Immutable Startup Snapshot (`HookRunner`)
// ---------------------------------------------------------------------------

export interface LoadPersistedHooksOptions {
  readonly cwd: string
  readonly homeDir?: string | undefined
  /** Whether workspace `.openagents/settings.json` & `.psionic/settings*.json` are trusted (default `true`). */
  readonly trustWorkspaceHooks?: boolean | undefined
}

export interface LoadedPersistedHooks {
  readonly hooks: ReadonlyArray<HookDefinition>
  readonly loadedFiles: ReadonlyArray<string>
}

/**
 * Load persisted hook definitions from:
 * 1. `<homeDir>/.openagents/psionic-code/settings.json` (`source: "userSettings"`)
 * 2. When `trustWorkspaceHooks !== false`:
 *    - `<cwd>/.openagents/settings.json` (`source: "projectSettings"`)
 *    - `<cwd>/.psionic/settings.json` (`source: "projectSettings"`)
 *    - `<cwd>/.psionic/settings.local.json` (`source: "localSettings"`)
 */
export function loadPersistedHookDefinitions(
  options: LoadPersistedHooksOptions
): LoadedPersistedHooks {
  const home = options.homeDir ?? os.homedir()
  const trustWorkspace = options.trustWorkspaceHooks !== false

  const sources: Array<{ readonly filePath: string; readonly source: HookConfigSource }> = [
    {
      filePath: path.join(home, ".openagents", "psionic-code", "settings.json"),
      source: "userSettings"
    }
  ]

  if (trustWorkspace) {
    sources.push(
      {
        filePath: path.join(options.cwd, ".openagents", "settings.json"),
        source: "projectSettings"
      },
      {
        filePath: path.join(options.cwd, ".psionic", "settings.json"),
        source: "projectSettings"
      },
      {
        filePath: path.join(options.cwd, ".psionic", "settings.local.json"),
        source: "localSettings"
      }
    )
  }

  const hooks: Array<HookDefinition> = []
  const loadedFiles: Array<string> = []
  for (const entry of sources) {
    try {
      if (!fs.existsSync(entry.filePath)) continue
      const raw = fs.readFileSync(entry.filePath, "utf8")
      const parsed = parseHookDefinitionsFromSettingsJson(raw, entry.source)
      if (parsed.length > 0) {
        hooks.push(...parsed)
        loadedFiles.push(entry.filePath)
      }
    } catch {
      // Ignore unreadable settings file
    }
  }
  return { hooks, loadedFiles }
}

export interface HookRunnerOptions {
  readonly cwd: string
  readonly homeDir?: string | undefined
  readonly sessionHooks?: ReadonlyArray<HookDefinition> | undefined
  readonly pluginHooks?: ReadonlyArray<HookDefinition> | undefined
  readonly managedHooks?: ReadonlyArray<HookDefinition> | undefined
  readonly allowManagedHooksOnly?: boolean | undefined
  readonly loadSettingsHooks?: boolean | undefined
  readonly trustWorkspaceHooks?: boolean | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly lookupImpl?: WebFetchDnsLookup | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly agentExecutor?: AgentHookExecutor | undefined
  readonly agentTools?: ReadonlyArray<WorkspaceTool> | undefined
  readonly asyncRegistry?: AsyncHookRegistry | undefined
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

const EMPTY_COMPOSED_DECISION: ComposedHookDecision = Object.freeze({
  continue: true,
  blockingErrors: []
})

const MAX_RECENT_RECEIPTS = 64

/**
 * Format drained async hook completions into a ready-to-inject `<system-reminder>` block
 * summarizing `additionalContext`, `systemMessage`, and non-zero exit / failure diagnostics.
 * Returns `undefined` when no completed async hooks produced actionable output.
 */
export function formatAsyncHookSystemReminder(
  completions: ReadonlyArray<AsyncHookCompletion>
): string | undefined {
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

  const lines: Array<string> = [
    "<system-reminder>",
    `<async-hook-results count="${meaningful.length}">`
  ]
  for (const item of meaningful) {
    const r = item.result
    const outcome = r.decision ?? (r.ok ? "ok" : "error")
    const exitPart =
      r.exitCode !== undefined && r.exitCode !== 0 ? ` exit=${r.exitCode}` : ""
    lines.push(
      `[hook:${item.hookName} event=${item.event} backend=${item.backend} outcome=${outcome}${exitPart} duration=${r.durationMs}ms]`
    )
    if (r.additionalContext && r.additionalContext.trim().length > 0) {
      lines.push(r.additionalContext.trim())
    }
    if (r.systemMessage && r.systemMessage.trim().length > 0) {
      lines.push(`System message: ${r.systemMessage.trim()}`)
    }
    if (r.reason && r.reason.trim().length > 0) {
      lines.push(`Reason: ${r.reason.trim()}`)
    }
    if (!r.ok && r.error && r.error.trim().length > 0 && r.error.trim() !== r.reason?.trim()) {
      lines.push(`Error: ${r.error.trim()}`)
    }
  }
  lines.push("</async-hook-results>")
  lines.push("</system-reminder>")
  return lines.join("\n")
}

/**
 * Immutable startup-snapshot lifecycle hook runner.
 *
 * Security invariant: hooks are captured ONCE at session startup into a frozen array.
 * Mid-session disk writes to settings files NEVER execute until `reload()` (`/hooks reload`)
 * is explicitly invoked.
 */
export class HookRunner {
  private readonly cwd: string
  private readonly homeDir: string | undefined
  private readonly sessionHooks: ReadonlyArray<HookDefinition>
  private pluginHooks: ReadonlyArray<HookDefinition>
  private managedHooks: ReadonlyArray<HookDefinition>
  private allowManagedHooksOnly: boolean
  private readonly loadSettingsHooks: boolean
  private readonly trustWorkspaceHooks: boolean
  private readonly defaultFetchImpl: typeof fetch | undefined
  private readonly defaultLookupImpl: WebFetchDnsLookup | undefined
  private readonly defaultEnv: Readonly<Record<string, string | undefined>> | undefined
  private readonly defaultAgentExecutor: AgentHookExecutor | undefined
  private defaultAgentTools: ReadonlyArray<WorkspaceTool> | undefined
  private readonly asyncRegistry: AsyncHookRegistry
  private readonly ownsAsyncRegistry: boolean

  private snapshot: ReadonlyArray<HookDefinition> = Object.freeze([])
  private loadedFiles: ReadonlyArray<string> = Object.freeze([])
  private snapshotVersion = 0
  private capturedAt = new Date().toISOString()
  private readonly recentReceipts: Array<HookExecutionResult> = []

  constructor(options: HookRunnerOptions) {
    this.cwd = options.cwd
    this.homeDir = options.homeDir
    this.sessionHooks = Object.freeze(
      (options.sessionHooks ?? []).map((h) => Object.freeze({ ...h, source: h.source ?? "session" }))
    )
    this.pluginHooks = Object.freeze(
      (options.pluginHooks ?? []).map((h) => Object.freeze({ ...h, source: h.source ?? "plugin" }))
    )
    this.managedHooks = Object.freeze(
      (options.managedHooks ?? []).map((h) => Object.freeze({ ...h, source: "policy" as const }))
    )
    this.allowManagedHooksOnly = options.allowManagedHooksOnly === true
    this.loadSettingsHooks = options.loadSettingsHooks !== false
    this.trustWorkspaceHooks = options.trustWorkspaceHooks !== false
    this.defaultFetchImpl = options.fetchImpl
    this.defaultLookupImpl = options.lookupImpl
    this.defaultEnv = options.env
    this.defaultAgentExecutor = options.agentExecutor
    this.defaultAgentTools = options.agentTools
    if (options.asyncRegistry) {
      this.asyncRegistry = options.asyncRegistry
      this.ownsAsyncRegistry = false
    } else {
      this.asyncRegistry = new AsyncHookRegistry({
        onComplete: (completion) => {
          this.recordReceipts([completion.result])
        }
      })
      this.ownsAsyncRegistry = true
    }
    this.captureSnapshot()
  }

  private captureSnapshot(): HookReloadResult {
    const previousCount = this.snapshot.length
    if (this.allowManagedHooksOnly) {
      this.snapshot = Object.freeze([...this.managedHooks])
      this.loadedFiles = Object.freeze([])
      this.snapshotVersion += 1
      this.capturedAt = new Date().toISOString()
      return {
        version: this.snapshotVersion,
        previousCount,
        nextCount: this.snapshot.length,
        loadedFiles: this.loadedFiles,
        capturedAt: this.capturedAt
      }
    }

    const persisted = this.loadSettingsHooks
      ? loadPersistedHookDefinitions({
          cwd: this.cwd,
          homeDir: this.homeDir,
          trustWorkspaceHooks: this.trustWorkspaceHooks
        })
      : { hooks: [], loadedFiles: [] }

    const combined: Array<HookDefinition> = [
      ...this.managedHooks,
      ...this.sessionHooks,
      ...this.pluginHooks,
      ...persisted.hooks.map((h) => Object.freeze({ ...h }))
    ]

    this.snapshot = Object.freeze(combined)
    this.loadedFiles = Object.freeze([...persisted.loadedFiles])
    this.snapshotVersion += 1
    this.capturedAt = new Date().toISOString()

    return {
      version: this.snapshotVersion,
      previousCount,
      nextCount: this.snapshot.length,
      loadedFiles: this.loadedFiles,
      capturedAt: this.capturedAt
    }
  }

  /**
   * Explicitly reload hook definitions from disk into a fresh immutable snapshot.
   */
  reload(): HookReloadResult {
    return this.captureSnapshot()
  }

  /**
   * Atomically swap plugin-contributed hook definitions and recapture the snapshot.
   */
  setPluginHooks(hooks: ReadonlyArray<HookDefinition>): HookReloadResult {
    this.pluginHooks = Object.freeze(
      hooks.map((h) => Object.freeze({ ...h, source: h.source ?? "plugin" }))
    )
    return this.captureSnapshot()
  }

  /**
   * Attach or update the workspace tools exposed to `type: "agent"` hooks
   * (automatically filtered to read-only + hook tool allowlist at execution time).
   */
  setAgentTools(tools: ReadonlyArray<WorkspaceTool>): void {
    this.defaultAgentTools = Object.freeze([...tools])
  }

  getAgentTools(): ReadonlyArray<WorkspaceTool> {
    return this.defaultAgentTools ?? []
  }

  getSnapshot(): ReadonlyArray<HookDefinition> {
    return this.snapshot
  }

  getSnapshotVersion(): number {
    return this.snapshotVersion
  }

  getCapturedAt(): string {
    return this.capturedAt
  }

  getLoadedFiles(): ReadonlyArray<string> {
    return this.loadedFiles
  }

  getRecentReceipts(): ReadonlyArray<HookExecutionResult> {
    return [...this.recentReceipts]
  }

  hasHooksForEvent(event: HookEventPayload["event"]): boolean {
    return this.snapshot.some((h) => h.event === event)
  }

  getAsyncRegistry(): AsyncHookRegistry {
    return this.asyncRegistry
  }

  drainAsyncHookResults(): ReadonlyArray<AsyncHookCompletion> {
    return this.asyncRegistry.drainCompleted()
  }

  drainAsyncHookAttachment(): string | undefined {
    const drained = this.asyncRegistry.drainCompleted()
    return formatAsyncHookSystemReminder(drained)
  }

  async waitForAsyncHooks(timeoutMs?: number): Promise<ReadonlyArray<AsyncHookCompletion>> {
    return this.asyncRegistry.waitForAll(timeoutMs)
  }

  async dispose(timeoutMs?: number): Promise<void> {
    if (this.ownsAsyncRegistry) {
      await this.asyncRegistry.dispose(timeoutMs)
    } else {
      this.asyncRegistry.abortAll()
    }
  }

  dryRun(payload: HookEventPayload): HookDryRunReport {
    return dryRunHooks(this.snapshot, payload)
  }

  private recordReceipts(results: ReadonlyArray<HookExecutionResult>): void {
    for (const r of results) {
      this.recentReceipts.push(r)
    }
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
    } = {}
  ): Effect.Effect<HookDispatchResult> {
    const currentSnapshot = this.snapshot
    const syncMatched: Array<{ readonly hook: HookDefinition; readonly index: number }> = []
    const asyncMatched: Array<{ readonly hook: HookDefinition; readonly index: number }> = []
    for (let i = 0; i < currentSnapshot.length; i += 1) {
      const hook = currentSnapshot[i]!
      if (matchesHookSpec(hook, payload)) {
        if (hook.async === true) {
          asyncMatched.push({ hook, index: i })
        } else {
          syncMatched.push({ hook, index: i })
        }
      }
    }

    const totalMatched = syncMatched.length + asyncMatched.length
    if (totalMatched === 0) {
      return Effect.succeed({
        matchedCount: 0,
        results: [],
        composed: EMPTY_COMPOSED_DECISION
      })
    }

    const runtimeContext: HookRuntimeContext = {
      cwd: this.cwd,
      endpoint: overrides.endpoint,
      fetchImpl: overrides.fetchImpl ?? this.defaultFetchImpl,
      lookupImpl: overrides.lookupImpl ?? this.defaultLookupImpl,
      signal: overrides.signal,
      env: this.defaultEnv,
      agentExecutor: overrides.agentExecutor ?? this.defaultAgentExecutor,
      agentTools: overrides.agentTools ?? this.defaultAgentTools
    }

    const self = this
    return Effect.gen(function* () {
      // Spawn async hooks non-blockingly first so they run immediately in background
      const asyncHandles: Array<AsyncHookHandle> = []
      for (const { hook, index } of asyncMatched) {
        const hookName = getHookDisplayName(hook, index)
        const handle = self.asyncRegistry.start({
          hookName,
          event: hook.event,
          backend: hook.type,
          callerSignal: overrides.signal,
          execute: (signal) =>
            Effect.runPromise(
              executeHookDefinition(
                hook,
                payload,
                { ...runtimeContext, signal },
                index
              )
            )
        })
        if (!self.ownsAsyncRegistry) {
          void handle.promise.then((completion) => {
            self.recordReceipts([completion.result])
          })
        }
        asyncHandles.push(handle)
      }

      if (syncMatched.length === 0) {
        return {
          matchedCount: totalMatched,
          results: [],
          composed: EMPTY_COMPOSED_DECISION,
          ...(asyncHandles.length > 0 ? { asyncHandles } : {})
        }
      }

      const results = yield* Effect.forEach(
        syncMatched,
        ({ hook, index }) => executeHookDefinition(hook, payload, runtimeContext, index),
        { concurrency: 8 }
      )
      self.recordReceipts(results)
      const composed = composeHookDecisions(results)
      return {
        matchedCount: totalMatched,
        results,
        composed,
        ...(asyncHandles.length > 0 ? { asyncHandles } : {})
      }
    })
  }

  formatStatus(): string {
    const lines: Array<string> = [
      `Hooks snapshot: v${this.snapshotVersion} (${this.snapshot.length} active hook${this.snapshot.length === 1 ? "" : "s"}, captured ${this.capturedAt})`,
      `Workspace hooks trusted: ${this.trustWorkspaceHooks ? "yes" : "no"}`
    ]
    if (this.loadedFiles.length > 0) {
      lines.push(`Loaded settings files: ${this.loadedFiles.join(", ")}`)
    }
    if (this.snapshot.length === 0) {
      lines.push("Active hooks: (none)")
    } else {
      lines.push("Active hooks:")
      for (const h of this.snapshot.slice(0, 25)) {
        const matcherPart = h.matcher ? ` matcher=${h.matcher}` : ""
        const ifPart =
          h.if !== undefined
            ? ` if=${typeof h.if === "string" ? h.if : JSON.stringify(h.if)}`
            : ""
        const failPart = h.onFailure === "block" ? " onFailure=block" : ""
        const asyncPart = h.async === true ? " async=true" : ""
        const label = h.name ? `${h.name} ` : ""
        lines.push(`  • [${h.source ?? "session"}] ${h.event} (${h.type}) ${label}${matcherPart}${ifPart}${asyncPart}${failPart}`.replace(/\s+/g, " ").replace(" •", "  •"))
      }
      if (this.snapshot.length > 25) {
        lines.push(`  … (+${this.snapshot.length - 25} more)`)
      }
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
