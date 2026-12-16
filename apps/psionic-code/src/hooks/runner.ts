/**
 * Declarative lifecycle Hook System — Persisted execution backends (`command`, `http`, `prompt`)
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
import {
  HookOutputSchema,
  composeHookDecisions,
  matchesHookSpec,
  parseHookDefinitionsFromSettingsJson,
  type ComposedHookDecision,
  type HookConfigSource,
  type HookDefinition,
  type HookEventPayload,
  type HookExecutionResult,
  type HookOutput
} from "./schema.ts"

export const DEFAULT_HOOK_TIMEOUT_MS = 10_000
export const MIN_HOOK_TIMEOUT_MS = 50
export const MAX_HOOK_TIMEOUT_MS = 60_000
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
  | { readonly ok: true; readonly output: HookOutput }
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

  const tryDecode = (candidate: string): HookOutput | undefined => {
    try {
      const parsed: unknown = JSON.parse(candidate)
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return undefined
      }
      const decoded = Schema.decodeUnknownOption(HookOutputSchema)(parsed)
      return Option.isSome(decoded) ? decoded.value : undefined
    } catch {
      return undefined
    }
  }

  const direct = tryDecode(unfenced)
  if (direct !== undefined) {
    return { ok: true, output: direct }
  }

  // Fallback for noisy scripts that emit log lines before a final JSON line
  const lines = unfenced.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0)
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]!
    if (line.startsWith("{") && line.endsWith("}")) {
      const parsedLine = tryDecode(line)
      if (parsedLine !== undefined) {
        return { ok: true, output: parsedLine }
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

export interface HookRuntimeContext {
  readonly cwd: string
  readonly endpoint?: ChatEndpoint | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly lookupImpl?: WebFetchDnsLookup | undefined
  readonly signal?: AbortSignal | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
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
    if ("decision" in obj || "reason" in obj || "additionalContext" in obj || "continue" in obj) {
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
  }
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
}

const EMPTY_COMPOSED_DECISION: ComposedHookDecision = Object.freeze({
  continue: true,
  blockingErrors: []
})

const MAX_RECENT_RECEIPTS = 64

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
    } = {}
  ): Effect.Effect<HookDispatchResult> {
    const currentSnapshot = this.snapshot
    const matched: Array<{ readonly hook: HookDefinition; readonly index: number }> = []
    for (let i = 0; i < currentSnapshot.length; i += 1) {
      const hook = currentSnapshot[i]!
      if (matchesHookSpec(hook, payload)) {
        matched.push({ hook, index: i })
      }
    }

    if (matched.length === 0) {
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
      env: this.defaultEnv
    }

    const self = this
    return Effect.gen(function* () {
      const results = yield* Effect.forEach(
        matched,
        ({ hook, index }) => executeHookDefinition(hook, payload, runtimeContext, index),
        { concurrency: 8 }
      )
      self.recordReceipts(results)
      const composed = composeHookDecisions(results)
      return {
        matchedCount: matched.length,
        results,
        composed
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
        const label = h.name ? `${h.name} ` : ""
        lines.push(`  • [${h.source ?? "session"}] ${h.event} (${h.type}) ${label}${matcherPart}${ifPart}${failPart}`.replace(/\s+/g, " ").replace(" •", "  •"))
      }
      if (this.snapshot.length > 25) {
        lines.push(`  … (+${this.snapshot.length - 25} more)`)
      }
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
