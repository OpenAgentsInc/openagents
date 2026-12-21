/**
 * Node stdio newline-delimited JSON-RPC 2.0 `AcpTransport` for `psionic-code acp`.
 */
import util from "node:util"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as ManagedRuntime from "effect/ManagedRuntime"
import * as Option from "effect/Option"
import * as Queue from "effect/Queue"
import * as Schema from "effect/Schema"
import type * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import { makeSkillsRegistryService } from "@openagentsinc/agent/skills/index.ts"
import {
  AcpProtocolError,
  AcpTransportError,
  makeBatchRejectedErrorResponse,
  notifyAcpSkillsChanged,
  parseJsonRpcText,
  registerAcpSkillsHandlers,
  type AcpRpcConnection,
  type AcpTransport,
  type JsonRpcMessage
} from "@openagentsinc/effect-acp"
import { getCuratedBundledSkills } from "../skills/bundled/index.ts"
import { TodoItemSchema, type TodoItemPriority } from "../tools/extraTools.ts"

function ndjsonSafeStringify(value: unknown): string {
  const raw = JSON.stringify(value)
  if (raw === undefined) return "null"
  return raw.replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029")
}

export interface StdoutGuardHandle {
  readonly writeProtocol: (chunk: string) => void
  readonly restore: () => void
}

export function installStdoutGuard(): StdoutGuardHandle {
  const origStdoutWrite = process.stdout.write.bind(process.stdout)
  const origStdoutWriteProp = process.stdout.write
  const origStderrWrite = process.stderr.write.bind(process.stderr)
  const origLog = console.log,
    origInfo = console.info,
    origDebug = console.debug,
    origDir = console.dir
  let restored = false,
    inProtocol = false
  process.stdout.write = ((chunk: string | Uint8Array, encOrCb?: any, cb?: any): boolean => {
    if (inProtocol || restored) return origStdoutWrite(chunk, encOrCb, cb)
    origStderrWrite(
      typeof chunk === "string"
        ? chunk
        : Buffer.from(chunk).toString(
            (typeof encOrCb === "string" ? encOrCb : "utf8") as BufferEncoding
          )
    )
    const fn = typeof encOrCb === "function" ? encOrCb : cb
    if (fn) fn(null)
    return true
  }) as typeof process.stdout.write
  const redirect = (...args: ReadonlyArray<unknown>): void => {
    origStderrWrite(`${util.format(...args)}\n`)
  }
  console.log = redirect
  console.info = redirect
  console.debug = redirect
  console.dir = (item: unknown, opts?: util.InspectOptions): void => {
    origStderrWrite(`${util.inspect(item, opts)}\n`)
  }
  return {
    writeProtocol: (chunk: string): void => {
      inProtocol = true
      try {
        origStdoutWrite(chunk)
      } finally {
        inProtocol = false
      }
    },
    restore: (): void => {
      if (restored) return
      restored = true
      process.stdout.write = origStdoutWriteProp
      console.log = origLog
      console.info = origInfo
      console.debug = origDebug
      console.dir = origDir
    }
  }
}

export const DEFAULT_MAX_ACP_LINE_BYTES = 16 * 1024 * 1024 // 16 MiB

export interface NodeStdioServerAcpTransportOptions {
  readonly input?: NodeJS.ReadableStream | undefined
  readonly output?: Pick<NodeJS.WritableStream, "write"> | undefined
  readonly writeLine?: ((line: string) => void) | undefined
  readonly maxLineBytes?: number | undefined
  readonly onInputClosed?: (() => void) | undefined
}

export const makeNodeStdioServerAcpTransport = (
  options: NodeStdioServerAcpTransportOptions = {}
): Effect.Effect<AcpTransport, never, Scope.Scope> =>
  Effect.gen(function* () {
    const input = options.input ?? process.stdin
    const output = options.output ?? process.stdout
    const maxLineBytes = options.maxLineBytes ?? DEFAULT_MAX_ACP_LINE_BYTES
    const incomingQueue = yield* Queue.unbounded<JsonRpcMessage, AcpTransportError | Cause.Done>()

    let runtimeDisposed = false
    const runtime = yield* Effect.acquireRelease(
      Effect.sync(() => ManagedRuntime.make(Layer.empty)),
      (rt) =>
        Effect.suspend(() => {
          runtimeDisposed = true
          return Effect.promise(() => rt.dispose().catch(() => undefined))
        })
    )

    let closed = false
    let queueTerminated = false
    let lineBuffer: Buffer = Buffer.alloc(0)

    const endQueue = (): void => {
      if (queueTerminated) return
      queueTerminated = true
      if (!runtimeDisposed) {
        runtime.runSync(Queue.end(incomingQueue))
      }
    }

    const failQueue = (error: AcpTransportError): void => {
      if (queueTerminated) return
      queueTerminated = true
      if (!runtimeDisposed) {
        runtime.runSync(Queue.failCause(incomingQueue, Cause.fail(error)))
      }
    }

    const writeRawLine = (line: string): void => {
      if (options.writeLine) {
        options.writeLine(line)
      } else {
        output.write(line)
      }
    }

    const processLineBytes = (rawBytes: Buffer): void => {
      if (rawBytes.byteLength > maxLineBytes) {
        writeRawLine(
          `${ndjsonSafeStringify({
            jsonrpc: "2.0",
            id: null,
            error: {
              code: -32600,
              message: `Incoming ACP stdio line exceeded maxLineBytes (${rawBytes.byteLength} > ${maxLineBytes})`
            }
          })}\n`
        )
        return
      }
      const line = rawBytes.toString("utf8").replace(/\r$/, "").trim()
      if (line.length === 0) return

      const parsed = parseJsonRpcText(line)
      if (parsed.kind === "message") {
        if (!runtimeDisposed) {
          runtime.runSync(Queue.offer(incomingQueue, parsed.message))
        }
        return
      }
      if (parsed.kind === "batch") {
        writeRawLine(`${ndjsonSafeStringify(makeBatchRejectedErrorResponse())}\n`)
        return
      }
      writeRawLine(
        `${ndjsonSafeStringify({
          jsonrpc: "2.0",
          id: null,
          error: {
            code: parsed.kind === "parse_error" ? -32700 : -32600,
            message: parsed.reason
          }
        })}\n`
      )
    }

    const onData = (chunk: Buffer | string): void => {
      if (queueTerminated || closed) return
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk
      let offset = 0
      while (offset < buf.byteLength) {
        const nlIdx = buf.indexOf(0x0a, offset)
        if (nlIdx === -1) {
          const tail = buf.subarray(offset)
          if (lineBuffer.byteLength + tail.byteLength > maxLineBytes) {
            lineBuffer = Buffer.alloc(0)
            writeRawLine(
              `${ndjsonSafeStringify({
                jsonrpc: "2.0",
                id: null,
                error: { code: -32600, message: "Incoming ACP stdio line exceeded maxLineBytes" }
              })}\n`
            )
            return
          }
          lineBuffer =
            lineBuffer.byteLength === 0 ? Buffer.from(tail) : Buffer.concat([lineBuffer, tail])
          return
        }
        const segment = buf.subarray(offset, nlIdx)
        const fullLine =
          lineBuffer.byteLength === 0 ? segment : Buffer.concat([lineBuffer, segment])
        lineBuffer = Buffer.alloc(0)
        processLineBytes(fullLine)
        if (queueTerminated) return
        offset = nlIdx + 1
      }
    }

    const onEnd = (): void => {
      if (!queueTerminated && lineBuffer.byteLength > 0) {
        const remaining = lineBuffer
        lineBuffer = Buffer.alloc(0)
        processLineBytes(remaining)
      }
      endQueue()
      options.onInputClosed?.()
    }

    const onError = (err: Error): void => {
      failQueue(
        new AcpTransportError({
          transport: "stdio",
          operation: "read",
          detail: `ACP server stdin error: ${err.message}`,
          cause: err
        })
      )
      options.onInputClosed?.()
    }

    input.on("data", onData)
    input.once("end", onEnd)
    input.once("close", onEnd)
    input.once("error", onError)
    ;(input as Partial<NodeJS.ReadStream>).resume?.()

    const close: Effect.Effect<void> = Effect.sync(() => {
      if (closed) return
      closed = true
      input.removeListener("data", onData)
      input.removeListener("end", onEnd)
      input.removeListener("close", onEnd)
      input.removeListener("error", onError)
      endQueue()
    })

    yield* Effect.addFinalizer(() => close)

    const send = (message: JsonRpcMessage): Effect.Effect<void, AcpTransportError> =>
      Effect.suspend(() => {
        if (closed) {
          return Effect.fail(
            new AcpTransportError({
              transport: "stdio",
              operation: "send",
              detail: "Cannot send ACP message on closed stdio server transport"
            })
          )
        }
        let encoded: string
        try {
          encoded = ndjsonSafeStringify(message)
        } catch (cause) {
          return Effect.fail(
            new AcpTransportError({
              transport: "stdio",
              operation: "encode",
              detail: "Failed to serialize ACP JSON-RPC message",
              cause
            })
          )
        }
        try {
          writeRawLine(`${encoded}\n`)
          return Effect.void
        } catch (cause) {
          return Effect.fail(
            new AcpTransportError({
              transport: "stdio",
              operation: "send",
              detail: "Failed to write ACP JSON-RPC message to stdout",
              cause
            })
          )
        }
      })

    return {
      kind: "stdio",
      send,
      incoming: Stream.fromQueue(incomingQueue),
      close
    }
  })

const TodoListArraySchema = Schema.Array(TodoItemSchema)
const TodoListJsonStringSchema = Schema.fromJsonString(TodoListArraySchema)
const TodoWriteRawSchema = Schema.fromJsonString(
  Schema.Struct({
    todos: Schema.Union([TodoListArraySchema, TodoListJsonStringSchema])
  })
)

export interface AcpPlanEntry {
  readonly content: string
  readonly priority: TodoItemPriority
  readonly status: "pending" | "in_progress" | "completed"
  readonly _meta?: Record<string, unknown> | undefined
}

export function extractAcpPromptText(rawPrompt: unknown): string {
  if (typeof rawPrompt === "string") return rawPrompt
  if (!Array.isArray(rawPrompt)) return ""
  const parts: Array<string> = []
  for (const item of rawPrompt) {
    if (typeof item === "string") {
      parts.push(item)
      continue
    }
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue
    const b = item as Record<string, unknown>
    if (b["type"] === "text" && typeof b["text"] === "string") parts.push(b["text"])
    else if (b["type"] === "resource") {
      const r =
        typeof b["resource"] === "object" && b["resource"] !== null
          ? (b["resource"] as Record<string, unknown>)
          : undefined
      if (typeof r?.["text"] === "string") parts.push(r["text"])
      else if (typeof r?.["uri"] === "string") parts.push(r["uri"])
    } else if (b["type"] === "resource_link") {
      const t =
        (typeof b["name"] === "string" && b["name"]) ||
        (typeof b["uri"] === "string" ? b["uri"] : "")
      if (t) parts.push(t)
    }
  }
  return parts.join("\n").trim()
}

export function interpretAcpPermissionResponse(raw: unknown): "allow" | "allow-session" | "deny" {
  const mapOpt = (id: string): "allow" | "allow-session" | "deny" => {
    const low = id.trim().toLowerCase()
    if (low === "allow_always" || low === "allow-session" || low === "allow_session")
      return "allow-session"
    if (low === "allow_once" || low === "allow" || low === "approve") return "allow"
    return "deny"
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return "deny"
  const rec = raw as Record<string, unknown>
  const out =
    typeof rec["outcome"] === "object" && rec["outcome"] !== null
      ? (rec["outcome"] as Record<string, unknown>)
      : undefined
  if (out) {
    if (out["outcome"] === "cancelled") return "deny"
    if (out["outcome"] === "selected" && typeof out["optionId"] === "string")
      return mapOpt(out["optionId"])
  }
  if (typeof rec["optionId"] === "string") return mapOpt(rec["optionId"])
  if (typeof rec["decision"] === "string") return mapOpt(rec["decision"])
  if (typeof rec["approved"] === "boolean") return rec["approved"] ? "allow" : "deny"
  if (typeof rec["allow"] === "boolean") return rec["allow"] ? "allow" : "deny"
  return "deny"
}

export function parseTodoWriteArgsToAcpPlanEntries(
  rawArgs: string | undefined
): Array<AcpPlanEntry> | undefined {
  if (!rawArgs) return undefined
  const decoded = Schema.decodeOption(TodoWriteRawSchema)(rawArgs.trim() || "{}")
  if (Option.isNone(decoded)) return undefined
  return decoded.value.todos.map((item) => ({
    content: item.content,
    priority: item.priority ?? "medium",
    status: item.status === "cancelled" ? "completed" : item.status,
    _meta: {
      id: item.id,
      ...(item.status === "cancelled" ? { cancelled: true } : {})
    }
  }))
}

export interface AcpSkillsServiceOptions {
  readonly defaultCwd: string
  readonly homeDir?: string | undefined
  readonly configDir?: string | undefined
  readonly adminSkillsDir?: string | null | undefined
  readonly managedSettingsPath?: string | null | undefined
  readonly skillsDebounceMs?: number | undefined
  readonly watchSkillsFs?: boolean | undefined
}

export const attachAcpSkillsService = (
  rpc: AcpRpcConnection,
  options: AcpSkillsServiceOptions,
  isClosed: () => boolean
): Effect.Effect<{ readonly dispose: Effect.Effect<void> }, never, Scope.Scope> =>
  Effect.gen(function* () {
    const skillsService = yield* makeSkillsRegistryService({
      defaultCwd: options.defaultCwd,
      homeDir: options.homeDir,
      configDir: options.configDir,
      adminSkillsDir: options.adminSkillsDir,
      managedSettingsPath: options.managedSettingsPath,
      debounceMs: options.skillsDebounceMs,
      watchFs: options.watchSkillsFs,
      includeBundled: true,
      bundledSkills: getCuratedBundledSkills()
    })
    yield* skillsService.changes.pipe(
      Stream.runForEach((ev) =>
        isClosed() ? Effect.void : notifyAcpSkillsChanged(rpc, ev).pipe(Effect.ignore)
      ),
      Effect.forkScoped
    )
    yield* registerAcpSkillsHandlers(rpc, {
      list: (input) =>
        skillsService.listSkills({
          cwd: input.cwd && input.cwd.trim().length > 0 ? input.cwd : options.defaultCwd,
          forceReload: input.forceReload,
          extraRoots: input.extraRoots,
          includeDisabled: input.includeDisabled
        }),
      writeConfig: (input) =>
        skillsService
          .writeConfigRule({
            cwd: input.cwd && input.cwd.trim().length > 0 ? input.cwd : options.defaultCwd,
            scope: input.scope,
            rule: input.rule
          })
          .pipe(Effect.mapError((err) => AcpProtocolError.invalidParams(err.message))),
      setExtraRoots: (input) =>
        skillsService.setExtraRoots({
          cwd: input.cwd && input.cwd.trim().length > 0 ? input.cwd : options.defaultCwd,
          roots: input.roots
        })
    })
    return { dispose: skillsService.dispose.pipe(Effect.ignore) }
  })
