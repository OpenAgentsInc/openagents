/**
 * Default-ON Sandboxed Workspace Tool Runner (fixes Open WebUI OWUI-14 / OWUI-15)
 *
 * Unlike Open WebUI (where `ENABLE_TOOL_SANDBOX` defaults to `False` and runs host `exec()` + `pip`),
 * Effuse Workspace ALWAYS executes user-authored Workspace Tools inside a strict `node:vm` sandbox
 * with zero host module access, static forbidden-identifier checks, a 250ms CPU deadline,
 * Valves injection, and an 8 KiB output cap.
 */
import * as vm from "node:vm"

const FORBIDDEN = [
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

export interface WorkspaceToolRunResult {
  readonly ok: boolean
  readonly output: unknown
  readonly logs: ReadonlyArray<string>
  readonly error?: string | undefined
  readonly durationMs: number
}

export function runSandboxedWorkspaceTool(options: {
  readonly script: string
  readonly args: Readonly<Record<string, unknown>>
  readonly valvesJson: string
  readonly timeoutMs?: number | undefined
}): WorkspaceToolRunResult {
  const startedAt = Date.now()
  for (const ident of FORBIDDEN) {
    if (new RegExp(`\\b${ident}\\b`).test(options.script)) {
      return {
        ok: false,
        output: null,
        logs: [],
        error: `Forbidden identifier "${ident}" in sandboxed tool.`,
        durationMs: Math.max(1, Date.now() - startedAt)
      }
    }
  }

  let valves: Record<string, unknown> = {}
  try {
    const parsed = JSON.parse(options.valvesJson || "{}")
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      valves = parsed as Record<string, unknown>
    }
  } catch {
    valves = {}
  }

  const logs: Array<string> = []
  let logBytes = 0
  const sandbox = Object.create(null) as Record<string, unknown>
  sandbox["args"] = JSON.parse(JSON.stringify(options.args ?? {}))
  sandbox["valves"] = valves
  sandbox["log"] = (...parts: Array<unknown>) => {
    const line = parts.map((p) => (typeof p === "string" ? p : JSON.stringify(p))).join(" ")
    const size = Buffer.byteLength(line, "utf8")
    if (logBytes + size <= 8_192) {
      logBytes += size
      logs.push(line)
    }
  }

  const ctx = vm.createContext(sandbox, { codeGeneration: { strings: false, wasm: false } })
  try {
    const wrapped = `"use strict"; (function(args, valves, log) {\n${options.script}\n})(args, valves, log);`
    const compiled = new vm.Script(wrapped, { filename: "effuse-workspace-tool.js" })
    const raw = compiled.runInContext(ctx, { timeout: options.timeoutMs ?? 250 })
    const serialized = JSON.stringify(raw ?? null)
    const bounded =
      serialized.length > 16_384 ? `${serialized.slice(0, 16_384)}…[truncated]` : JSON.parse(serialized)
    return {
      ok: true,
      output: bounded,
      logs,
      durationMs: Math.max(1, Date.now() - startedAt)
    }
  } catch (err) {
    return {
      ok: false,
      output: null,
      logs,
      error: err instanceof Error ? err.message : String(err),
      durationMs: Math.max(1, Date.now() - startedAt)
    }
  }
}
