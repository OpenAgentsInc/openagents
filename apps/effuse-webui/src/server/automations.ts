/**
 * OWUI-A4 Clean-Room Primitive: Code-First Headless Automation Escalation
 *
 * Runs user automation scripts in a locked-down `node:vm` sandbox with:
 * - Static pre-validation rejecting host escape identifiers and extracting `callTool("...")` allowlist
 * - Hard CPU deadline (`250 ms` default)
 * - Bounded log capture (`<= 8 KiB` — fixing Open WebUI's unbounded Monty print buffering)
 * - Zero LLM tokens consumed when the script returns `{ prompt: null }` or omits `prompt`
 */
import * as vm from "node:vm"

export const AUTOMATION_TIMEOUT_MS = 250 as const
export const AUTOMATION_MAX_LOG_BYTES = 8_192 as const
export const AUTOMATION_MAX_TOOL_CALLS = 16 as const

const FORBIDDEN_IDENTIFIERS = [
  "process",
  "require",
  "globalThis",
  "global",
  "Function",
  "eval",
  "__proto__",
  "prototype",
  "constructor",
  "Reflect",
  "Proxy",
  "import"
] as const

export interface AutomationStaticCheck {
  readonly ok: boolean
  readonly allowedTools: ReadonlyArray<string>
  readonly error?: string | undefined
}

export function validateAutomationScript(script: string): AutomationStaticCheck {
  for (const ident of FORBIDDEN_IDENTIFIERS) {
    const re = new RegExp(`\\b${ident}\\b`)
    if (re.test(script)) {
      return {
        ok: false,
        allowedTools: [],
        error: `Forbidden identifier "${ident}" in sandboxed automation script.`
      }
    }
  }
  const allowed = new Set<string>()
  const callRe = /\bcallTool\s*\(\s*(?:(["'])([a-zA-Z0-9_.:-]+)\1|([^,)]+))/g
  let match: RegExpExecArray | null
  while ((match = callRe.exec(script)) !== null) {
    if (match[2]) {
      allowed.add(match[2])
    } else {
      return {
        ok: false,
        allowedTools: [],
        error: `callTool() requires a static string literal tool name.`
      }
    }
  }
  return {
    ok: true,
    allowedTools: [...allowed].sort((a, b) => a.localeCompare(b))
  }
}

export interface AutomationRunResult {
  readonly ok: boolean
  readonly status: "silent" | "escalated" | "error"
  readonly nextState: Record<string, unknown>
  readonly prompt: string | null
  readonly output: string
  readonly toolCallsUsed: number
  readonly durationMs: number
}

export function runSandboxedAutomation(options: {
  readonly script: string
  readonly state: Record<string, unknown>
  readonly toolInvoker: (name: string, args: Record<string, unknown>) => unknown
  readonly timeoutMs?: number | undefined
}): AutomationRunResult {
  const startedAt = Date.now()
  const check = validateAutomationScript(options.script)
  if (!check.ok) {
    return {
      ok: false,
      status: "error",
      nextState: options.state,
      prompt: null,
      output: check.error ?? "Script validation failed.",
      toolCallsUsed: 0,
      durationMs: Math.max(1, Date.now() - startedAt)
    }
  }

  const allowedSet = new Set(check.allowedTools)
  const logs: Array<string> = []
  let logBytes = 0
  let toolCallsUsed = 0

  const appendLog = (line: string): void => {
    const clean = String(line)
    const size = Buffer.byteLength(clean, "utf8")
    if (logBytes + size > AUTOMATION_MAX_LOG_BYTES) {
      if (!logs[logs.length - 1]?.includes("[log truncated]")) {
        logs.push("[log truncated]")
      }
      return
    }
    logBytes += size
    logs.push(clean)
  }

  const safeState = JSON.parse(JSON.stringify(options.state)) as Record<string, unknown>

  const sandbox = Object.create(null) as Record<string, unknown>
  sandbox["state"] = safeState
  sandbox["log"] = (...parts: Array<unknown>) => {
    appendLog(parts.map((p) => (typeof p === "string" ? p : JSON.stringify(p))).join(" "))
  }
  sandbox["callTool"] = (name: unknown, args?: unknown) => {
    if (typeof name !== "string" || !allowedSet.has(name)) {
      throw new Error(`Tool "${String(name)}" is not statically allowlisted.`)
    }
    toolCallsUsed += 1
    if (toolCallsUsed > AUTOMATION_MAX_TOOL_CALLS) {
      throw new Error(`Exceeded max ${AUTOMATION_MAX_TOOL_CALLS} tool calls per automation run.`)
    }
    const argObj =
      typeof args === "object" && args !== null && !Array.isArray(args)
        ? (JSON.parse(JSON.stringify(args)) as Record<string, unknown>)
        : {}
    const result = options.toolInvoker(name, argObj)
    return JSON.parse(JSON.stringify(result ?? null))
  }

  const context = vm.createContext(sandbox, {
    codeGeneration: { strings: false, wasm: false }
  })

  try {
    const wrapped = `"use strict"; (function(state, callTool, log) {\n${options.script}\n})(state, callTool, log);`
    const compiled = new vm.Script(wrapped, { filename: "effuse-automation.js" })
    const raw = compiled.runInContext(context, {
      timeout: options.timeoutMs ?? AUTOMATION_TIMEOUT_MS
    }) as unknown

    let nextState = safeState
    let prompt: string | null = null
    if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
      const rec = raw as Record<string, unknown>
      if (typeof rec["state"] === "object" && rec["state"] !== null && !Array.isArray(rec["state"])) {
        nextState = JSON.parse(JSON.stringify(rec["state"])) as Record<string, unknown>
      }
      if (typeof rec["prompt"] === "string" && rec["prompt"].trim().length > 0) {
        prompt = rec["prompt"].trim().slice(0, 4_000)
      }
    }

    return {
      ok: true,
      status: prompt !== null ? "escalated" : "silent",
      nextState,
      prompt,
      output: logs.join("\n") || (prompt ? "Escalated to model turn." : "Silent check complete (0 tokens)."),
      toolCallsUsed,
      durationMs: Math.max(1, Date.now() - startedAt)
    }
  } catch (err) {
    return {
      ok: false,
      status: "error",
      nextState: options.state,
      prompt: null,
      output: err instanceof Error ? err.message : String(err),
      toolCallsUsed,
      durationMs: Math.max(1, Date.now() - startedAt)
    }
  }
}
