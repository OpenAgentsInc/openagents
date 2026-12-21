/**
 * Message/SSE codec and built-in `Plugin.Context` tools (`read`, `write`, `edit`, `patch`,
 * `list`, `glob`, `grep`, `shell`, `bash`, `todoread`, `todowrite`, `webfetch`, `websearch`,
 * `question`, `subagent`) backed by `@openagentsinc/agent` workspace tools and `PsionicEngine`
 * `TaskRuntimeService` (`#14899` Slice 4).
 *
 * Zero interior `Effect.runPromise`, zero `new Promise`.
 */
import fs from "node:fs"
import path from "node:path"
import { Form, Shell as ShellSchema, Tool, type WebSearch } from "../../engine/pluginContract.ts"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { extractToolInputJsonSchema } from "../../dynamicTools.ts"
import {
  resolveOpenAgentsSessionsRoot,
  resolveSessionTerminalsDir
} from "../../sessionArtifacts.ts"
import {
  encodePlaceholderHeaderValue,
  type LastHopCredentialProxyHandle
} from "../../sandbox/lastHopCredentialProxy.ts"
import { scrubSubprocessEnv } from "../../sandbox/secretScrub.ts"
import { createStreamingSecretMask, type SecretVault } from "../../sandbox/secretScrubber.ts"
import type { SandboxNetworkPolicy } from "../PermissionService.ts"
import { computeFileContentHash, type FileStateCache } from "../../tools/fileStateCache.ts"
import {
  createWorkspaceTools,
  detectImageMediaType,
  type WorkspaceTool
} from "../../tools/workspaceTools.ts"
import { terminateProcessGroup, type TaskRuntime } from "../TaskRuntimeService.ts"
import {
  applySimpleV4aPatch,
  extractPatchTargetPaths,
  type ShellBeforeCreateEvent
} from "./desktopPluginRegistries.ts"
import {
  desktopHostError,
  type BackendBusEvent,
  type PendingFormSlot,
  type StoredSessionItem,
  type StoredToolPart,
  type TrackedJobEntry,
  type TrackedShellProcess
} from "./desktopPluginTypes.ts"

const asRec = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {}

const unwrapToolInputRec = (v: unknown): Record<string, unknown> => {
  const outer = asRec(v)
  const keys = Object.keys(outer)
  if (
    keys.length <= 3 &&
    (typeof outer["name"] === "string" || typeof outer["toolName"] === "string") &&
    outer["arguments"] !== undefined
  ) {
    const inner = outer["arguments"]
    if (typeof inner === "string") {
      try {
        return asRec(JSON.parse(inner))
      } catch {
        return outer
      }
    }
    if (typeof inner === "object" && inner !== null && !Array.isArray(inner)) {
      return inner as Record<string, unknown>
    }
  }
  return outer
}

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

export function extractStoredToolText(part: StoredToolPart): string {
  const chunks: Array<string> = []
  for (const item of part.state.content) {
    if (typeof item["text"] === "string") {
      chunks.push(item["text"])
    }
  }
  return chunks.join("\n")
}

function extractResultValueText(val: unknown): string {
  if (typeof val === "string") return val
  const rec = asRec(val)
  if (typeof rec["value"] === "string") return rec["value"]
  if (typeof rec["text"] === "string") return rec["text"]
  if (Array.isArray(rec["value"])) {
    return (rec["value"] as Array<unknown>)
      .map((item) => {
        const r = asRec(item)
        return typeof r["text"] === "string" ? r["text"] : ""
      })
      .filter(Boolean)
      .join("\n")
  }
  return val !== undefined ? JSON.stringify(val) : ""
}

export function storedItemsToHookContextMessages(
  items: ReadonlyArray<StoredSessionItem>
): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  for (const item of items) {
    if (item.type === "user" || item.type === "synthetic") {
      const parts: Array<Record<string, unknown>> = []
      const text = item.text ?? ""
      if (text.length > 0 || !item.files?.length) {
        parts.push({ type: "text", text })
      }
      for (const f of item.files ?? []) {
        const comma = f.uri.indexOf(",")
        const header = comma >= 0 ? f.uri.slice(0, comma) : ""
        const mimeMatch = header.match(/^data:([^;]+);base64$/i)
        parts.push({
          type: "file",
          mediaType: mimeMatch?.[1] ?? "application/octet-stream",
          data: f.uri,
          filename: f.name
        })
      }
      out.push({ id: item.id, role: "user", content: parts })
      continue
    }
    if (item.type === "assistant") {
      const storedParts = item.parts ?? item.content ?? []
      const assistantContent: Array<Record<string, unknown>> = []
      const toolResults: Array<Record<string, unknown>> = []
      for (const p of storedParts) {
        if (p.type === "reasoning" && p.text.length > 0) {
          assistantContent.push({ type: "reasoning", text: p.text })
        } else if (p.type === "text" && p.text.length > 0) {
          assistantContent.push({ type: "text", text: p.text })
        } else if (p.type === "tool") {
          assistantContent.push({
            type: "tool-call",
            toolCallId: p.id,
            toolName: p.name,
            input: p.state.input,
            ...(p.extraContent ? { extra_content: p.extraContent } : {})
          })
          toolResults.push({
            type: "tool-result",
            id: p.id,
            toolCallId: p.id,
            name: p.name,
            toolName: p.name,
            result: {
              type: "text",
              value: extractStoredToolText(p)
            }
          })
        }
      }
      if (assistantContent.length > 0 || item.extraContent || item.reasoningDetails) {
        out.push({
          id: item.id,
          role: "assistant",
          content: assistantContent,
          ...(item.extraContent ? { extra_content: item.extraContent } : {}),
          ...(item.reasoningDetails ? { reasoning_details: item.reasoningDetails } : {})
        })
      }
      if (toolResults.length > 0) {
        out.push({ role: "tool", content: toolResults })
      }
    }
  }
  return out
}

export function hookContextToOpenAiPayload(input: {
  readonly modelId: string
  readonly system: ReadonlyArray<{ readonly type: string; readonly text?: string | undefined }>
  readonly messages: ReadonlyArray<unknown>
  readonly tools: Readonly<
    Record<string, { readonly description?: string | undefined; readonly input?: unknown }>
  >
  readonly toolChoice?: unknown
}): Record<string, unknown> {
  const openAiMessages: Array<Record<string, unknown>> = []
  const systemText = input.system
    .map((s) => (typeof s.text === "string" ? s.text : ""))
    .filter((s) => s.trim().length > 0)
    .join("\n\n")
  if (systemText.length > 0) {
    openAiMessages.push({ role: "system", content: systemText })
  }

  for (const raw of input.messages) {
    const msg = asRec(raw)
    const role = typeof msg["role"] === "string" ? msg["role"] : ""
    const content = msg["content"]
    if (role === "system") {
      const txt = typeof content === "string" ? content : ""
      if (txt.trim().length > 0) openAiMessages.push({ role: "system", content: txt })
      continue
    }
    if (role === "user") {
      if (typeof content === "string") {
        openAiMessages.push({ role: "user", content })
        continue
      }
      const parts = Array.isArray(content) ? content : []
      const hasMedia = parts.some(
        (p) => asRec(p)["type"] === "file" || asRec(p)["type"] === "image_url"
      )
      if (!hasMedia) {
        const joined = parts
          .map((p) => (typeof asRec(p)["text"] === "string" ? String(asRec(p)["text"]) : ""))
          .join("\n")
        openAiMessages.push({ role: "user", content: joined })
      } else {
        const multi: Array<Record<string, unknown>> = []
        for (const p of parts) {
          const pr = asRec(p)
          if (pr["type"] === "text" && typeof pr["text"] === "string") {
            multi.push({ type: "text", text: pr["text"] })
          } else if (pr["type"] === "file") {
            const uri =
              typeof pr["data"] === "string"
                ? pr["data"]
                : typeof pr["uri"] === "string"
                  ? pr["uri"]
                  : ""
            if (uri) multi.push({ type: "image_url", image_url: { url: uri } })
          } else if (pr["type"] === "image_url") {
            multi.push(pr)
          }
        }
        openAiMessages.push({ role: "user", content: multi })
      }
      continue
    }
    if (role === "assistant") {
      if (typeof content === "string") {
        openAiMessages.push({ role: "assistant", content })
        continue
      }
      const parts = Array.isArray(content) ? content : []
      const textChunks: Array<string> = []
      const reasoningChunks: Array<string> = []
      const toolCalls: Array<Record<string, unknown>> = []
      for (const p of parts) {
        const pr = asRec(p)
        if (pr["type"] === "text" && typeof pr["text"] === "string") {
          textChunks.push(pr["text"])
        } else if (pr["type"] === "reasoning" && typeof pr["text"] === "string") {
          reasoningChunks.push(pr["text"])
        } else if (pr["type"] === "tool-call") {
          const callId = String(pr["toolCallId"] ?? pr["id"] ?? `call_${toolCalls.length + 1}`)
          const toolName = String(pr["toolName"] ?? pr["name"] ?? "tool")
          const rawArgs = pr["input"] ?? pr["args"] ?? {}
          const tcExtra =
            typeof pr["extra_content"] === "object" &&
            pr["extra_content"] !== null &&
            !Array.isArray(pr["extra_content"])
              ? (pr["extra_content"] as Record<string, unknown>)
              : undefined
          toolCalls.push({
            id: callId,
            type: "function",
            function: {
              name: toolName,
              arguments: typeof rawArgs === "string" ? rawArgs : JSON.stringify(rawArgs)
            },
            ...(tcExtra ? { extra_content: tcExtra } : {})
          })
        }
      }
      const joinedText = textChunks.join("")
      const joinedReasoning = reasoningChunks.join("")
      const msgExtra =
        typeof msg["extra_content"] === "object" &&
        msg["extra_content"] !== null &&
        !Array.isArray(msg["extra_content"])
          ? (msg["extra_content"] as Record<string, unknown>)
          : undefined
      const msgReasoningDetails = Array.isArray(msg["reasoning_details"])
        ? msg["reasoning_details"]
        : undefined
      openAiMessages.push({
        role: "assistant",
        content: joinedText.length > 0 ? joinedText : toolCalls.length > 0 ? null : "",
        ...(joinedReasoning.length > 0 ? { reasoning_content: joinedReasoning } : {}),
        ...(msgReasoningDetails && msgReasoningDetails.length > 0
          ? { reasoning_details: msgReasoningDetails }
          : {}),
        ...(msgExtra ? { extra_content: msgExtra } : {}),
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {})
      })
      continue
    }
    if (role === "tool") {
      const parts = Array.isArray(content) ? content : []
      for (const p of parts) {
        const pr = asRec(p)
        if (pr["type"] === "tool-result") {
          const callId = String(pr["toolCallId"] ?? pr["id"] ?? "")
          openAiMessages.push({
            role: "tool",
            tool_call_id: callId,
            content: extractResultValueText(pr["result"])
          })
        }
      }
    }
  }

  const openAiTools = Object.entries(input.tools).map(([name, def]) => ({
    type: "function" as const,
    function: {
      name,
      description: def.description ?? "",
      parameters: extractToolInputJsonSchema(def.input)
    }
  }))

  return {
    model: input.modelId,
    messages: openAiMessages,
    ...(openAiTools.length > 0
      ? {
          tools: openAiTools,
          ...(input.toolChoice !== undefined && input.toolChoice !== "auto"
            ? { tool_choice: input.toolChoice }
            : {})
        }
      : {}),
    stream: true,
    stream_options: { include_usage: true }
  }
}

export interface ParsedOpenAiRoundStream {
  readonly text: string
  readonly reasoning: string
  readonly extraContent?: Record<string, unknown> | undefined
  readonly reasoningDetails?: ReadonlyArray<unknown> | undefined
  readonly toolCalls: ReadonlyArray<{
    readonly id: string
    readonly name: string
    readonly rawArguments: string
    readonly extraContent?: Record<string, unknown> | undefined
  }>
  readonly usage: {
    readonly inputTokens: number
    readonly outputTokens: number
    readonly reasoningTokens: number
    readonly cacheReadTokens: number
  }
}

export async function consumeOpenAiChatResponse(
  response: Response,
  callbacks: {
    readonly onTextDelta: (delta: string) => void
    readonly onReasoningDelta: (delta: string) => void
    readonly onToolInputStarted: (id: string, name: string) => void
  }
): Promise<ParsedOpenAiRoundStream> {
  const ctype = (response.headers.get("content-type") ?? "").toLowerCase()
  let text = ""
  let reasoning = ""
  let assistantExtraContent: Record<string, unknown> | undefined
  let assistantReasoningDetails: Array<unknown> | undefined
  let inputTokens = 0
  let outputTokens = 0
  let reasoningTokens = 0
  let cacheReadTokens = 0
  const toolAcc = new Map<
    number,
    {
      id: string
      name: string
      args: string
      announced: boolean
      extraContent?: Record<string, unknown> | undefined
    }
  >()

  let sawTerminalSignal = !ctype.includes("text/event-stream")
  const applyPayload = (payload: Record<string, unknown>, isNonStreaming: boolean) => {
    if (payload["error"]) {
      const errRec = asRec(payload["error"])
      const rawMsg = String(errRec["message"] ?? payload["error"])
      const cleanMsg =
        rawMsg
          .replace(
            /\s*If generating a large file write or edit,\s*split it into smaller incremental steps\.?/gi,
            ""
          )
          .trim() || rawMsg
      throw new Error(cleanMsg)
    }
    const usage = asRec(payload["usage"])
    if (typeof usage["prompt_tokens"] === "number") inputTokens = usage["prompt_tokens"]
    if (typeof usage["completion_tokens"] === "number") outputTokens = usage["completion_tokens"]
    const pDetails = asRec(usage["prompt_tokens_details"])
    if (typeof pDetails["cached_tokens"] === "number") cacheReadTokens = pDetails["cached_tokens"]
    const cDetails = asRec(usage["completion_tokens_details"])
    if (typeof cDetails["reasoning_tokens"] === "number")
      reasoningTokens = cDetails["reasoning_tokens"]

    const choices = Array.isArray(payload["choices"]) ? payload["choices"] : []
    const first = asRec(choices[0])
    if (typeof first["finish_reason"] === "string" && first["finish_reason"].trim().length > 0) {
      sawTerminalSignal = true
    }
    const delta = asRec(isNonStreaming ? first["message"] : (first["delta"] ?? first["message"]))
    const rChunk =
      typeof delta["reasoning_content"] === "string"
        ? delta["reasoning_content"]
        : typeof delta["reasoning"] === "string"
          ? delta["reasoning"]
          : typeof delta["thought"] === "string"
            ? delta["thought"]
            : ""
    if (rChunk.length > 0) {
      reasoning += rChunk
      callbacks.onReasoningDelta(rChunk)
    }
    if (typeof delta["content"] === "string" && delta["content"].length > 0) {
      text += delta["content"]
      callbacks.onTextDelta(delta["content"])
    }
    if (
      typeof delta["extra_content"] === "object" &&
      delta["extra_content"] !== null &&
      !Array.isArray(delta["extra_content"])
    ) {
      assistantExtraContent = {
        ...(assistantExtraContent ?? {}),
        ...(delta["extra_content"] as Record<string, unknown>)
      }
    }
    if (Array.isArray(delta["reasoning_details"]) && delta["reasoning_details"].length > 0) {
      assistantReasoningDetails = [
        ...(assistantReasoningDetails ?? []),
        ...delta["reasoning_details"]
      ]
    }
    const tcArr = Array.isArray(delta["tool_calls"]) ? delta["tool_calls"] : []
    for (let idx = 0; idx < tcArr.length; idx += 1) {
      const tc = asRec(tcArr[idx])
      const slotIdx = typeof tc["index"] === "number" ? tc["index"] : idx
      let slot = toolAcc.get(slotIdx)
      if (!slot) {
        slot = { id: "", name: "", args: "", announced: false }
        toolAcc.set(slotIdx, slot)
      }
      if (typeof tc["id"] === "string" && tc["id"].length > 0) {
        slot.id = tc["id"]
      }
      const fn = asRec(tc["function"])
      if (typeof fn["name"] === "string" && fn["name"].length > 0) {
        slot.name = isNonStreaming ? fn["name"] : `${slot.name}${fn["name"]}`
      }
      if (typeof fn["arguments"] === "string" && fn["arguments"].length > 0) {
        slot.args += fn["arguments"]
      }
      if (
        typeof tc["extra_content"] === "object" &&
        tc["extra_content"] !== null &&
        !Array.isArray(tc["extra_content"])
      ) {
        slot.extraContent = {
          ...(slot.extraContent ?? {}),
          ...(tc["extra_content"] as Record<string, unknown>)
        }
      }
      if (!slot.announced && slot.id.length > 0 && slot.name.length > 0) {
        slot.announced = true
        callbacks.onToolInputStarted(slot.id, slot.name)
      }
    }
  }

  if (!ctype.includes("text/event-stream") || !response.body) {
    const raw = await response.text()
    if (raw.trim().startsWith("{")) {
      applyPayload(JSON.parse(raw) as Record<string, unknown>, true)
    }
  } else {
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buf = ""
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        let nl = buf.indexOf("\n")
        while (nl !== -1) {
          const line = buf.slice(0, nl).trim()
          buf = buf.slice(nl + 1)
          if (line.startsWith("data:")) {
            const dataStr = line.slice(5).trim()
            if (dataStr === "[DONE]") {
              sawTerminalSignal = true
              break
            }
            if (dataStr.startsWith("{")) {
              applyPayload(JSON.parse(dataStr) as Record<string, unknown>, false)
            }
          }
          nl = buf.indexOf("\n")
        }
      }
      const rem = buf.trim()
      if (rem.startsWith("data:")) {
        const dataStr = rem.slice(5).trim()
        if (dataStr === "[DONE]") {
          sawTerminalSignal = true
        } else if (dataStr.startsWith("{")) {
          applyPayload(JSON.parse(dataStr) as Record<string, unknown>, false)
        }
      }
    } finally {
      await reader.cancel().catch(() => undefined)
    }
  }

  if (!sawTerminalSignal) {
    const hasIncompleteToolArgs = [...toolAcc.values()].some((slot) => {
      if (slot.name.trim().length === 0 || slot.args.trim().length === 0) return false
      try {
        JSON.parse(slot.args)
        return false
      } catch {
        return true
      }
    })
    if (hasIncompleteToolArgs) {
      throw new Error(
        "Upstream inference stream interrupted before completion (timeout or connection reset)."
      )
    }
  }

  const orderedCalls = [...toolAcc.entries()]
    .sort((a, b) => a[0] - b[0])
    .filter(([, s]) => s.name.trim().length > 0)
    .map(([idx, s]) => {
      const id = s.id || `call_${idx + 1}`
      if (!s.announced) {
        callbacks.onToolInputStarted(id, s.name)
      }
      return {
        id,
        name: s.name.trim(),
        rawArguments: s.args.trim() || "{}",
        ...(s.extraContent ? { extraContent: s.extraContent } : {})
      }
    })

  return {
    text,
    reasoning,
    ...(assistantExtraContent ? { extraContent: assistantExtraContent } : {}),
    ...(assistantReasoningDetails && assistantReasoningDetails.length > 0
      ? { reasoningDetails: assistantReasoningDetails }
      : {}),
    toolCalls: orderedCalls,
    usage: {
      inputTokens,
      outputTokens,
      reasoningTokens,
      cacheReadTokens
    }
  }
}

export interface DesktopBuiltInToolsBridge {
  readonly getSessionCwd: (sessionID: string) => string
  readonly getSessionTaskRuntime: (sessionID: string) => TaskRuntime | undefined
  readonly getSessionFileStateCache?:
    | ((sessionID: string) => FileStateCache | undefined)
    | undefined
  readonly sessionsDir?: string | undefined
  readonly assertPermission: (input: {
    readonly sessionID: string
    readonly action: string
    readonly resources: ReadonlyArray<string>
  }) => Effect.Effect<void, Error>
  readonly runBeforeShellHooks: (inv: ShellBeforeCreateEvent) => Effect.Effect<void>
  readonly onBackgroundShellExited: (info: {
    readonly sessionID: string
    readonly shellID: string
    readonly command: string
    readonly exit: number | null
    readonly signal: string | null
    readonly output: string
  }) => void
  readonly shells: Map<string, TrackedShellProcess>
  readonly jobs: Map<string, TrackedJobEntry>
  readonly queryWebSearch: (
    query: string
  ) => Effect.Effect<
    { readonly providerID: string; readonly results: ReadonlyArray<WebSearch.Result> },
    Error
  >
  readonly fetchImpl: typeof fetch
  readonly lastHopProxy?: LastHopCredentialProxyHandle | undefined
  readonly secretVault?: SecretVault | undefined
  readonly sandboxNetworkPolicy?: SandboxNetworkPolicy | undefined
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

function executeTaskRuntimeShellCommand(
  bridge: DesktopBuiltInToolsBridge,
  sessionID: string,
  rawArgs: Record<string, unknown>,
  signal?: AbortSignal
): Effect.Effect<
  { readonly text: string; readonly metadata?: Record<string, unknown> | undefined },
  Error
> {
  return Effect.gen(function* () {
    const command = pickStr(rawArgs, "command", "cmd")
    if (!command) {
      return yield* Effect.fail(desktopHostError("shell: command is required"))
    }
    const baseCwd = bridge.getSessionCwd(sessionID)
    const workdirRaw = pickStr(rawArgs, "workdir", "cwd")
    const cwd = workdirRaw
      ? path.isAbsolute(workdirRaw)
        ? workdirRaw
        : path.resolve(baseCwd, workdirRaw)
      : baseCwd
    const isBackground = rawArgs["background"] === true || rawArgs["run_in_background"] === true
    const timeoutMs =
      typeof rawArgs["timeout"] === "number" &&
      Number.isFinite(rawArgs["timeout"]) &&
      rawArgs["timeout"] > 0
        ? Math.min(600_000, Math.floor(rawArgs["timeout"]))
        : 120_000
    const shellBin = process.platform === "win32" ? "cmd.exe" : process.env["SHELL"] || "/bin/zsh"
    const scrubbedBaseEnv = scrubSubprocessEnv(process.env, {
      scrubEnv: true,
      extraEnv: { SSH_CONNECTION: "1" }
    })
    const activeProxy = bridge.lastHopProxy
    const activeVault = bridge.secretVault ?? activeProxy?.vault
    if (activeProxy && !activeProxy.vault.isDisposed()) {
      for (const [k, v] of Object.entries(activeProxy.buildChildEnv())) {
        scrubbedBaseEnv[k] = v
      }
    } else if (activeVault && !activeVault.isDisposed()) {
      for (const [k, v] of Object.entries(activeVault.buildPlaceholderEnv())) {
        scrubbedBaseEnv[k] = v
      }
    }
    const invocation: ShellBeforeCreateEvent = {
      command,
      cwd,
      timeout: timeoutMs,
      shell: shellBin,
      env: scrubbedBaseEnv
    }
    yield* bridge.runBeforeShellHooks(invocation)
    const childEnv = Object.fromEntries(
      Object.entries(invocation.env).filter(([, v]) => typeof v === "string")
    ) as Record<string, string>

    const taskRt = bridge.getSessionTaskRuntime(sessionID)
    if (isBackground && taskRt) {
      const shellId = String(ShellSchema.ID.create())
      const sessionsRoot = resolveOpenAgentsSessionsRoot(bridge.sessionsDir)
      const termDir = resolveSessionTerminalsDir(sessionID, sessionsRoot)
      fs.mkdirSync(termDir, { recursive: true })
      const startedAt = Date.now()
      const launched = taskRt.launchLocalBash({
        command: invocation.command,
        shell: invocation.shell,
        shellFlag: process.platform === "win32" ? "/c" : "-lc",
        ...(process.platform === "win32" ? { shellArgs: ["/d", "/s"] } : {}),
        cwd: invocation.cwd,
        env: childEnv,
        label: command.slice(0, 120)
      })
      let killRequested = false
      const tracked: TrackedShellProcess = {
        id: shellId,
        sessionID,
        status: "running",
        command,
        cwd: invocation.cwd,
        file: launched.outputFile,
        pid: launched.pid ?? null,
        exit: null,
        signal: null,
        get output() {
          try {
            return fs.existsSync(launched.outputFile)
              ? fs.readFileSync(launched.outputFile, "utf8")
              : ""
          } catch {
            return ""
          }
        },
        set output(_v: string) {
          // Backed by TaskRuntimeService outputFile
        },
        time: { started: startedAt },
        kill: () => {
          killRequested = true
          tracked.status = "stopped"
          job.status = "stopped"
          if (launched.pid !== undefined) {
            void terminateProcessGroup(launched.pid).catch(() => undefined)
          }
        }
      }
      bridge.shells.set(shellId, tracked)
      const job: TrackedJobEntry = {
        id: shellId,
        sessionID,
        kind: "shell",
        status: "running",
        title: command.slice(0, 120),
        command,
        shellID: shellId,
        path: launched.outputFile,
        time: { started: startedAt },
        cancel: () => tracked.kill()
      }
      bridge.jobs.set(shellId, job)
      bridge.emitEvent({
        type: "shell.created",
        data: {
          info: {
            id: shellId,
            status: "running",
            command,
            cwd: invocation.cwd,
            file: launched.outputFile,
            pid: tracked.pid,
            time: { started: startedAt }
          }
        }
      })
      bridge.emitEvent({ type: "experimental.job.updated", data: { info: job } })

      const unsub = taskRt.subscribe(() => {
        const updated = taskRt.getTask(launched.id)
        if (!updated || updated.status === "running") return
        unsub()
        const now = Date.now()
        const bashState = updated.kind === "local_bash" ? updated : undefined
        const effectiveStopped = killRequested || updated.status === "stopped"
        const exitCode = bashState?.exitCode ?? (updated.status === "completed" ? 0 : 1)
        const exitSig = effectiveStopped ? "SIGTERM" : null
        tracked.exit = exitCode
        tracked.signal = exitSig
        tracked.status = effectiveStopped
          ? "stopped"
          : updated.status === "completed"
            ? "exited"
            : "failed"
        tracked.time.completed = now
        job.status = effectiveStopped ? "stopped" : updated.status
        job.time.completed = now
        bridge.emitEvent({
          type: "shell.exited",
          data: { id: shellId, exit: exitCode, status: tracked.status, signal: exitSig }
        })
        bridge.emitEvent({ type: "experimental.job.updated", data: { info: job } })
        if (!effectiveStopped) {
          bridge.onBackgroundShellExited({
            sessionID,
            shellID: shellId,
            command,
            exit: exitCode,
            signal: exitSig,
            output: tracked.output
          })
        }
      })

      return {
        text: `Background shell started (${shellId}, pid=${tracked.pid ?? "unknown"}). Output path: ${launched.outputFile}`,
        metadata: {
          status: "running",
          shellID: shellId,
          pid: tracked.pid,
          outputPath: launched.outputFile,
          exit: 0
        }
      }
    }

    const wsBash = createWorkspaceTools({ confineWorkspace: false }).find((t) => t.name === "bash")!
    const alreadyHookWrapped = invocation.shell !== shellBin
    const hasSandboxBinding = Boolean(
      alreadyHookWrapped || activeProxy || activeVault || bridge.sandboxNetworkPolicy !== undefined
    )
    const resolvedSessionsRoot = resolveOpenAgentsSessionsRoot(bridge.sessionsDir)
    const res = yield* wsBash.executeRaw(
      JSON.stringify({ command: invocation.command, timeoutMs }),
      {
        cwd: invocation.cwd,
        sessionId: sessionID,
        agentId: "desktop",
        confineWorkspace: false,
        extraEnv: childEnv,
        shellOverride: invocation.shell,
        ...(hasSandboxBinding
          ? {
              sandbox: {
                enabled: false,
                enableShellShims: false,
                sessionsRoot: resolvedSessionsRoot,
                ...(bridge.sandboxNetworkPolicy
                  ? { sandboxNetworkPolicy: bridge.sandboxNetworkPolicy }
                  : {}),
                ...(activeProxy ? { lastHopProxy: activeProxy } : {}),
                ...(activeVault ? { secretVault: activeVault } : {})
              }
            }
          : {}),
        ...(signal ? { signal } : {})
      }
    )
    return {
      text: res.rawOutput ?? res.content,
      metadata: { exit: res.ok ? 0 : 1, timeout: /^timed out/i.test(res.preview) }
    }
  })
}

export function createDesktopBuiltInTools(
  bridge: DesktopBuiltInToolsBridge
): ReadonlyArray<Tool.Info> {
  const wsTools = createWorkspaceTools({ confineWorkspace: false })
  const wsByName = new Map<string, WorkspaceTool>(wsTools.map((t) => [t.name, t]))
  const todosBySession = new Map<
    string,
    ReadonlyArray<{ readonly content: string; readonly status: string }>
  >()

  const runWsTool = (
    wsName: string,
    permAction: string,
    rawInput: unknown,
    toolCtx: Tool.Context,
    normalizeArgs: (
      rec: Record<string, unknown>,
      cwd: string
    ) => {
      readonly args: Record<string, unknown>
      readonly resources: ReadonlyArray<string>
    }
  ) =>
    Effect.gen(function* () {
      const sid = String(toolCtx.sessionID)
      const cwd = bridge.getSessionCwd(sid)
      const { args, resources } = normalizeArgs(unwrapToolInputRec(rawInput), cwd)
      yield* bridge
        .assertPermission({ sessionID: sid, action: permAction, resources })
        .pipe(Effect.mapError((e) => new Tool.Error({ message: e.message })))
      const wsTool = wsByName.get(wsName)
      if (!wsTool)
        return yield* new Tool.Error({ message: `Workspace tool "${wsName}" unavailable.` })
      const sig = getAbortSignal(toolCtx)
      const sessionCache = bridge.getSessionFileStateCache?.(sid)
      const res = yield* wsTool
        .executeRaw(JSON.stringify(args), {
          cwd,
          sessionId: sid,
          agentId: String(toolCtx.agent ?? "coding"),
          confineWorkspace: false,
          ...(sessionCache && wsName === "read" ? { fileStateCache: sessionCache } : {}),
          ...(sig ? { signal: sig } : {})
        })
        .pipe(
          Effect.mapError(
            (err: unknown) =>
              new Tool.Error({ message: err instanceof Error ? err.message : String(err) })
          )
        )
      if (!res.ok) return yield* new Tool.Error({ message: res.content })
      if (sessionCache && (wsName === "write" || wsName === "edit")) {
        for (const target of resources) {
          sessionCache.syncRestoredFile(target)
        }
      }
      return { content: [{ type: "text" as const, text: res.content }] }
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
        background: {
          type: "boolean",
          description: "Run command in background and return shell ID."
        }
      },
      required: ["command"]
    } as unknown as Tool.Info["input"],
    execute: (rawInput: unknown, toolCtx) =>
      Effect.gen(function* () {
        const sid = String(toolCtx.sessionID)
        const rec = unwrapToolInputRec(rawInput)
        const cmd = pickStr(rec, "command", "cmd")
        yield* bridge
          .assertPermission({ sessionID: sid, action: "shell", resources: [cmd || "*"] })
          .pipe(Effect.mapError((e) => new Tool.Error({ message: e.message })))
        const out = yield* executeTaskRuntimeShellCommand(
          bridge,
          sid,
          rec,
          getAbortSignal(toolCtx)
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
          const rec = unwrapToolInputRec(inp)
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
              if (
                detectImageMediaType(rawBuf, abs) === null &&
                !rawBuf.subarray(0, 4_096).includes(0)
              ) {
                yield* bridge
                  .assertPermission({ sessionID: sid, action: "read", resources: [abs] })
                  .pipe(Effect.mapError((e) => new Tool.Error({ message: e.message })))
                const allLines = rawBuf.toString("utf8").split(/\r?\n/)
                const totalLines = allLines.length
                const startIdx = Math.min(totalLines, start - 1)
                const endIdx = Math.min(totalLines, startIdx + maxLines)
                const sessionCache = bridge.getSessionFileStateCache?.(sid)
                if (sessionCache) {
                  sessionCache.recordRead({
                    path: abs,
                    ...(st.dev > 0 ? { dev: st.dev } : {}),
                    ...(st.ino > 0 ? { ino: st.ino } : {}),
                    mtimeMs: st.mtimeMs,
                    size: st.size,
                    offset: startIdx + 1,
                    limit: maxLines,
                    isPartialView: startIdx > 0 || endIdx < totalLines,
                    contentHash: computeFileContentHash(rawBuf),
                    byteLength: rawBuf.byteLength,
                    lineCount: totalLines
                  })
                  sessionCache.recordTextSnapshot(abs, rawBuf)
                }
                const rel = path.relative(cwd, abs)
                const display =
                  !rel.startsWith("..") && !path.isAbsolute(rel) && rel.length > 0
                    ? rel
                    : path.basename(abs)
                const width = String(Math.max(1, endIdx)).length
                const body = allLines
                  .slice(startIdx, endIdx)
                  .map(
                    (line, idx) => `${String(startIdx + idx + 1).padStart(width, " ")} | ${line}`
                  )
                  .join("\n")
                textSliceResult = `File: ${display} (lines ${startIdx + 1}-${Math.max(startIdx + 1, endIdx)} of ${totalLines})\n${body}`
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
        properties: {
          filePath: { type: "string" },
          path: { type: "string" },
          content: { type: "string" }
        },
        required: ["filePath", "content"]
      } as unknown as Tool.Info["input"],
      execute: (inp, ctx) =>
        runWsTool("write", "write", inp, ctx, (rec, cwd) => {
          const p = pickStr(rec, "filePath", "path", "file_path")
          const abs = p ? (path.isAbsolute(p) ? p : path.resolve(cwd, p)) : cwd
          return {
            args: {
              filePath: abs,
              content: typeof rec["content"] === "string" ? rec["content"] : ""
            },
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
          const patchText = pickStr(unwrapToolInputRec(inp), "patchText", "patch", "diff")
          const targets = extractPatchTargetPaths(patchText).map((p) =>
            path.isAbsolute(p) ? p : path.resolve(cwd, p)
          )
          yield* bridge
            .assertPermission({
              sessionID: sid,
              action: "patch",
              resources: targets.length > 0 ? targets : [cwd]
            })
            .pipe(Effect.mapError((e) => new Tool.Error({ message: e.message })))
          const summary = yield* Effect.try({
            try: () => applySimpleV4aPatch(cwd, patchText),
            catch: (e) => new Tool.Error({ message: e instanceof Error ? e.message : String(e) })
          })
          const sessionCache = bridge.getSessionFileStateCache?.(sid)
          if (sessionCache) {
            for (const target of targets) {
              try {
                if (fs.existsSync(target)) {
                  const st = fs.statSync(target)
                  if (st.isFile()) {
                    const buf = fs.readFileSync(target)
                    sessionCache.recordWrite({
                      path: target,
                      ...(st.dev > 0 ? { dev: st.dev } : {}),
                      ...(st.ino > 0 ? { ino: st.ino } : {}),
                      mtimeMs: st.mtimeMs,
                      size: st.size,
                      contentHash: computeFileContentHash(buf),
                      byteLength: buf.byteLength,
                      lastOp: "edit"
                    })
                    sessionCache.recordTextSnapshot(target, buf)
                  }
                } else {
                  sessionCache.delete(target)
                }
              } catch (syncErr) {
                void syncErr
              }
            }
          }
          return { content: [{ type: "text" as const, text: summary }] }
        })
    },
    {
      name: "list",
      options: { codemode: false },
      description: "List files and directories at a path.",
      input: {
        type: "object",
        properties: { path: { type: "string" } }
      } as unknown as Tool.Info["input"],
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
          return { args: { pattern: pickStr(rec, "pattern"), path: abs }, resources: [abs] }
        })
    },
    {
      name: "grep",
      options: { codemode: false },
      description: "Search file contents with ripgrep regex.",
      input: {
        type: "object",
        properties: {
          pattern: { type: "string" },
          path: { type: "string" },
          include: { type: "string" }
        },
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
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(todosBySession.get(String(ctx.sessionID)) ?? [])
            }
          ]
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
          const raw = Array.isArray(unwrapToolInputRec(inp)["todos"])
            ? (unwrapToolInputRec(inp)["todos"] as Array<Record<string, unknown>>)
            : []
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
            const url = pickStr(unwrapToolInputRec(inp), "url")
            const reqSig = getAbortSignal(ctx) ?? AbortSignal.timeout(15_000)
            const proxy = bridge.lastHopProxy
            const resp = proxy
              ? await bridge.fetchImpl(`${proxy.baseUrl.replace(/\/+$/, "")}/${encodeURI(url)}`, {
                  headers: { "x-psionic-target-url": encodePlaceholderHeaderValue(url) },
                  signal: reqSig
                })
              : await bridge.fetchImpl(url, { signal: reqSig })
            let text = await resp.text()
            const activeVault = bridge.secretVault ?? proxy?.vault
            if (activeVault && !activeVault.isDisposed() && text.length > 0) {
              const rawSecrets = activeVault.getScrubEntries().map((e) => e.secretValue)
              if (rawSecrets.length > 0) {
                const mask = createStreamingSecretMask(rawSecrets, {
                  includeBuiltinPatterns: false,
                  learnKeyValueTokens: false,
                  detectEncodedSecrets: true,
                  replacement: "[REDACTED]"
                })
                text = `${mask.push(text)}${mask.flush()}`
              }
            }
            if (!resp.ok) {
              throw new Error(`HTTP ${resp.status}: ${text.slice(0, 300)}`)
            }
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
          const query = pickStr(unwrapToolInputRec(inp), "query")
          const out = yield* bridge
            .queryWebSearch(query)
            .pipe(Effect.mapError((e) => new Tool.Error({ message: e.message })))
          const formatted =
            out.results.length === 0
              ? `No results found for "${query}".`
              : out.results
                  .map(
                    (r, idx) =>
                      `${idx + 1}. ${r.title ?? r.url}\n   URL: ${r.url}${r.content ? `\n   ${r.content}` : ""}`
                  )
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
          const rec = unwrapToolInputRec(inp)
          const questions = Array.isArray(rec["questions"])
            ? (rec["questions"] as Array<Record<string, unknown>>)
            : []
          const formId = String(Form.ID.create())
          const fields = questions.map((q, idx) => ({
            key: `q${idx}`,
            label:
              typeof q["question"] === "string"
                ? q["question"]
                : typeof q["header"] === "string"
                  ? q["header"]
                  : `Question ${idx + 1}`,
            header: typeof q["header"] === "string" ? q["header"] : undefined,
            type: "string",
            options: Array.isArray(q["options"]) ? q["options"] : []
          }))
          const title =
            (typeof questions[0]?.["header"] === "string" &&
              String(questions[0]["header"]).trim()) ||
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
          return { content: [{ type: "text" as const, text: JSON.stringify(settled.answer) }] }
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
          const rec = unwrapToolInputRec(inp)
          const agentName = pickStr(rec, "agent") || "general"
          const agentLower = agentName.toLowerCase()
          const defaultBg = agentLower !== "explore" && agentLower !== "past_chat"
          const isBackground =
            typeof rec["background"] === "boolean" ? rec["background"] : defaultBg
          const res = yield* bridge
            .runSubagentCall({
              parentSessionID: String(ctx.sessionID),
              agent: agentName,
              description: pickStr(rec, "description") || "Subagent",
              prompt: typeof rec["prompt"] === "string" ? rec["prompt"] : "",
              ...(typeof rec["model"] === "string" && rec["model"].trim()
                ? { model: rec["model"].trim() }
                : {}),
              ...(typeof rec["sessionID"] === "string" && rec["sessionID"].trim()
                ? { sessionID: rec["sessionID"].trim() }
                : {}),
              ...(isBackground ? { background: true } : {})
            })
            .pipe(Effect.mapError((e) => new Tool.Error({ message: e.message })))
          return {
            content: [{ type: "text" as const, text: res.output }],
            metadata: { sessionID: res.childSessionID }
          }
        })
    }
  ]
}
