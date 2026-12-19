/**
 * Built-in core tools (`read`, `write`, `edit`, `patch`, `list`, `glob`, `grep`,
 * `shell`, `bash`, `todoread`, `todowrite`, `webfetch`, `websearch`, `question`,
 * `subagent`) for `PsionicRuntimeBackend` (`Wave 4B` / `#14810`).
 */
import fs from "node:fs"
import path from "node:path"
import { detectImageMediaType } from "../../tools/workspaceTools.ts"
import { Tool, type WebSearch } from "../pluginContract.ts"
import { Form } from "../pluginContract.ts"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { createWorkspaceTools, type WorkspaceTool } from "../../tools/workspaceTools.ts"
import {
  applySimpleV4aPatch,
  executeBuiltInShellCommand,
  extractPatchTargetPaths,
  type ShellExecutionEnv
} from "./shellAndPatchHelpers.ts"
import type { BackendBusEvent, PendingFormSlot } from "./types.ts"

export interface BuiltInToolsBridge {
  readonly getSessionCwd: (sessionID: string) => string
  readonly sessionsDir?: string | undefined
  readonly assertPermission: (input: {
    readonly sessionID: string
    readonly action: string
    readonly resources: ReadonlyArray<string>
  }) => Effect.Effect<void, Error>
  readonly makeShellEnv: (sessionID: string, signal?: AbortSignal) => ShellExecutionEnv
  readonly queryWebSearch: (
    query: string
  ) => Effect.Effect<{ readonly providerID: string; readonly results: ReadonlyArray<WebSearch.Result> }, Error>
  readonly fetchImpl: typeof fetch
  readonly emitEvent: (ev: BackendBusEvent) => void
  readonly forms: Map<string, PendingFormSlot>
  readonly runSubagentCall: (input: {
    readonly parentSessionID: string
    readonly agent: string
    readonly description: string
    readonly prompt: string
    readonly model?: string | undefined
    readonly sessionID?: string | undefined
    readonly background?: boolean | undefined
  }) => Effect.Effect<{ readonly childSessionID: string; readonly output: string }, Error>
}

const asObj = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {}

const pickStr = (rec: Record<string, unknown>, ...keys: ReadonlyArray<string>): string => {
  for (const k of keys) {
    if (typeof rec[k] === "string" && (rec[k] as string).trim().length > 0) {
      return (rec[k] as string).trim()
    }
  }
  return ""
}

const getAbortSignal = (ctx: Tool.Context): AbortSignal | undefined =>
  (ctx as { readonly abort?: AbortSignal | undefined }).abort

export function createBuiltInTools(bridge: BuiltInToolsBridge): ReadonlyArray<Tool.Info> {
  const wsTools = createWorkspaceTools({ confineWorkspace: false })
  const wsByName = new Map<string, WorkspaceTool>(wsTools.map((t) => [t.name, t]))
  const todosBySession = new Map<string, ReadonlyArray<{ readonly content: string; readonly status: string }>>()

  const runWsTool = (
    wsName: string,
    permAction: string,
    rawInput: unknown,
    toolCtx: Tool.Context,
    normalizeArgs: (rec: Record<string, unknown>, cwd: string) => {
      readonly args: Record<string, unknown>
      readonly resources: ReadonlyArray<string>
    }
  ) =>
    Effect.gen(function* () {
      const sid = String(toolCtx.sessionID)
      const cwd = bridge.getSessionCwd(sid)
      const { args, resources } = normalizeArgs(asObj(rawInput), cwd)
      yield* bridge.assertPermission({
        sessionID: sid,
        action: permAction,
        resources
      }).pipe(Effect.mapError((e) => new Tool.Error({ message: e.message })))
      const wsTool = wsByName.get(wsName)
      if (!wsTool) {
        return yield* new Tool.Error({ message: `Workspace tool "${wsName}" unavailable.` })
      }
      const sig = getAbortSignal(toolCtx)
      const res = yield* wsTool
        .executeRaw(JSON.stringify(args), {
          cwd,
          sessionId: sid,
          agentId: String(toolCtx.agent ?? "coding"),
          confineWorkspace: false,
          ...(sig ? { signal: sig } : {})
        })
        .pipe(
          Effect.mapError((err: unknown) => new Tool.Error({ message: err instanceof Error ? err.message : String(err) }))
        )
      if (!res.ok) {
        return yield* new Tool.Error({ message: res.content })
      }
      return {
        content: [{ type: "text" as const, text: res.content }]
      }
    })

  const makeShellTool = (name: "shell" | "bash"): Tool.Info => ({
    name,
    options: { codemode: false },
    description: "Execute a shell command in the workspace.",
    input: {
      type: "object",
      properties: {
        command: { type: "string", description: "Shell command string to execute." },
        workdir: { type: "string", description: "Optional working directory." },
        timeout: { type: "number", description: "Optional timeout in milliseconds." },
        background: { type: "boolean", description: "Run command in background and return shell ID." }
      },
      required: ["command"]
    } as unknown as Tool.Info["input"],
    execute: (rawInput: unknown, toolCtx) =>
      Effect.gen(function* () {
        const sid = String(toolCtx.sessionID)
        const rec = asObj(rawInput)
        const cmd = pickStr(rec, "command", "cmd")
        yield* bridge.assertPermission({
          sessionID: sid,
          action: "shell",
          resources: [cmd || "*"]
        }).pipe(Effect.mapError((e) => new Tool.Error({ message: e.message })))
        const out = yield* executeBuiltInShellCommand(
          bridge.makeShellEnv(sid, getAbortSignal(toolCtx)),
          rec
        ).pipe(Effect.mapError((e) => new Tool.Error({ message: e.message })))
        return {
          content: [{ type: "text" as const, text: out.text }],
          ...(out.metadata ? { metadata: out.metadata } : {})
        }
      })
  })

  return [
    {
      name: "read",
      options: { codemode: false },
      description: "Read a file from the filesystem with optional line offset and limit.",
      input: {
        type: "object",
        properties: {
          filePath: { type: "string" },
          path: { type: "string" },
          offset: { type: "number" },
          limit: { type: "number" }
        },
        required: ["filePath"]
      } as unknown as Tool.Info["input"],
      execute: (inp, ctx) =>
        Effect.gen(function* () {
          const sid = String(ctx.sessionID)
          const cwd = bridge.getSessionCwd(sid)
          const rec = asObj(inp)
          const p = pickStr(rec, "filePath", "path", "file_path")
          const abs = p ? (path.isAbsolute(p) ? p : path.resolve(cwd, p)) : cwd
          const start =
            typeof rec["offset"] === "number" && Number.isFinite(rec["offset"])
              ? Math.max(1, Math.floor(rec["offset"]))
              : 1
          const maxLines =
            typeof rec["limit"] === "number" && Number.isFinite(rec["limit"])
              ? Math.max(1, Math.min(5_000, Math.floor(rec["limit"])))
              : 2_000

          let textSliceResult: string | null = null
          try {
            const st = fs.statSync(abs)
            if (st.isFile() && st.size <= 10 * 1024 * 1024) {
              const rawBuf = fs.readFileSync(abs)
              if (detectImageMediaType(rawBuf, abs) === null) {
                let hasNul = false
                const probe = Math.min(rawBuf.length, 4_096)
                for (let i = 0; i < probe; i += 1) {
                  if (rawBuf[i] === 0) {
                    hasNul = true
                    break
                  }
                }
                if (!hasNul) {
                  yield* bridge
                    .assertPermission({ sessionID: sid, action: "read", resources: [abs] })
                    .pipe(Effect.mapError((e) => new Tool.Error({ message: e.message })))
                  const allLines = rawBuf.toString("utf8").split(/\r?\n/)
                  const totalLines = allLines.length
                  const startIdx = Math.min(totalLines, start - 1)
                  const endIdx = Math.min(totalLines, startIdx + maxLines)
                  const rel = path.relative(cwd, abs)
                  const display = !rel.startsWith("..") && !path.isAbsolute(rel) && rel.length > 0 ? rel : path.basename(abs)
                  const width = String(Math.max(1, endIdx)).length
                  const body = allLines
                    .slice(startIdx, endIdx)
                    .map((line, idx) => `${String(startIdx + idx + 1).padStart(width, " ")} | ${line}`)
                    .join("\n")
                  textSliceResult = `File: ${display} (lines ${startIdx + 1}-${Math.max(startIdx + 1, endIdx)} of ${totalLines})\n${body}`
                }
              }
            }
          } catch (err) {
            if (err instanceof Tool.Error) return yield* err
          }

          if (textSliceResult !== null) {
            return { content: [{ type: "text" as const, text: textSliceResult }] }
          }

          return yield* runWsTool("read", "read", inp, ctx, () => ({
            args: {
              filePath: abs,
              ...(typeof rec["offset"] === "number" ? { offset: rec["offset"] } : {}),
              limit: maxLines
            },
            resources: [abs]
          }))
        })
    },
    {
      name: "write",
      options: { codemode: false },
      description: "Write full contents to a file, creating parent directories if needed.",
      input: {
        type: "object",
        properties: { filePath: { type: "string" }, path: { type: "string" }, content: { type: "string" } },
        required: ["filePath", "content"]
      } as unknown as Tool.Info["input"],
      execute: (inp, ctx) =>
        runWsTool("write", "write", inp, ctx, (rec, cwd) => {
          const p = pickStr(rec, "filePath", "path", "file_path")
          const abs = p ? (path.isAbsolute(p) ? p : path.resolve(cwd, p)) : cwd
          return {
            args: { filePath: abs, content: typeof rec["content"] === "string" ? rec["content"] : "" },
            resources: [abs]
          }
        })
    },
    {
      name: "edit",
      options: { codemode: false },
      description:
        "Edit an existing file via Hashline anchor hunks (`edits`) or exact string replacement (`oldString`/`newString`).",
      input: {
        type: "object",
        properties: {
          filePath: { type: "string" },
          path: { type: "string" },
          oldString: { type: "string" },
          newString: { type: "string" },
          replaceAll: { type: "boolean" },
          edits: {
            type: "array",
            items: {
              type: "object",
              properties: {
                startAnchor: { type: "string" },
                endAnchor: { type: "string" },
                op: { type: "string", enum: ["replace", "insert_after", "delete"] },
                content: { type: "string" }
              },
              required: ["startAnchor", "op"]
            }
          }
        },
        required: ["filePath"]
      } as unknown as Tool.Info["input"],
      execute: (inp, ctx) =>
        runWsTool("edit", "edit", inp, ctx, (rec, cwd) => {
          const p = pickStr(rec, "filePath", "path", "file_path")
          const abs = p ? (path.isAbsolute(p) ? p : path.resolve(cwd, p)) : cwd
          return {
            args: {
              filePath: abs,
              ...(Array.isArray(rec["edits"])
                ? { edits: rec["edits"] }
                : {
                    oldString:
                      typeof rec["oldString"] === "string"
                        ? rec["oldString"]
                        : String(rec["old_string"] ?? ""),
                    newString:
                      typeof rec["newString"] === "string"
                        ? rec["newString"]
                        : String(rec["new_string"] ?? ""),
                    ...(typeof rec["replaceAll"] === "boolean"
                      ? { replaceAll: rec["replaceAll"] }
                      : typeof rec["replace_all"] === "boolean"
                        ? { replaceAll: rec["replace_all"] }
                        : {})
                  })
            },
            resources: [abs]
          }
        })
    },
    {
      name: "patch",
      options: { codemode: false },
      description: "Apply a structured *** Begin Patch file modification patch.",
      input: {
        type: "object",
        properties: { patchText: { type: "string" } },
        required: ["patchText"]
      } as unknown as Tool.Info["input"],
      execute: (inp, ctx) =>
        Effect.gen(function* () {
          const sid = String(ctx.sessionID)
          const cwd = bridge.getSessionCwd(sid)
          const rec = asObj(inp)
          const patchText = pickStr(rec, "patchText", "patch", "diff")
          const targets = extractPatchTargetPaths(patchText).map((p) =>
            path.isAbsolute(p) ? p : path.resolve(cwd, p)
          )
          yield* bridge.assertPermission({
            sessionID: sid,
            action: "patch",
            resources: targets.length > 0 ? targets : [cwd]
          }).pipe(Effect.mapError((e) => new Tool.Error({ message: e.message })))
          const summary = yield* Effect.try({
            try: () => applySimpleV4aPatch(cwd, patchText),
            catch: (e) => new Tool.Error({ message: e instanceof Error ? e.message : String(e) })
          })
          return { content: [{ type: "text" as const, text: summary }] }
        })
    },
    {
      name: "list",
      options: { codemode: false },
      description: "List files and directories at a path.",
      input: { type: "object", properties: { path: { type: "string" } } } as unknown as Tool.Info["input"],
      execute: (inp, ctx) =>
        runWsTool("list", "read", inp, ctx, (rec, cwd) => {
          const p = pickStr(rec, "path", "dir")
          const abs = p ? (path.isAbsolute(p) ? p : path.resolve(cwd, p)) : cwd
          return { args: { path: abs }, resources: [abs] }
        })
    },
    {
      name: "glob",
      options: { codemode: false },
      description: "Find files matching a glob pattern.",
      input: {
        type: "object",
        properties: { pattern: { type: "string" }, path: { type: "string" } },
        required: ["pattern"]
      } as unknown as Tool.Info["input"],
      execute: (inp, ctx) =>
        runWsTool("glob", "glob", inp, ctx, (rec, cwd) => {
          const p = pickStr(rec, "path")
          const abs = p ? (path.isAbsolute(p) ? p : path.resolve(cwd, p)) : cwd
          return {
            args: { pattern: pickStr(rec, "pattern"), path: abs },
            resources: [abs]
          }
        })
    },
    {
      name: "grep",
      options: { codemode: false },
      description: "Search file contents with ripgrep regex.",
      input: {
        type: "object",
        properties: { pattern: { type: "string" }, path: { type: "string" }, include: { type: "string" } },
        required: ["pattern"]
      } as unknown as Tool.Info["input"],
      execute: (inp, ctx) =>
        runWsTool("grep", "grep", inp, ctx, (rec, cwd) => {
          const p = pickStr(rec, "path")
          const abs = p ? (path.isAbsolute(p) ? p : path.resolve(cwd, p)) : cwd
          return {
            args: {
              pattern: pickStr(rec, "pattern"),
              path: abs,
              ...(typeof rec["include"] === "string" ? { glob: rec["include"] } : {})
            },
            resources: [abs]
          }
        })
    },
    makeShellTool("shell"),
    makeShellTool("bash"),
    {
      name: "todoread",
      options: { codemode: false },
      description: "Read current session todos.",
      input: Schema.Struct({}),
      execute: (_inp, ctx) =>
        Effect.sync(() => ({
          content: [{ type: "text" as const, text: JSON.stringify(todosBySession.get(String(ctx.sessionID)) ?? []) }]
        }))
    },
    {
      name: "todowrite",
      options: { codemode: false },
      description: "Create or update the session checklist.",
      input: {
        type: "object",
        properties: { todos: { type: "array", items: { type: "object" } } },
        required: ["todos"]
      } as unknown as Tool.Info["input"],
      execute: (inp, ctx) =>
        Effect.sync(() => {
          const raw = Array.isArray(asObj(inp)["todos"]) ? (asObj(inp)["todos"] as Array<Record<string, unknown>>) : []
          const normalized = raw.map((t) => ({
            content: String(t["content"] ?? ""),
            status: String(t["status"] ?? "pending")
          }))
          todosBySession.set(String(ctx.sessionID), normalized)
          return {
            content: [
              {
                type: "text" as const,
                text:
                  normalized.length === 0
                    ? "Todos cleared"
                    : `Todos updated: ${normalized.filter((t) => t.status === "completed").length}/${normalized.length} completed`
              }
            ],
            metadata: { todos: normalized }
          }
        })
    },
    {
      name: "webfetch",
      options: { codemode: false },
      description: "Fetch text content from an HTTP/HTTPS URL.",
      input: {
        type: "object",
        properties: { url: { type: "string" } },
        required: ["url"]
      } as unknown as Tool.Info["input"],
      execute: (inp, ctx) =>
        Effect.tryPromise({
          try: async () => {
            const url = pickStr(asObj(inp), "url")
            const resp = await bridge.fetchImpl(url, { signal: getAbortSignal(ctx) ?? AbortSignal.timeout(15_000) })
            const text = await resp.text()
            return { content: [{ type: "text" as const, text: text.slice(0, 64_000) }] }
          },
          catch: (e) => new Tool.Error({ message: e instanceof Error ? e.message : String(e) })
        })
    },
    {
      name: "websearch",
      options: { codemode: false },
      description: "Search the web for documentation, release notes, and current facts.",
      input: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"]
      } as unknown as Tool.Info["input"],
      execute: (inp) =>
        Effect.gen(function* () {
          const query = pickStr(asObj(inp), "query")
          const out = yield* bridge.queryWebSearch(query).pipe(
            Effect.mapError((e) => new Tool.Error({ message: e.message }))
          )
          const formatted =
            out.results.length === 0
              ? `No results found for "${query}".`
              : out.results
                  .map((r, idx) => `${idx + 1}. ${r.title ?? r.url}\n   URL: ${r.url}${r.content ? `\n   ${r.content}` : ""}`)
                  .join("\n\n")
          return { content: [{ type: "text" as const, text: formatted }] }
        })
    },
    {
      name: "question",
      options: { codemode: false },
      description: "Ask the user one or more structured multiple-choice questions.",
      input: {
        type: "object",
        properties: { questions: { type: "array", items: { type: "object" } } },
        required: ["questions"]
      } as unknown as Tool.Info["input"],
      execute: (inp, ctx) =>
        Effect.gen(function* () {
          const sid = String(ctx.sessionID)
          const rec = asObj(inp)
          const questions = Array.isArray(rec["questions"]) ? (rec["questions"] as Array<Record<string, unknown>>) : []
          const formId = String(Form.ID.create())
          const fields = questions.map((q, idx) => ({
            key: `q${idx}`,
            label: typeof q["question"] === "string" ? q["question"] : typeof q["header"] === "string" ? q["header"] : `Question ${idx + 1}`,
            header: typeof q["header"] === "string" ? q["header"] : undefined,
            type: "string",
            options: Array.isArray(q["options"]) ? q["options"] : []
          }))
          const title =
            (typeof questions[0]?.["header"] === "string" && String(questions[0]["header"]).trim()) ||
            "Questions"
          const deferred = yield* Deferred.make<
            | { readonly kind: "replied"; readonly answer: Record<string, unknown> }
            | { readonly kind: "cancelled"; readonly message?: string | undefined }
          >()
          bridge.forms.set(formId, { id: formId, sessionID: sid, title, fields, deferred })
          bridge.emitEvent({
            type: "form.created",
            data: { form: { id: formId, sessionID: sid, title, fields } }
          })
          const settled = yield* Deferred.await(deferred)
          if (settled.kind === "cancelled") {
            return yield* new Tool.Error({
              message: settled.message?.trim() || "User cancelled question form."
            })
          }
          return {
            content: [{ type: "text" as const, text: JSON.stringify(settled.answer) }]
          }
        })
    },
    {
      name: "subagent",
      options: { codemode: false },
      description: "Delegate a focused subtask to a child agent session.",
      input: {
        type: "object",
        properties: {
          agent: { type: "string" },
          description: { type: "string" },
          prompt: { type: "string" },
          model: { type: "string" },
          sessionID: { type: "string" },
          background: { type: "boolean" }
        },
        required: ["agent", "description", "prompt"]
      } as unknown as Tool.Info["input"],
      execute: (inp, ctx) =>
        Effect.gen(function* () {
          const rec = asObj(inp)
          const agentName = pickStr(rec, "agent") || "general"
          const agentLower = agentName.toLowerCase()
          const defaultBg = agentLower !== "explore" && agentLower !== "past_chat"
          const isBackground = typeof rec["background"] === "boolean" ? rec["background"] : defaultBg
          const res = yield* bridge.runSubagentCall({
            parentSessionID: String(ctx.sessionID),
            agent: agentName,
            description: pickStr(rec, "description") || "Subagent",
            prompt: typeof rec["prompt"] === "string" ? rec["prompt"] : "",
            ...(typeof rec["model"] === "string" && rec["model"].trim() ? { model: rec["model"].trim() } : {}),
            ...(typeof rec["sessionID"] === "string" && rec["sessionID"].trim() ? { sessionID: rec["sessionID"].trim() } : {}),
            ...(isBackground ? { background: true } : {})
          }).pipe(Effect.mapError((e) => new Tool.Error({ message: e.message })))
          return {
            content: [{ type: "text" as const, text: res.output }],
            metadata: { sessionID: res.childSessionID }
          }
        })
    }
  ]
}
