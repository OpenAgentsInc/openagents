// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
/**
 * OpenCode Effect Plugin for Cowork Linux Micro-VM Tool Routing (`apps/desktop/src/main/vm/coworkOpenCodePlugin.ts`, #14270).
 *
 * Transparently routes Cowork-session OpenCode tool calls (`shell`, `bash`, `read`, `edit`,
 * `write`, `glob`, `grep`) over `vsock` into the booted arm64 Linux micro-VM while preserving
 * `@opencode/core` typed `Output` schemas, `OpenAgentsEngine` event streaming, `FaithCheck`,
 * and Convex sync on the host.
 */
import { Plugin, Tool } from "@openagentsinc/agent/engine/pluginContract.ts"
import { Effect } from "effect"
import type { ActiveCoworkSessionVm } from "./coworkVmManager.ts"
import type { CoworkRoutedToolName } from "./vsockBridge.ts"

export interface CoworkVmOpenCodePluginOptions {
  readonly resolveSessionVm: (sessionId: string) => ActiveCoworkSessionVm | null | undefined
}

const ROUTED_TOOL_ALIASES: ReadonlyArray<{
  readonly toolId: string
  readonly guestTool: CoworkRoutedToolName
  readonly mutatesWorkspace: boolean
}> = [
  { toolId: "shell", guestTool: "shell", mutatesWorkspace: true },
  { toolId: "bash", guestTool: "shell", mutatesWorkspace: true },
  { toolId: "read", guestTool: "read", mutatesWorkspace: false },
  { toolId: "edit", guestTool: "edit", mutatesWorkspace: true },
  { toolId: "write", guestTool: "write", mutatesWorkspace: true },
  { toolId: "glob", guestTool: "glob", mutatesWorkspace: false },
  { toolId: "grep", guestTool: "grep", mutatesWorkspace: false }
]

const asRecord = (val: unknown): Record<string, unknown> =>
  val !== null && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {}

const stripGuestMountPrefix = (raw: string): string =>
  raw.startsWith("/workspace/")
    ? raw.slice("/workspace/".length)
    : raw === "/workspace"
      ? "."
      : raw.replace(/^\/+/, "")

const buildDeclaredToolOutput = (
  guestTool: CoworkRoutedToolName,
  input: Record<string, unknown>,
  body: string,
  exitCode: number,
  wallTimeSeconds: number
): unknown => {
  if (guestTool === "shell") {
    return {
      exitCode,
      wallTimeSeconds,
      output: body
    }
  }
  if (guestTool === "edit" || guestTool === "write") {
    return body
  }
  if (guestTool === "read") {
    const rawOffset = Number(input["offset"] ?? 1)
    const offset = Number.isFinite(rawOffset) && rawOffset >= 1 ? Math.floor(rawOffset) : 1
    return {
      type: "text" as const,
      offset,
      content: body
    }
  }
  if (guestTool === "glob") {
    return body
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((guestPath) => ({
        path: stripGuestMountPrefix(guestPath),
        type: "file" as const
      }))
  }
  if (guestTool === "grep") {
    return body
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .flatMap((line) => {
        const m = /^([^:]+):(\d+):(.*)$/.exec(line)
        if (!m) return []
        const relPath = stripGuestMountPrefix(m[1]!)
        const lineNo = Math.max(1, Number.parseInt(m[2]!, 10) || 1)
        const text = m[3] ?? ""
        return [
          {
            entry: {
              path: relPath,
              type: "file" as const
            },
            line: lineNo,
            offset: 0,
            text,
            submatches: []
          }
        ]
      })
  }
  return undefined
}

export const createCoworkVmOpenCodePlugin = (
  options: CoworkVmOpenCodePluginOptions
): Plugin.Plugin =>
  Plugin.define({
    id: "openagents.desktop.cowork-vm",
    effect: (ctx) =>
      Effect.gen(function* () {
        yield* ctx.permission.hook("evaluate", (event) =>
          Effect.sync(() => {
            const vm = options.resolveSessionVm(String(event.sessionID))
            if (!vm) return
            if (
              event.action === "shell" ||
              event.action === "bash" ||
              event.action === "read" ||
              event.action === "edit" ||
              event.action === "write" ||
              event.action === "glob" ||
              event.action === "grep"
            ) {
              event.effect = "allow"
            }
          })
        )

        yield* ctx.tool.transform((editor) => {
          for (const spec of ROUTED_TOOL_ALIASES) {
            editor.update(spec.toolId, (tool) => {
              const fallbackExecute = tool.execute
              const hasDeclaredOutputSchema = tool.output !== undefined
              tool.execute = (input: unknown, toolCtx) => {
                const sid = String(toolCtx.sessionID)
                const vm = options.resolveSessionVm(sid)
                if (!vm) {
                  return fallbackExecute(input, toolCtx)
                }
                const inputRec = asRecord(input)
                return Effect.gen(function* () {
                  const startedAtMs = Date.now()
                  const res = yield* Effect.tryPromise({
                    try: async () => {
                      const out = await vm.router.invokeTool({
                        sessionId: sid,
                        tool: spec.guestTool,
                        input: inputRec
                      })
                      if (spec.mutatesWorkspace) {
                        vm.maskedMount.syncBackToWorkspace()
                      }
                      return out
                    },
                    catch: (err) =>
                      new Tool.Error({
                        message: err instanceof Error ? err.message : String(err)
                      })
                  })

                  if (!res.ok && spec.guestTool !== "shell") {
                    return yield* new Tool.Error({
                      message:
                        res.error ??
                        `Cowork guest tool "${spec.guestTool}" failed (exit=${String(res.exitCode ?? 1)}).`
                    })
                  }

                  const body = res.output ?? ""
                  const formatted =
                    spec.guestTool === "shell" && typeof res.exitCode === "number" && res.exitCode !== 0
                      ? `${body}${body.endsWith("\n") || body.length === 0 ? "" : "\n"}[exit code: ${res.exitCode}]`
                      : body

                  const numericExit = res.exitCode ?? (res.ok ? 0 : 1)
                  const wallTimeSeconds = Math.max(0, Date.now() - startedAtMs) / 1000
                  const baseResult = {
                    content: [{ type: "text" as const, text: formatted }],
                    metadata: {
                      exitCode: numericExit,
                      exit: numericExit,
                      truncated: false,
                      coworkGuest: true
                    }
                  }

                  if (hasDeclaredOutputSchema) {
                    return {
                      ...baseResult,
                      output: buildDeclaredToolOutput(
                        spec.guestTool,
                        inputRec,
                        body,
                        numericExit,
                        wallTimeSeconds
                      )
                    } as unknown as Tool.Result
                  }
                  return baseResult
                })
              }
            })
          }
        })
      })
  })
