/**
 * Background shell job manager and sandbox session tools (`todowrite`, `todoread`,
 * `question`, `bash_output`, `kill_shell`, `task` subagents, and Linux sandbox
 * `/local/{mcp,gateway,memory,chats}` loopback proxy tools) for `WebCloudSandboxLayer`.
 */
import { spawn } from "node:child_process"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import type { TodoItem, WorkerJobEntry } from "@openagentsinc/shared/wire.ts"
import type {
  BackgroundBashLaunchResult,
  BackgroundBashRequest,
  ToolWireDefinition,
  WorkspaceTool,
  WorkspaceToolContext,
  WorkspaceToolOutput
} from "../../../tools/workspaceTools.ts"
import { decodeJsonRecordOption, type SandboxLoopbackProxyClient } from "./authAndLoopback.ts"

export interface ManagedBackgroundJob {
  readonly jobId: string
  readonly title: string
  readonly command: string
  readonly cwd: string
  readonly outputFile: string
  readonly startedAtMs: number
  status: "running" | "completed" | "failed" | "stopped"
  pid: number | null
  exitCode: number | null
  endedAtMs: number | null
  outputBuf: string
  terminate: () => void
}

const makeSimpleWorkspaceTool = (spec: {
  readonly name: string
  readonly description: string
  readonly parameters: ToolWireDefinition["parameters"]
  readonly readOnly: boolean
  readonly summarize: (args: Record<string, unknown>) => string
  readonly execute: (
    args: Record<string, unknown>,
    ctx: WorkspaceToolContext
  ) => Effect.Effect<WorkspaceToolOutput>
}): WorkspaceTool => ({
  name: spec.name,
  description: spec.description,
  origin: "builtin",
  parameters: spec.parameters,
  readOnly: spec.readOnly,
  concurrencySafe: spec.readOnly,
  destructive: !spec.readOnly,
  isEnabled: () => true,
  isReadOnly: () => spec.readOnly,
  isConcurrencySafe: () => spec.readOnly,
  isDestructive: () => !spec.readOnly,
  summarizeArgs: (rawArgs: string) => {
    const decoded = decodeJsonRecordOption(rawArgs.trim() || "{}")
    return Option.isSome(decoded) ? spec.summarize(decoded.value) : spec.name
  },
  executeRaw: (rawArgs: string, ctx: WorkspaceToolContext) => {
    const decoded = decodeJsonRecordOption(rawArgs.trim() || "{}")
    if (Option.isNone(decoded)) {
      return Effect.succeed({
        content: `Invalid JSON arguments for ${spec.name}`,
        preview: "invalid arguments",
        ok: false
      })
    }
    return spec.execute(decoded.value, ctx)
  }
})

export const createSessionBackgroundJobManager = (opts: {
  readonly sessionId: string
  readonly onJobEvent: (job: WorkerJobEntry) => void
}) => {
  const jobs = new Map<string, ManagedBackgroundJob>()
  let seq = 0

  const toEntry = (j: ManagedBackgroundJob): WorkerJobEntry => ({
    jobId: j.jobId,
    jobKind: "shell",
    status: j.status,
    title: j.title,
    command: j.command,
    cwd: j.cwd,
    pid: j.pid,
    exitCode: j.exitCode,
    outputPreview: j.outputBuf.slice(-1_200),
    startedAtMs: j.startedAtMs,
    endedAtMs: j.endedAtMs
  })

  const launchBackgroundBash = async (
    req: BackgroundBashRequest
  ): Promise<BackgroundBashLaunchResult> => {
    seq += 1
    const jobId = `job_${opts.sessionId}_${seq}`
    const outDir = path.join(os.tmpdir(), "oa-psionic-jobs")
    await fsp.mkdir(outDir, { recursive: true })
    const outputFile = path.join(outDir, `${jobId}.log`)
    const startedAtMs = Date.now()
    const cleanEnv: NodeJS.ProcessEnv = {}
    for (const [k, v] of Object.entries(req.env)) {
      if (v !== undefined) cleanEnv[k] = v
    }
    cleanEnv["SSH_CONNECTION"] = "1"
    const spawnArgs =
      req.shellArgs && req.shellArgs.length > 0
        ? [...req.shellArgs, req.command]
        : [req.shellFlag, req.command]
    const child = spawn(req.shell, spawnArgs, {
      cwd: req.cwd,
      env: cleanEnv,
      stdio: ["ignore", "pipe", "pipe"]
    })

    const managed: ManagedBackgroundJob = {
      jobId,
      title: req.rawCommand.slice(0, 80) || req.command.slice(0, 80),
      command: req.rawCommand || req.command,
      cwd: req.cwd,
      outputFile,
      startedAtMs,
      status: "running",
      pid: child.pid ?? null,
      exitCode: null,
      endedAtMs: null,
      outputBuf: "",
      terminate: () => {
        if (child.exitCode === null && !child.killed) {
          try {
            child.kill("SIGTERM")
          } catch (err) {
            recordNonFatalError("webCloudSandbox", err, "bgJob.kill")
          }
        }
      }
    }
    jobs.set(jobId, managed)

    const appendChunk = (chunk: Buffer | string) => {
      const str = typeof chunk === "string" ? chunk : chunk.toString("utf8")
      managed.outputBuf = (managed.outputBuf + str).slice(-32_000)
      void fsp.appendFile(outputFile, str, "utf8").catch((err) => {
        recordNonFatalError("webCloudSandbox", err, "bgJob.append")
      })
    }
    child.stdout.on("data", appendChunk)
    child.stderr.on("data", appendChunk)
    child.once("exit", (code) => {
      if (managed.status === "stopped") return
      managed.exitCode = code
      managed.endedAtMs = Date.now()
      managed.status = code === 0 ? "completed" : "failed"
      opts.onJobEvent(toEntry(managed))
    })
    child.once("error", (err) => {
      managed.outputBuf = `${managed.outputBuf}\n${err.message}`.slice(-32_000)
      managed.endedAtMs = Date.now()
      managed.status = "failed"
      opts.onJobEvent(toEntry(managed))
    })

    opts.onJobEvent(toEntry(managed))
    return {
      taskId: jobId,
      outputFile,
      status: "running",
      ...(child.pid !== undefined ? { pid: child.pid } : {})
    }
  }

  const readJob = (jobId: string): ManagedBackgroundJob | undefined => jobs.get(jobId)

  const stopJob = (jobId: string): WorkerJobEntry | undefined => {
    const found = jobs.get(jobId)
    if (!found) return undefined
    if (found.status === "running") {
      found.status = "stopped"
      found.endedAtMs = Date.now()
      found.terminate()
      const snap = toEntry(found)
      opts.onJobEvent(snap)
      return snap
    }
    return toEntry(found)
  }

  const stopAll = (): void => {
    for (const id of jobs.keys()) {
      stopJob(id)
    }
  }

  return { launchBackgroundBash, readJob, stopJob, stopAll }
}

export const buildSessionExtraTools = (deps: {
  readonly getTodos: () => ReadonlyArray<TodoItem>
  readonly setTodos: (todos: ReadonlyArray<TodoItem>) => Effect.Effect<void>
  readonly bgJobs: ReturnType<typeof createSessionBackgroundJobManager>
  readonly loopbackProxy: SandboxLoopbackProxyClient
  readonly runSubagent: (input: {
    readonly agent: string
    readonly description: string
    readonly prompt: string
    readonly signal?: AbortSignal | undefined
  }) => Effect.Effect<WorkspaceToolOutput>
  readonly askQuestion: (input: {
    readonly title: string
    readonly question: string
    readonly options: ReadonlyArray<string>
    readonly rawArgs: string
  }) => Effect.Effect<WorkspaceToolOutput>
}): ReadonlyArray<WorkspaceTool> => {
  const todoWriteTool = makeSimpleWorkspaceTool({
    name: "todowrite",
    description: "Replace the session todo checklist with updated items ({ id, content, status }).",
    parameters: {
      type: "object",
      properties: {
        todos: {
          type: "array",
          description: "Ordered todo items",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              content: { type: "string" },
              status: { type: "string", enum: ["pending", "in_progress", "completed", "cancelled"] }
            },
            required: ["id", "content", "status"]
          }
        }
      },
      required: ["todos"]
    },
    readOnly: false,
    summarize: (args) =>
      `todowrite (${Array.isArray(args["todos"]) ? args["todos"].length : 0} items)`,
    execute: (args) =>
      Effect.gen(function* () {
        const rawList = Array.isArray(args["todos"]) ? args["todos"] : []
        const todos: Array<TodoItem> = []
        for (const item of rawList) {
          if (typeof item === "object" && item !== null) {
            const rec = item as Record<string, unknown>
            todos.push({
              id: typeof rec["id"] === "string" ? rec["id"] : `todo_${todos.length + 1}`,
              content: typeof rec["content"] === "string" ? rec["content"] : "",
              status: typeof rec["status"] === "string" ? rec["status"] : "pending"
            })
          }
        }
        yield* deps.setTodos(todos)
        return {
          content: JSON.stringify({ ok: true, count: todos.length, todos }),
          preview: `${todos.length} todos`,
          ok: true
        }
      })
  })

  const todoReadTool = makeSimpleWorkspaceTool({
    name: "todoread",
    description: "Read the current session todo checklist.",
    parameters: { type: "object", properties: {}, required: [] },
    readOnly: true,
    summarize: () => "todoread",
    execute: () =>
      Effect.sync(() => {
        const todos = deps.getTodos()
        return {
          content: JSON.stringify({ todos }),
          preview: `${todos.length} todos`,
          ok: true
        }
      })
  })

  const questionTool = makeSimpleWorkspaceTool({
    name: "question",
    description:
      "Ask the user a structured question with selectable options and wait for their answer.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short question title" },
        question: { type: "string", description: "Full question prompt" },
        options: {
          type: "array",
          items: { type: "string" },
          description: "Selectable answer choices"
        }
      },
      required: ["question"]
    },
    readOnly: true,
    summarize: (args) =>
      `question: ${typeof args["title"] === "string" ? args["title"] : String(args["question"] ?? "")}`,
    execute: (args) => {
      const q = typeof args["question"] === "string" ? args["question"] : ""
      const title =
        typeof args["title"] === "string" && args["title"].trim().length > 0 ? args["title"] : q
      const opts = Array.isArray(args["options"])
        ? args["options"].filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        : ["Yes", "No"]
      return deps.askQuestion({
        title,
        question: q,
        options: opts,
        rawArgs: JSON.stringify(args)
      })
    }
  })

  const bashOutputTool = makeSimpleWorkspaceTool({
    name: "bash_output",
    description: "Read status and recent output of a background bash job by jobId.",
    parameters: {
      type: "object",
      properties: { jobId: { type: "string" } },
      required: ["jobId"]
    },
    readOnly: true,
    summarize: (args) => `bash_output ${String(args["jobId"] ?? "")}`,
    execute: (args) =>
      Effect.sync(() => {
        const id = typeof args["jobId"] === "string" ? args["jobId"].trim() : ""
        const job = deps.bgJobs.readJob(id)
        if (!job) {
          return { content: `Background job '${id}' not found.`, preview: "not found", ok: false }
        }
        return {
          content: JSON.stringify({
            jobId: job.jobId,
            status: job.status,
            exitCode: job.exitCode,
            output: job.outputBuf
          }),
          preview: `${job.jobId}: ${job.status}`,
          ok: true
        }
      })
  })

  const killShellTool = makeSimpleWorkspaceTool({
    name: "kill_shell",
    description: "Stop a running background bash job by jobId.",
    parameters: {
      type: "object",
      properties: { jobId: { type: "string" } },
      required: ["jobId"]
    },
    readOnly: false,
    summarize: (args) => `kill_shell ${String(args["jobId"] ?? "")}`,
    execute: (args) =>
      Effect.sync(() => {
        const id = typeof args["jobId"] === "string" ? args["jobId"].trim() : ""
        const stopped = deps.bgJobs.stopJob(id)
        if (!stopped) {
          return { content: `Background job '${id}' not found.`, preview: "not found", ok: false }
        }
        return {
          content: JSON.stringify(stopped),
          preview: `${stopped.jobId}: ${stopped.status}`,
          ok: true
        }
      })
  })

  const taskTool = makeSimpleWorkspaceTool({
    name: "task",
    description: "Delegate a focused research or coding subtask to an isolated subagent.",
    parameters: {
      type: "object",
      properties: {
        subagent_type: {
          type: "string",
          enum: ["explore", "plan", "general"],
          description:
            "Subagent specialization ('explore' or 'plan' read-only, 'general' full workspace)"
        },
        description: { type: "string", description: "Short 3-6 word summary of delegated task" },
        prompt: { type: "string", description: "Self-contained instructions for the subagent" }
      },
      required: ["prompt"]
    },
    readOnly: true,
    summarize: (args) =>
      `task (${String(args["subagent_type"] ?? "general")}): ${String(args["description"] ?? "")}`,
    execute: (args, ctx) => {
      const agent =
        typeof args["subagent_type"] === "string" && args["subagent_type"].trim().length > 0
          ? args["subagent_type"].trim()
          : typeof args["agent"] === "string" && args["agent"].trim().length > 0
            ? args["agent"].trim()
            : "general"
      const prompt = typeof args["prompt"] === "string" ? args["prompt"] : ""
      const description =
        typeof args["description"] === "string" && args["description"].trim().length > 0
          ? args["description"].trim()
          : prompt.slice(0, 60)
      return deps.runSubagent({ agent, description, prompt, signal: ctx.signal })
    }
  })

  const out: Array<WorkspaceTool> = [
    todoWriteTool,
    todoReadTool,
    questionTool,
    bashOutputTool,
    killShellTool,
    taskTool
  ]

  if (deps.loopbackProxy.config.gatewayUrl || deps.loopbackProxy.config.mcpUrl) {
    out.push(
      makeSimpleWorkspaceTool({
        name: "mcp_gateway",
        description:
          "Invoke Linux sandbox /local/gateway or /local/mcp proxy (skills, search, describe, call, execute, resource).",
        parameters: {
          type: "object",
          properties: {
            op: {
              type: "string",
              enum: [
                "skills",
                "search",
                "describe",
                "call",
                "execute",
                "resource",
                "mcp_tools",
                "mcp_call"
              ]
            },
            payload: { type: "object" }
          },
          required: ["op"]
        },
        readOnly: false,
        summarize: (args) => `mcp_gateway ${String(args["op"] ?? "")}`,
        execute: (args) => {
          const op = typeof args["op"] === "string" ? args["op"] : "skills"
          const payload =
            typeof args["payload"] === "object" &&
            args["payload"] !== null &&
            !Array.isArray(args["payload"])
              ? (args["payload"] as Record<string, unknown>)
              : {}
          const callEff =
            op === "mcp_tools"
              ? deps.loopbackProxy.callMcp("tools", payload)
              : op === "mcp_call"
                ? deps.loopbackProxy.callMcp("call", payload)
                : deps.loopbackProxy.callGateway(
                    op as "skills" | "search" | "describe" | "call" | "execute" | "resource",
                    payload
                  )
          return callEff.pipe(
            Effect.map((res) => ({
              content: JSON.stringify(res.body),
              preview: `HTTP ${res.status}`,
              ok: res.status >= 200 && res.status < 300
            })),
            Effect.catch((err) =>
              Effect.succeed({ content: err.message, preview: "gateway error", ok: false })
            )
          )
        }
      })
    )
  }

  if (deps.loopbackProxy.config.memoryUrl) {
    out.push(
      makeSimpleWorkspaceTool({
        name: "memory_ledger",
        description:
          "Query or update the verified cloud memory ledger via /local/memory/{facts,verify}.",
        parameters: {
          type: "object",
          properties: {
            op: { type: "string", enum: ["list", "upsert", "verify", "delete"] },
            payload: { type: "object" }
          },
          required: ["op"]
        },
        readOnly: false,
        summarize: (args) => `memory_ledger ${String(args["op"] ?? "")}`,
        execute: (args) => {
          const op = typeof args["op"] === "string" ? args["op"] : "list"
          const payload =
            typeof args["payload"] === "object" &&
            args["payload"] !== null &&
            !Array.isArray(args["payload"])
              ? (args["payload"] as Record<string, unknown>)
              : {}
          const callEff =
            op === "verify"
              ? deps.loopbackProxy.callMemory("GET", "verify", payload)
              : op === "upsert"
                ? deps.loopbackProxy.callMemory("POST", "facts", payload)
                : op === "delete"
                  ? deps.loopbackProxy.callMemory("DELETE", "facts", payload)
                  : deps.loopbackProxy.callMemory("GET", "facts", payload)
          return callEff.pipe(
            Effect.map((res) => ({
              content: JSON.stringify(res.body),
              preview: `HTTP ${res.status}`,
              ok: res.status >= 200 && res.status < 300
            })),
            Effect.catch((err) =>
              Effect.succeed({ content: err.message, preview: "memory error", ok: false })
            )
          )
        }
      })
    )
  }

  if (deps.loopbackProxy.config.chatsUrl) {
    out.push(
      makeSimpleWorkspaceTool({
        name: "sandbox_chats",
        description: "Search or inspect past conversations via Linux sandbox /local/chats proxy.",
        parameters: {
          type: "object",
          properties: {
            method: { type: "string", enum: ["GET", "POST"] },
            subpath: { type: "string" },
            payload: { type: "object" }
          },
          required: ["subpath"]
        },
        readOnly: true,
        summarize: (args) => `sandbox_chats ${String(args["subpath"] ?? "")}`,
        execute: (args) => {
          const method = args["method"] === "POST" ? "POST" : "GET"
          const subpath = typeof args["subpath"] === "string" ? args["subpath"] : "search"
          const payload =
            typeof args["payload"] === "object" &&
            args["payload"] !== null &&
            !Array.isArray(args["payload"])
              ? (args["payload"] as Record<string, unknown>)
              : {}
          return deps.loopbackProxy.callChats(method, subpath, payload).pipe(
            Effect.map((res) => ({
              content: JSON.stringify(res.body),
              preview: `HTTP ${res.status}`,
              ok: res.status >= 200 && res.status < 300
            })),
            Effect.catch((err) =>
              Effect.succeed({ content: err.message, preview: "chats error", ok: false })
            )
          )
        }
      })
    )
  }

  return out
}
