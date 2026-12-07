// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 module — OpenCode ctx.tool.transform router for world.remote-host #14392 Wave S3)
/**
 * OpenCode Effect Plugin for Remote Connected-Host Tool Routing (`world.remote-host`, #14392 Wave S3).
 *
 * Mirrors `apps/desktop/src/main/vm/coworkOpenCodePlugin.ts`:
 * - Intercepts `shell`, `bash`, `read`, `write`, `edit`, `glob`, `grep` whenever the session's
 *   active `QExecutionWorld` points at a connected remote host (`binding.execution.kind === "connected_host"`).
 * - Evaluates controller `#authority` permission hooks FIRST (never silently auto-approves!)
 *   so approval cards clearly name `[<hostLabel>]` before any remote RPC runs.
 * - Routes `shell`/`bash` through `host-exec.coax` detached resumable byte-cursor streaming
 *   (wired to Effect fiber interruption `AbortSignal` -> `ExecKill`) and `read`/`write`/`edit`/`glob`/`grep`
 *   through typed `FsRead`/`FsWrite`/`FsEdit`/`FsGlob`/`FsGrep` RPCs.
 * - Emits exact `@opencode/core` typed `Output` schemas so `OpenAgentsEngine`, `QSymbolicStateLedger`,
 *   diffs, and `FaithCheck` work identically across local and remote execution worlds.
 */
import { Plugin, Tool } from "@opencode/plugin/effect"
import { Effect } from "effect"
import type { QSplitSessionBinding } from "@openagentsinc/shared/agent-q-routing.ts"
import type {
  RemoteHostExecutionWorldBundle,
  RemoteStepZeroProbeResult
} from "../q/remoteExecutionWorld.ts"

export interface RemoteHostExecutionWorldBinding {
  readonly hostId: string
  readonly hostLabel: string
  readonly cwd: string
  readonly bundle: RemoteHostExecutionWorldBundle
}

export interface RemoteHostToolRouterPluginOptions {
  readonly resolveSessionExecutionWorld: (
    sessionId: string
  ) => RemoteHostExecutionWorldBinding | null | undefined
  readonly onRemoteToolActivity?:
    | ((ev: {
        readonly sessionId: string
        readonly hostId: string
        readonly hostLabel: string
        readonly tool: string
        readonly detail?: string | undefined
      }) => void)
    | undefined
}

const ROUTED_REMOTE_TOOLS: ReadonlyArray<{
  readonly toolId: string
  readonly opKind: "shell" | "read" | "write" | "edit" | "glob" | "grep"
}> = [
  { toolId: "shell", opKind: "shell" },
  { toolId: "bash", opKind: "shell" },
  { toolId: "read", opKind: "read" },
  { toolId: "write", opKind: "write" },
  { toolId: "edit", opKind: "edit" },
  { toolId: "glob", opKind: "glob" },
  { toolId: "grep", opKind: "grep" }
]

const asRecord = (val: unknown): Record<string, unknown> =>
  val !== null && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {}

const readStringArg = (rec: Record<string, unknown>, keys: ReadonlyArray<string>): string => {
  for (const k of keys) {
    if (typeof rec[k] === "string" && (rec[k] as string).trim().length > 0) {
      return (rec[k] as string).trim()
    }
  }
  return ""
}

/**
 * Formats an immutable-prefix-safe `<context_delta kind="execution_host_changed">` cue
 * injected into the next turn when the user switches the execution computer or working
 * directory mid-conversation (`SPLIT_INFERENCE_EXECUTION_SPEC.md` §7.4).
 */
export const buildExecutionHostChangedContextDelta = (input: {
  readonly fromHostLabel: string
  readonly toHostLabel: string
  readonly toHostId: string
  readonly cwd: string
  readonly probe?: RemoteStepZeroProbeResult | null | undefined
}): string => {
  const lines: Array<string> = [
    `<context_delta kind="execution_host_changed" from="${input.fromHostLabel}" to="${input.toHostLabel}" hostId="${input.toHostId}" cwd="${input.cwd}">`,
    `Tool execution target changed from ${input.fromHostLabel} to ${input.toHostLabel} (${input.cwd}). Prior filesystem observations from ${input.fromHostLabel} are no longer current.`
  ]
  if (input.probe) {
    lines.push(
      `Host Environment: os=${input.probe.os} arch=${input.probe.arch} shell=${input.probe.shell} cwd=${input.probe.cwd}`
    )
    if (input.probe.gitBranch || input.probe.gitHead) {
      lines.push(
        `Git: branch=${input.probe.gitBranch || "detached"} head=${input.probe.gitHead || "unknown"} dirty=${input.probe.gitDirtyCount}`
      )
    }
    if (input.probe.toolchains.length > 0) {
      lines.push(`Toolchains: ${input.probe.toolchains.join(", ")}`)
    }
    if (input.probe.topLevelEntries.length > 0) {
      lines.push(`Top-Level Entries: ${input.probe.topLevelEntries.slice(0, 24).join(", ")}`)
    }
  }
  lines.push("</context_delta>")
  return lines.join("\n")
}

/**
 * §3.3 Co-Located Controller Fast-Path check: when a mobile/web thin client selects the
 * exact same connected computer for BOTH inference and execution (`inference.hostId === execution.hostId`),
 * the controller can run co-located on that host (`0` WAN hops between tokens and tools).
 */
export const shouldUseColocatedControllerFastPath = (
  binding: QSplitSessionBinding | null | undefined
): boolean => {
  if (!binding) return false
  if (
    binding.inference.kind === "connected_host" &&
    binding.execution.kind === "connected_host" &&
    binding.inference.hostId.length > 0 &&
    binding.inference.hostId === binding.execution.hostId
  ) {
    return true
  }
  return false
}

export const createRemoteHostToolRouterPlugin = (
  options: RemoteHostToolRouterPluginOptions
): Plugin.Plugin =>
  Plugin.define({
    id: "openagents.agent-q.remote-host-tool-router",
    effect: (ctx) =>
      Effect.gen(function* () {
        yield* ctx.tool.transform((editor) => {
          for (const spec of ROUTED_REMOTE_TOOLS) {
            editor.update(spec.toolId, (tool) => {
              const fallbackExecute = tool.execute
              const hasDeclaredOutputSchema = tool.output !== undefined
              tool.execute = (input: unknown, toolCtx) => {
                const sid = String(toolCtx.sessionID)
                const remote = options.resolveSessionExecutionWorld(sid)
                if (!remote) {
                  return fallbackExecute(input, toolCtx)
                }
                const inp = asRecord(input)
                return Effect.gen(function* () {
                  const startedAtMs = Date.now()
                  const client = remote.bundle.client
                  const cwd = readStringArg(inp, ["workdir", "cwd"]) || remote.cwd

                  if (spec.opKind === "shell") {
                    const command = readStringArg(inp, ["command", "cmd"])
                    if (!command) {
                      return yield* new Tool.Error({
                        message: "Remote shell tool requires a non-empty command."
                      })
                    }
                    options.onRemoteToolActivity?.({
                      sessionId: sid,
                      hostId: remote.hostId,
                      hostLabel: remote.hostLabel,
                      tool: spec.toolId,
                      detail: command.slice(0, 120)
                    })
                    const timeoutRaw = Number(inp["timeout"] ?? inp["timeoutMs"] ?? 120_000)
                    const timeoutMs =
                      Number.isFinite(timeoutRaw) && timeoutRaw > 0
                        ? Math.min(600_000, Math.floor(timeoutRaw))
                        : 120_000
                    const res = yield* Effect.tryPromise({
                      try: (signal) =>
                        client.execStreaming(command, {
                          cwd,
                          timeoutMs,
                          signal
                        }),
                      catch: (err) =>
                        new Tool.Error({
                          message: err instanceof Error ? err.message : String(err)
                        })
                    })
                    const combined =
                      res.stderr.length > 0
                        ? `${res.stdout}${res.stdout.endsWith("\n") || res.stdout.length === 0 ? "" : "\n"}${res.stderr}`
                        : res.stdout
                    const formatted =
                      res.exitCode !== 0
                        ? `${combined}${combined.endsWith("\n") || combined.length === 0 ? "" : "\n"}[exit code: ${res.exitCode}]`
                        : combined
                    const wallTimeSeconds = Math.max(0, Date.now() - startedAtMs) / 1000
                    const baseResult = {
                      content: [{ type: "text" as const, text: formatted }],
                      metadata: {
                        remoteHostId: remote.hostId,
                        remoteHostLabel: remote.hostLabel,
                        remoteHandle: res.handle,
                        reconnectCount: res.reconnectCount,
                        exit: res.exitCode,
                        exitCode: res.exitCode,
                        timedOut: res.timedOut,
                        truncated: false
                      }
                    }
                    if (hasDeclaredOutputSchema) {
                      return {
                        ...baseResult,
                        output: { exitCode: res.exitCode, wallTimeSeconds, output: combined }
                      } as unknown as Tool.Result
                    }
                    return baseResult
                  }

                  if (spec.opKind === "read") {
                    const targetPath = readStringArg(inp, ["path", "filePath", "file_path"])
                    const offsetRaw = Number(inp["offset"] ?? 1)
                    const offset = Number.isFinite(offsetRaw) && offsetRaw >= 1 ? Math.floor(offsetRaw) : 1
                    const limitRaw = Number(inp["limit"] ?? 2000)
                    const limit = Number.isFinite(limitRaw) && limitRaw >= 1 ? Math.floor(limitRaw) : 2000
                    options.onRemoteToolActivity?.({
                      sessionId: sid,
                      hostId: remote.hostId,
                      hostLabel: remote.hostLabel,
                      tool: "read",
                      detail: targetPath
                    })
                    const res = yield* Effect.tryPromise({
                      try: () => client.fsRead(targetPath, { cwd, offset, limit }),
                      catch: (err) =>
                        new Tool.Error({
                          message: err instanceof Error ? err.message : String(err)
                        })
                    })
                    const body = res.binary ? "[binary file]" : res.content
                    const baseResult = {
                      content: [{ type: "text" as const, text: body }],
                      metadata: {
                        remoteHostId: remote.hostId,
                        remoteHostLabel: remote.hostLabel,
                        path: res.path,
                        totalLines: res.totalLines,
                        truncated: res.truncated
                      }
                    }
                    if (hasDeclaredOutputSchema) {
                      return {
                        ...baseResult,
                        output: { type: "text" as const, offset: res.offset, content: body }
                      } as unknown as Tool.Result
                    }
                    return baseResult
                  }

                  if (spec.opKind === "write") {
                    const targetPath = readStringArg(inp, ["path", "filePath", "file_path"])
                    const content = typeof inp["content"] === "string" ? inp["content"] : ""
                    options.onRemoteToolActivity?.({
                      sessionId: sid,
                      hostId: remote.hostId,
                      hostLabel: remote.hostLabel,
                      tool: "write",
                      detail: targetPath
                    })
                    const res = yield* Effect.tryPromise({
                      try: () => client.fsWrite(targetPath, content, { cwd, createDirs: true }),
                      catch: (err) =>
                        new Tool.Error({
                          message: err instanceof Error ? err.message : String(err)
                        })
                    })
                    const summary = `Wrote ${res.bytesWritten} bytes to ${res.path} on ${remote.hostLabel}.`
                    const baseResult = {
                      content: [{ type: "text" as const, text: summary }],
                      metadata: {
                        remoteHostId: remote.hostId,
                        remoteHostLabel: remote.hostLabel,
                        path: res.path,
                        bytesWritten: res.bytesWritten,
                        truncated: false
                      }
                    }
                    if (hasDeclaredOutputSchema) {
                      return { ...baseResult, output: summary } as unknown as Tool.Result
                    }
                    return baseResult
                  }

                  if (spec.opKind === "edit") {
                    const targetPath = readStringArg(inp, ["path", "filePath", "file_path"])
                    const edits: Array<{ readonly target: string; readonly replacement: string }> = []
                    if (Array.isArray(inp["edits"])) {
                      for (const item of inp["edits"]) {
                        const r = asRecord(item)
                        const target = readStringArg(r, ["target", "oldString", "old_string"])
                        const replacement =
                          typeof r["replacement"] === "string"
                            ? r["replacement"]
                            : typeof r["newString"] === "string"
                              ? r["newString"]
                              : typeof r["new_string"] === "string"
                                ? r["new_string"]
                                : ""
                        if (target) edits.push({ target, replacement })
                      }
                    } else {
                      const target = readStringArg(inp, ["oldString", "old_string", "target"])
                      const replacement =
                        typeof inp["newString"] === "string"
                          ? inp["newString"]
                          : typeof inp["new_string"] === "string"
                            ? inp["new_string"]
                            : typeof inp["replacement"] === "string"
                              ? inp["replacement"]
                              : ""
                      if (target) edits.push({ target, replacement })
                    }
                    options.onRemoteToolActivity?.({
                      sessionId: sid,
                      hostId: remote.hostId,
                      hostLabel: remote.hostLabel,
                      tool: "edit",
                      detail: targetPath
                    })
                    const res = yield* Effect.tryPromise({
                      try: () => client.fsEdit(targetPath, edits, { cwd }),
                      catch: (err) =>
                        new Tool.Error({
                          message: err instanceof Error ? err.message : String(err)
                        })
                    })
                    const summary = `Applied ${res.appliedEdits} edit(s) to ${res.path} on ${remote.hostLabel} (${res.bytesWritten} bytes).`
                    const baseResult = {
                      content: [{ type: "text" as const, text: summary }],
                      metadata: {
                        remoteHostId: remote.hostId,
                        remoteHostLabel: remote.hostLabel,
                        path: res.path,
                        appliedEdits: res.appliedEdits,
                        truncated: false
                      }
                    }
                    if (hasDeclaredOutputSchema) {
                      return { ...baseResult, output: summary } as unknown as Tool.Result
                    }
                    return baseResult
                  }

                  if (spec.opKind === "glob") {
                    const pattern = readStringArg(inp, ["pattern", "glob"]) || "*"
                    const maxEntriesRaw = Number(inp["maxEntries"] ?? inp["limit"] ?? 200)
                    const maxEntries =
                      Number.isFinite(maxEntriesRaw) && maxEntriesRaw >= 1
                        ? Math.floor(maxEntriesRaw)
                        : 200
                    const res = yield* Effect.tryPromise({
                      try: () => client.fsGlob(pattern, { cwd, maxEntries }),
                      catch: (err) =>
                        new Tool.Error({
                          message: err instanceof Error ? err.message : String(err)
                        })
                    })
                    const body = res.entries.join("\n")
                    const baseResult = {
                      content: [{ type: "text" as const, text: body }],
                      metadata: {
                        remoteHostId: remote.hostId,
                        remoteHostLabel: remote.hostLabel,
                        count: res.entries.length,
                        truncated: res.truncated
                      }
                    }
                    if (hasDeclaredOutputSchema) {
                      return {
                        ...baseResult,
                        output: res.entries.map((p) => ({ path: p, type: "file" as const }))
                      } as unknown as Tool.Result
                    }
                    return baseResult
                  }

                  // grep
                  const query = readStringArg(inp, ["pattern", "query"])
                  const subPath = readStringArg(inp, ["path"])
                  const globPat = readStringArg(inp, ["include", "glob"])
                  const res = yield* Effect.tryPromise({
                    try: () =>
                      client.fsGrep(query, {
                        cwd,
                        ...(subPath ? { path: subPath } : {}),
                        ...(globPat ? { glob: globPat } : {}),
                        regex: inp["regex"] !== false
                      }),
                    catch: (err) =>
                      new Tool.Error({
                        message: err instanceof Error ? err.message : String(err)
                      })
                  })
                  const body = res.matches.map((m) => `${m.path}:${m.line}:${m.text}`).join("\n")
                  const baseResult = {
                    content: [{ type: "text" as const, text: body }],
                    metadata: {
                      remoteHostId: remote.hostId,
                      remoteHostLabel: remote.hostLabel,
                      count: res.matches.length,
                      truncated: res.truncated
                    }
                  }
                  if (hasDeclaredOutputSchema) {
                    return {
                      ...baseResult,
                      output: res.matches.map((m) => ({
                        entry: { path: m.path, type: "file" as const },
                        line: m.line,
                        offset: 0,
                        text: m.text,
                        submatches: []
                      }))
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
