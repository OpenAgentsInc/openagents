// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 production Antigravity ACP runner #14344).
import fs from "node:fs"
import fsp from "node:fs/promises"
import path from "node:path"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Scope from "effect/Scope"
import {
  AcpProtocolError,
  makeAcpClient,
  type AcpClient,
  type AcpInitializeResult,
  type AcpMcpServer,
  type AcpSessionUpdateEnvelope
} from "@openagentsinc/effect-acp"
import {
  makeAcpStdioTransport
} from "@openagentsinc/effect-acp/transports"
import {
  AntigravityConfigOptionsCache,
  buildElicitationResponseFromAnswer,
  clampAntigravityThoughtLevel,
  classifyProviderUsageLimit,
  computeAcpLaunchFingerprint,
  extractAntigravitySecurityWarning,
  isAntigravityPermissionQuestion,
  mapPermissionModeToAntigravityMode,
  normalizeAntigravityPlanUpdate,
  normalizeAntigravityToolInvocation,
  parseAntigravityConfigOptions,
  parseElicitationCreateQuestion,
  stripAntigravityToolOutputNoise,
  synthesizeUnifiedDiffFromSnapshots,
  type AntigravityThoughtLevel,
  type NormalizedAntigravityPlan,
  type ParsedAntigravitySessionConfig,
  type ParsedElicitationQuestionPrompt,
  type ProviderUsageLimit
} from "@openagentsinc/shared/provider-adapter-core.ts"
import { redactProviderSecrets } from "@openagentsinc/shared/provider-security.ts"
import {
  extractValidatedAntigravityTier,
  openAntigravitySessionWithLazyAuth
} from "./antigravityAuth.ts"
import type {
  AntigravityAuthMode,
  AntigravityExecutionMode,
  AntigravityTierMetadata
} from "./antigravityDelegateTypes.ts"
import {
  acquireAntigravityRuntimeLease,
  readManagedActiveRecord,
  releaseAntigravityRuntimeLease
} from "./antigravityInstaller.ts"

export const DEFAULT_AGY_CONTROL_RPC_TIMEOUT_MS = 15_000
export const DEFAULT_AGY_PROMPT_IDLE_TIMEOUT_MS = 30 * 60_000
export const DEFAULT_AGY_CONTINUATION_QUIET_MS = 400
export const MAX_AGY_FS_READ_BYTES = 256 * 1024 // 256 KiB

export interface AcpRunnerAttachment {
  readonly path?: string | undefined
  readonly mimeType?: string | undefined
  readonly base64Data?: string | undefined
  readonly textContent?: string | undefined
  readonly name?: string | undefined
}

export interface AcpRunnerPermissionPrompt {
  readonly requestId: string
  readonly toolCallId: string
  readonly title: string
  readonly command: string
  readonly options: ReadonlyArray<{
    readonly optionId: string
    readonly name: string
    readonly kind: string
  }>
  readonly securityWarning: string | null
}

export interface AcpRunnerQuestionPrompt {
  readonly requestId: string
  readonly source: "elicitation" | "permission_options"
  readonly title: string
  readonly fields: ReadonlyArray<{
    readonly key: string
    readonly label: string
    readonly description?: string | undefined
    readonly options: ReadonlyArray<string>
    readonly required: boolean
  }>
  readonly options: ReadonlyArray<string>
}

export interface AcpRunnerToolEvent {
  readonly toolCallId: string
  readonly toolName: string
  readonly title: string
  readonly argsText: string
  readonly status: "started" | "progress" | "completed" | "failed" | "cancelled"
  readonly outputText: string
  readonly diffText: string
  readonly isSubagentTask: boolean
  readonly mcpServer?: string | undefined
}

export interface AcpRunnerUsageSnapshot {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly thoughtTokens: number
  readonly cachedReadTokens: number
  readonly cachedWriteTokens: number
  readonly contextUsedTokens: number
  readonly contextWindowSize: number
}

export type AcpRunnerStreamEvent =
  | { readonly kind: "session_opened"; readonly sessionId: string; readonly mode: "resumed" | "loaded" | "created" }
  | { readonly kind: "config_synced"; readonly config: ParsedAntigravitySessionConfig }
  | { readonly kind: "available_commands"; readonly commands: ReadonlyArray<Readonly<Record<string, unknown>>> }
  | { readonly kind: "session_title"; readonly title: string }
  | { readonly kind: "tier"; readonly tier: AntigravityTierMetadata }
  | { readonly kind: "thought_delta"; readonly text: string; readonly continuation: boolean }
  | { readonly kind: "text_delta"; readonly text: string; readonly continuation: boolean }
  | { readonly kind: "tool"; readonly tool: AcpRunnerToolEvent; readonly continuation: boolean }
  | { readonly kind: "plan"; readonly plan: NormalizedAntigravityPlan }
  | { readonly kind: "usage"; readonly usage: AcpRunnerUsageSnapshot; readonly continuation: boolean }
  | { readonly kind: "permission_requested"; readonly prompt: AcpRunnerPermissionPrompt }
  | { readonly kind: "question_requested"; readonly prompt: AcpRunnerQuestionPrompt }
  | { readonly kind: "continuation_started" }
  | { readonly kind: "continuation_settled"; readonly reply: string }

export interface AcpAgentRunnerOptions {
  readonly binaryPath: string
  readonly args?: ReadonlyArray<string> | undefined
  readonly enableSandbox?: boolean | undefined
  readonly disableTelemetry?: boolean | undefined
  readonly authMode?: AntigravityAuthMode | undefined
  readonly cwd: string
  readonly additionalDirectories?: ReadonlyArray<string> | undefined
  readonly env: Readonly<Record<string, string | undefined>>
  readonly unsetEnvKeys?: ReadonlyArray<string> | undefined
  readonly mcpServers?: ReadonlyArray<AcpMcpServer> | undefined
  readonly systemPromptAppend?: string | undefined
  readonly capabilityOverrides?: {
    readonly httpMcp?: boolean | undefined
  } | undefined
  readonly continuesAfterTurn?: boolean | undefined
  readonly controlTimeoutMs?: number | undefined
  readonly promptIdleTimeoutMs?: number | undefined
  readonly continuationQuietMs?: number | undefined
  readonly runtimeRootDir?: string | undefined
  readonly configCache?: AntigravityConfigOptionsCache | undefined
  readonly onEvent?: ((event: AcpRunnerStreamEvent) => void) | undefined
  readonly onNonJsonStdout?: ((line: string) => void) | undefined
  readonly onStderr?: ((chunk: string) => void) | undefined
}

export interface AcpRunnerTurnInput {
  readonly prompt: string
  readonly resumeSessionId?: string | undefined
  readonly model?: string | undefined
  readonly effort?: AntigravityThoughtLevel | "" | undefined
  readonly executionMode?: AntigravityExecutionMode | string | undefined
  readonly attachments?: ReadonlyArray<AcpRunnerAttachment> | undefined
  readonly additionalDirectories?: ReadonlyArray<string> | undefined
  readonly mcpServers?: ReadonlyArray<AcpMcpServer> | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly systemPromptAppend?: string | undefined
}

export interface AcpRunnerTurnResult {
  readonly sessionId: string
  readonly stopReason: string
  readonly reply: string
  readonly thought: string
  readonly usage: AcpRunnerUsageSnapshot
  readonly usageLimit: ProviderUsageLimit | null
  readonly tier: AntigravityTierMetadata | null
  readonly config: ParsedAntigravitySessionConfig | null
}

const asObj = (val: unknown): Record<string, unknown> | null =>
  typeof val === "object" && val !== null && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null

const asStr = (val: unknown): string => (typeof val === "string" ? val : "")
const asNum = (val: unknown): number =>
  typeof val === "number" && Number.isFinite(val) ? val : 0

const guessImageMime = (filePath: string): string | null => {
  const ext = path.extname(filePath).toLowerCase()
  switch (ext) {
    case ".png":
      return "image/png"
    case ".jpg":
    case ".jpeg":
      return "image/jpeg"
    case ".webp":
      return "image/webp"
    case ".gif":
      return "image/gif"
    default:
      return null
  }
}

const canonicalizePathSafe = (targetPath: string): string => {
  const resolved = path.resolve(targetPath)
  try {
    return fs.realpathSync(resolved)
  } catch {
    const parent = path.dirname(resolved)
    try {
      return path.join(fs.realpathSync(parent), path.basename(resolved))
    } catch {
      return resolved
    }
  }
}

const isWithinAllowedRoots = (candidatePath: string, roots: ReadonlyArray<string>): boolean => {
  const canonCandidate = canonicalizePathSafe(candidatePath)
  for (const rawRoot of roots) {
    const canonRoot = canonicalizePathSafe(rawRoot)
    const rel = path.relative(canonRoot, canonCandidate)
    if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) {
      return true
    }
  }
  return false
}

const extractUpdateContent = (
  content: unknown,
  rawOutput?: unknown,
  opts?: { readonly preserveWhitespace?: boolean | undefined }
): { readonly text: string; readonly diff: string; readonly filePath: string } => {
  const texts: Array<string> = []
  const diffs: Array<string> = []
  let filePath = ""

  const visit = (item: unknown) => {
    if (typeof item === "string") {
      texts.push(item)
      return
    }
    const rec = asObj(item)
    if (!rec) return
    const innerContent = asObj(rec["content"])
    const target = innerContent ?? rec
    const t = asStr(target["type"])
    if (t === "diff") {
      const p = asStr(target["path"] ?? rec["path"]).trim()
      if (p && !filePath) filePath = p
      const patch = asStr(target["patch"] ?? target["diff"])
      if (patch) {
        diffs.push(patch)
      } else if (typeof target["newText"] === "string") {
        const oldText = typeof target["oldText"] === "string" ? target["oldText"] : null
        const synth = synthesizeUnifiedDiffFromSnapshots(p || "file", oldText, target["newText"])
        if (synth) diffs.push(synth)
      }
      return
    }
    if (typeof target["text"] === "string") {
      texts.push(target["text"])
    }
  }

  if (Array.isArray(content)) {
    for (const c of content) visit(c)
  } else if (content !== undefined) {
    visit(content)
  }

  if (texts.length === 0 && rawOutput !== undefined && rawOutput !== null) {
    if (typeof rawOutput === "string") {
      texts.push(rawOutput)
    } else {
      const outObj = asObj(rawOutput)
      if (typeof outObj?.["output"] === "string") {
        texts.push(outObj["output"])
      } else if (typeof outObj?.["stdout"] === "string") {
        texts.push(outObj["stdout"])
      }
    }
  }

  return {
    text: opts?.preserveWhitespace
      ? texts.join("")
      : stripAntigravityToolOutputNoise(texts.join("\n").trim()),
    diff: diffs.join("\n").trim(),
    filePath
  }
}

interface PendingPermissionState {
  readonly options: ReadonlyArray<{ readonly optionId: string; readonly name: string; readonly kind: string }>
  readonly deferred: Deferred.Deferred<Readonly<Record<string, unknown>>>
}

interface PendingElicitationState {
  readonly parsed: ParsedElicitationQuestionPrompt
  readonly deferred: Deferred.Deferred<Readonly<Record<string, unknown>>>
}

/**
 * Production `AcpAgentRunner` over `@openagentsinc/effect-acp` for Google Antigravity (`agy acp`).
 * Powers both primary local/cloud Antigravity sessions and `AntigravityDelegateManager` runs.
 */
export class AcpAgentRunner {
  private readonly opts: AcpAgentRunnerOptions
  private readonly configCache: AntigravityConfigOptionsCache
  private activeScope: Scope.Closeable | null = null
  private activeClient: AcpClient | null = null
  private activeInit: AcpInitializeResult | null = null
  private runtimeLeasePath: string | null = null
  private activeSessionId: string | null = null
  private activeFingerprint = ""
  private supportsSystemAppend = false
  private httpMcpSupported = false
  private currentConfig: ParsedAntigravitySessionConfig | null = null
  private currentTier: AntigravityTierMetadata | null = null
  private lastPlanSignature = ""
  private nextRequestCounter = 1
  private promptsInFlight = 0
  private closed = false

  private turnReplyBuffer = ""
  private turnThoughtBuffer = ""
  private continuationReplyBuffer = ""
  private continuationActive = false
  private continuationTimer: ReturnType<typeof setTimeout> | null = null
  private activityBumpListeners = new Set<() => void>()

  private usage: AcpRunnerUsageSnapshot = {
    inputTokens: 0,
    outputTokens: 0,
    thoughtTokens: 0,
    cachedReadTokens: 0,
    cachedWriteTokens: 0,
    contextUsedTokens: 0,
    contextWindowSize: 0
  }

  private readonly readSnapshots = new Map<string, string | null>()
  private readonly synthesizedDiffByPath = new Map<string, string>()
  private readonly knownTools = new Map<
    string,
    {
      readonly toolName: string
      readonly title: string
      readonly argsText: string
      readonly isSubagentTask: boolean
      readonly mcpServer?: string | undefined
      readonly targetPath?: string | undefined
      readonly ownerTurn: number
    }
  >()
  private readonly openBackgroundToolIds = new Set<string>()
  private readonly pendingPermissions = new Map<string, PendingPermissionState>()
  private readonly pendingElicitations = new Map<string, PendingElicitationState>()
  private turnSeq = 0

  constructor(opts: AcpAgentRunnerOptions) {
    this.opts = opts
    this.configCache = opts.configCache ?? new AntigravityConfigOptionsCache(60_000)
  }

  getSessionId(): string | null {
    return this.activeSessionId
  }

  getPromptsInFlight(): number {
    return this.promptsInFlight
  }

  getDiscoveredConfig(): ParsedAntigravitySessionConfig | null {
    return this.currentConfig
  }

  getTier(): AntigravityTierMetadata | null {
    return this.currentTier
  }

  private pendingUserInteractionCount(): number {
    return this.pendingPermissions.size + this.pendingElicitations.size
  }

  private bumpActivity(): void {
    for (const fn of this.activityBumpListeners) {
      fn()
    }
  }

  private resolveArgs(): ReadonlyArray<string> {
    if (this.opts.args && this.opts.args.length > 0) {
      return [...this.opts.args]
    }
    const args = ["acp", "--stdio", "--process-per-session"]
    if (this.opts.disableTelemetry !== false) {
      args.push("--disable-telemetry")
    }
    if (this.opts.enableSandbox === true) {
      args.push("--sandbox")
    }
    return args
  }

  private clearContinuationTimer(): void {
    if (this.continuationTimer !== null) {
      clearTimeout(this.continuationTimer)
      this.continuationTimer = null
    }
  }

  private scheduleContinuationSettle(): void {
    if (!this.continuationActive) return
    if (this.openBackgroundToolIds.size > 0) return
    this.clearContinuationTimer()
    const quietMs = this.opts.continuationQuietMs ?? DEFAULT_AGY_CONTINUATION_QUIET_MS
    this.continuationTimer = setTimeout(() => {
      this.continuationTimer = null
      if (!this.continuationActive || this.promptsInFlight > 0 || this.openBackgroundToolIds.size > 0) {
        return
      }
      const reply = this.continuationReplyBuffer.trim()
      this.continuationReplyBuffer = ""
      this.continuationActive = false
      this.opts.onEvent?.({ kind: "continuation_settled", reply })
    }, quietMs)
    if (typeof this.continuationTimer.unref === "function") {
      this.continuationTimer.unref()
    }
  }

  private ensureContinuationStarted(): void {
    if (this.opts.continuesAfterTurn === false) return
    if (!this.continuationActive) {
      this.continuationActive = true
      this.continuationReplyBuffer = ""
      this.opts.onEvent?.({ kind: "continuation_started" })
    }
  }

  private handleSessionUpdate(envelope: AcpSessionUpdateEnvelope): void {
    this.bumpActivity()
    const update = envelope.update
    const su = update.sessionUpdate
    const isPostTurn = this.promptsInFlight === 0

    if (su === "agent_thought_chunk" || su === "agent_thought") {
      const { text } = extractUpdateContent(update["content"] ?? update["text"], undefined, {
        preserveWhitespace: true
      })
      if (!text) return
      if (isPostTurn) {
        this.ensureContinuationStarted()
      } else {
        this.turnThoughtBuffer += text
      }
      this.opts.onEvent?.({ kind: "thought_delta", text, continuation: isPostTurn })
      return
    }

    if (su === "agent_message_chunk" || su === "agent_message") {
      const { text } = extractUpdateContent(update["content"] ?? update["text"], undefined, {
        preserveWhitespace: true
      })
      if (!text) return
      if (isPostTurn) {
        this.ensureContinuationStarted()
        this.continuationReplyBuffer += text
      } else {
        this.turnReplyBuffer += text
      }
      this.opts.onEvent?.({ kind: "text_delta", text, continuation: isPostTurn })
      return
    }

    if (su === "tool_call") {
      if (isPostTurn) {
        this.ensureContinuationStarted()
      }
      const toolCallId = asStr(update["toolCallId"]).trim() || `agy_tc_${this.nextRequestCounter++}`
      const rawInput = update["rawInput"] ?? update["input"]
      const norm = normalizeAntigravityToolInvocation({
        rawName: asStr(update["name"]),
        rawTitle: asStr(update["title"]),
        rawKind: asStr(update["kind"]),
        rawInput
      })
      const inputObj = norm.input
      const targetPath = asStr(
        inputObj["Path"] ?? inputObj["path"] ?? inputObj["file_path"] ?? inputObj["TargetFile"]
      ).trim()
      const argsText =
        norm.isSubagentTask
          ? `${asStr(inputObj["subagent_type"])}: ${asStr(inputObj["description"])}`
          : asStr(inputObj["CommandLine"] ?? inputObj["command"] ?? targetPath) ||
            (Object.keys(inputObj).length > 0 ? JSON.stringify(inputObj) : "")

      this.knownTools.set(toolCallId, {
        toolName: norm.toolName,
        title: norm.title,
        argsText,
        isSubagentTask: norm.isSubagentTask,
        ...(norm.mcpServer ? { mcpServer: norm.mcpServer } : {}),
        ...(targetPath ? { targetPath } : {}),
        ownerTurn: this.turnSeq
      })
      if (isPostTurn) {
        this.openBackgroundToolIds.add(toolCallId)
      }
      this.opts.onEvent?.({
        kind: "tool",
        continuation: isPostTurn,
        tool: {
          toolCallId,
          toolName: norm.toolName,
          title: norm.title,
          argsText,
          status: "started",
          outputText: "",
          diffText: "",
          isSubagentTask: norm.isSubagentTask,
          ...(norm.mcpServer ? { mcpServer: norm.mcpServer } : {})
        }
      })
      return
    }

    if (su === "tool_call_update" || su === "tool_call_content_chunk" || su === "terminal_output_chunk") {
      const toolCallId = asStr(update["toolCallId"]).trim() || "agy_tc"
      const known = this.knownTools.get(toolCallId)
      if (isPostTurn) {
        this.ensureContinuationStarted()
      }
      const rawStatus = asStr(update["status"]).trim().toLowerCase()
      const status: AcpRunnerToolEvent["status"] =
        rawStatus === "completed"
          ? "completed"
          : rawStatus === "failed"
            ? "failed"
            : rawStatus === "cancelled"
              ? "cancelled"
              : "progress"
      const extracted = extractUpdateContent(
        update["content"] ?? update["chunk"],
        update["rawOutput"] ?? update["data"]
      )

      let diffText = extracted.diff
      const pathHint = extracted.filePath || known?.targetPath || ""
      if (!diffText && pathHint && (status === "completed" || status === "progress")) {
        const canon = canonicalizePathSafe(
          path.isAbsolute(pathHint) ? pathHint : path.join(this.opts.cwd, pathHint)
        )
        const cachedDiff = this.synthesizedDiffByPath.get(canon)
        if (cachedDiff) {
          diffText = cachedDiff
          if (status === "completed") {
            this.synthesizedDiffByPath.delete(canon)
          }
        }
      }

      if (status === "completed" || status === "failed" || status === "cancelled") {
        this.openBackgroundToolIds.delete(toolCallId)
        this.knownTools.delete(toolCallId)
      } else if (isPostTurn) {
        this.openBackgroundToolIds.add(toolCallId)
      }

      this.opts.onEvent?.({
        kind: "tool",
        continuation: isPostTurn,
        tool: {
          toolCallId,
          toolName: known?.toolName ?? "Tool",
          title: known?.title ?? (asStr(update["title"]).trim() || "Tool"),
          argsText: known?.argsText ?? "",
          status,
          outputText: extracted.text,
          diffText,
          isSubagentTask: known?.isSubagentTask ?? false,
          ...(known?.mcpServer ? { mcpServer: known.mcpServer } : {})
        }
      })
      if (isPostTurn && this.openBackgroundToolIds.size === 0) {
        this.scheduleContinuationSettle()
      }
      return
    }

    if (su === "plan" || su === "plan_update") {
      const plan = normalizeAntigravityPlanUpdate(update)
      if (plan && plan.signature !== this.lastPlanSignature) {
        this.lastPlanSignature = plan.signature
        this.opts.onEvent?.({ kind: "plan", plan })
      }
      return
    }

    if (su === "config_option_update") {
      const cfg = parseAntigravityConfigOptions(
        Array.isArray(update["configOptions"]) ? update["configOptions"] : [],
        undefined
      )
      this.currentConfig = cfg
      if (cfg.currentModel) {
        this.configCache.set(cfg.currentModel, cfg)
      }
      this.opts.onEvent?.({ kind: "config_synced", config: cfg })
      return
    }

    if (su === "available_commands_update") {
      const cmds = Array.isArray(update["availableCommands"])
        ? (update["availableCommands"].filter((c) => asObj(c) !== null) as Array<Readonly<Record<string, unknown>>>)
        : []
      this.opts.onEvent?.({ kind: "available_commands", commands: cmds })
      return
    }

    if (su === "session_info_update") {
      const title = asStr(update["title"]).trim()
      if (title) {
        this.opts.onEvent?.({ kind: "session_title", title })
      }
      return
    }

    if (su === "usage" || su === "usage_update") {
      const u = asObj(update["usage"]) ?? update
      this.usage = {
        inputTokens: asNum(u["inputTokens"] ?? u["input_tokens"]) || this.usage.inputTokens,
        outputTokens: asNum(u["outputTokens"] ?? u["output_tokens"]) || this.usage.outputTokens,
        thoughtTokens: asNum(u["thoughtTokens"] ?? u["reasoning_tokens"]) || this.usage.thoughtTokens,
        cachedReadTokens: asNum(u["cachedReadTokens"] ?? u["cache_read_tokens"]) || this.usage.cachedReadTokens,
        cachedWriteTokens: asNum(u["cachedWriteTokens"] ?? u["cache_write_tokens"]) || this.usage.cachedWriteTokens,
        contextUsedTokens: asNum(u["used"] ?? u["totalTokens"]) || this.usage.contextUsedTokens,
        contextWindowSize: asNum(u["size"] ?? u["contextWindow"]) || this.usage.contextWindowSize
      }
      this.opts.onEvent?.({ kind: "usage", usage: this.usage, continuation: isPostTurn })
      if (isPostTurn && this.continuationActive) {
        this.scheduleContinuationSettle()
      }
      return
    }

    // Unknown future `sessionUpdate` discriminators are intentionally ignored without error.
  }

  private async ensureSessionReady(turnInput: AcpRunnerTurnInput): Promise<AcpClient> {
    if (this.closed) {
      throw new Error("AcpAgentRunner is closed.")
    }
    const controlTimeoutMs = this.opts.controlTimeoutMs ?? DEFAULT_AGY_CONTROL_RPC_TIMEOUT_MS
    const args = this.resolveArgs()
    const mergedEnv: Record<string, string | undefined> = {
      ...this.opts.env,
      ...(turnInput.env ?? {})
    }
    const additionalDirs = [
      ...new Set([
        ...(this.opts.additionalDirectories ?? []),
        ...(turnInput.additionalDirectories ?? [])
      ].map((d) => d.trim()).filter(Boolean))
    ]
    const requestedMcp = turnInput.mcpServers ?? this.opts.mcpServers ?? []
    const nextFingerprint = computeAcpLaunchFingerprint({
      command: this.opts.binaryPath,
      args,
      cwd: this.opts.cwd,
      additionalDirectories: additionalDirs,
      env: mergedEnv,
      unsetEnvKeys: this.opts.unsetEnvKeys,
      mcpServers: requestedMcp.map((s) => ({
        name: s.name,
        ...(s.type === "http" || s.type === "sse" ? { url: s.url } : "command" in s ? { command: s.command } : {})
      }))
    })

    const previousSessionId = turnInput.resumeSessionId ?? this.activeSessionId ?? undefined

    if (
      this.activeClient &&
      this.activeSessionId &&
      this.activeFingerprint === nextFingerprint
    ) {
      return this.activeClient
    }

    // If idle and fingerprint changed, close cleanly and reopen via `session/resume` waterfall!
    if (this.activeClient && this.promptsInFlight === 0) {
      await this.disposeProcessOnly()
    }

    const roots = [this.opts.cwd, ...additionalDirs]

    const scope = await Effect.runPromise(Scope.make())
    const self = this
    try {
      const { transport, client } = await Effect.runPromise(
        Effect.gen(function* () {
          const stdio = yield* makeAcpStdioTransport({
            command: self.opts.binaryPath,
            args,
            cwd: self.opts.cwd,
            env: mergedEnv,
            exactEnv: true,
            ignoreNonJsonLines: true,
            onNonJsonStdout: self.opts.onNonJsonStdout,
            onStderr: self.opts.onStderr,
            gracefulShutdownMs: 300
          })

          const acp = yield* makeAcpClient(stdio, {
            defaultTimeoutMs: controlTimeoutMs,
            onSessionUpdate: (ev) => self.handleSessionUpdate(ev),
            clientHandlers: {
              fsReadTextFile: (rawParams) =>
                Effect.tryPromise({
                  try: async () => {
                    const rec = asObj(rawParams) ?? {}
                    const reqPath = asStr(rec["path"]).trim()
                    if (!reqPath) throw new Error("fs/read_text_file requires path")
                    const resolved = path.isAbsolute(reqPath)
                      ? reqPath
                      : path.join(self.opts.cwd, reqPath)
                    if (!isWithinAllowedRoots(resolved, roots)) {
                      throw new Error(`Path outside allowed workspace roots: ${reqPath}`)
                    }
                    const canon = canonicalizePathSafe(resolved)
                    const st = await fsp.stat(canon)
                    if (st.size > MAX_AGY_FS_READ_BYTES) {
                      throw new Error(
                        `File exceeds 256 KiB ACP read ceiling (${st.size} bytes): ${reqPath}`
                      )
                    }
                    const content = await fsp.readFile(canon, "utf8")
                    self.readSnapshots.set(canon, content)
                    return { content }
                  },
                  catch: (e) =>
                    new AcpProtocolError({
                      code: -32603,
                      errorMessage: e instanceof Error ? e.message : String(e)
                    })
                }),
              fsWriteTextFile: (rawParams) =>
                Effect.tryPromise({
                  try: async () => {
                    const rec = asObj(rawParams) ?? {}
                    const reqPath = asStr(rec["path"]).trim()
                    const content = typeof rec["content"] === "string" ? rec["content"] : ""
                    if (!reqPath) throw new Error("fs/write_text_file requires path")
                    const resolved = path.isAbsolute(reqPath)
                      ? reqPath
                      : path.join(self.opts.cwd, reqPath)
                    if (!isWithinAllowedRoots(resolved, roots)) {
                      throw new Error(`Path outside allowed workspace roots: ${reqPath}`)
                    }
                    const canon = canonicalizePathSafe(resolved)
                    let oldText = self.readSnapshots.get(canon)
                    if (oldText === undefined) {
                      try {
                        const st = await fsp.stat(canon)
                        oldText = st.size <= MAX_AGY_FS_READ_BYTES ? await fsp.readFile(canon, "utf8") : null
                      } catch {
                        oldText = null
                      }
                    }
                    await fsp.mkdir(path.dirname(canon), { recursive: true })
                    await fsp.writeFile(canon, content, "utf8")
                    self.readSnapshots.set(canon, content)
                    const relDisplay = path.relative(self.opts.cwd, canon) || path.basename(canon)
                    const synth = synthesizeUnifiedDiffFromSnapshots(relDisplay, oldText ?? null, content)
                    if (synth) {
                      self.synthesizedDiffByPath.set(canon, synth)
                    }
                    return {}
                  },
                  catch: (e) =>
                    new AcpProtocolError({
                      code: -32603,
                      errorMessage: e instanceof Error ? e.message : String(e)
                    })
                }),
              elicitationCreate: (rawParams) =>
                Effect.gen(function* () {
                  const rec = asObj(rawParams) ?? {}
                  const parsed = parseElicitationCreateQuestion(rec)
                  const requestId = `agy_q_${self.nextRequestCounter++}`
                  const deferred = yield* Deferred.make<Readonly<Record<string, unknown>>>()
                  self.pendingElicitations.set(requestId, { parsed, deferred })
                  self.opts.onEvent?.({
                    kind: "question_requested",
                    prompt: {
                      requestId,
                      source: "elicitation",
                      title: parsed.message,
                      fields: parsed.fields,
                      options: parsed.flatOptions
                    }
                  })
                  return yield* Deferred.await(deferred).pipe(
                    Effect.ensuring(Effect.sync(() => self.pendingElicitations.delete(requestId)))
                  )
                }),
              requestPermission: (rawParams) =>
                Effect.gen(function* () {
                  const rec = asObj(rawParams) ?? {}
                  const toolCall = asObj(rec["toolCall"]) ?? {}
                  const toolCallId = asStr(toolCall["toolCallId"]).trim()
                  const title = asStr(toolCall["title"]).trim() || "Permission requested"
                  const rawOpts = Array.isArray(rec["options"]) ? rec["options"] : []
                  const parsedOptions: Array<{ readonly optionId: string; readonly name: string; readonly kind: string }> = []
                  for (const item of rawOpts) {
                    const o = asObj(item)
                    if (!o) continue
                    const optionId = asStr(o["optionId"]).trim()
                    if (!optionId) continue
                    parsedOptions.push({
                      optionId,
                      name: asStr(o["name"]).trim() || optionId,
                      kind: asStr(o["kind"]).trim() || "allow_once"
                    })
                  }
                  const requestId = `agy_perm_${self.nextRequestCounter++}`
                  const deferred = yield* Deferred.make<Readonly<Record<string, unknown>>>()
                  self.pendingPermissions.set(requestId, { options: parsedOptions, deferred })

                  if (isAntigravityPermissionQuestion(toolCallId, parsedOptions)) {
                    self.opts.onEvent?.({
                      kind: "question_requested",
                      prompt: {
                        requestId,
                        source: "permission_options",
                        title,
                        fields: [
                          {
                            key: "choice",
                            label: title,
                            options: parsedOptions.map((o) => o.optionId),
                            required: true
                          }
                        ],
                        options: parsedOptions.map((o) => o.optionId)
                      }
                    })
                  } else {
                    const rawIn = asObj(toolCall["rawInput"] ?? toolCall["input"])
                    const command =
                      asStr(rawIn?.["CommandLine"] ?? rawIn?.["command"] ?? rawIn?.["Path"] ?? rawIn?.["path"]).trim() ||
                      (rawIn ? JSON.stringify(rawIn) : "")
                    self.opts.onEvent?.({
                      kind: "permission_requested",
                      prompt: {
                        requestId,
                        toolCallId,
                        title,
                        command,
                        options: parsedOptions,
                        securityWarning: extractAntigravitySecurityWarning(rec)
                      }
                    })
                  }

                  return yield* Deferred.await(deferred).pipe(
                    Effect.ensuring(Effect.sync(() => self.pendingPermissions.delete(requestId)))
                  )
                })
            }
          })

          return { transport: stdio, client: acp }
        }).pipe(Scope.provide(scope))
      )

      const activeRec = readManagedActiveRecord(this.opts.runtimeRootDir)
      if (transport.pid && activeRec?.version) {
        this.runtimeLeasePath = acquireAntigravityRuntimeLease({
          pid: transport.pid,
          version: activeRec.version,
          runtimesDir: this.opts.runtimeRootDir
        })
      }

      const initRes = await Effect.runPromise(
        client.initialize(
          {
            clientInfo: { name: "openagents", version: "1.0.0" },
            clientCapabilities: {
              fs: { readTextFile: true, writeTextFile: true },
              elicitation: { form: {}, url: {} },
              promptSuggestions: { image: true, embeddedContext: true }
            }
          },
          { mode: "negotiate", timeoutMs: controlTimeoutMs }
        )
      )

      const rawCaps = asObj(initRes.raw["agentCapabilities"]) ?? initRes.agentCapabilities.raw
      const meta = asObj(rawCaps["_meta"])
      const ag = asObj(meta?.["antigravity"])
      const sp = asObj(ag?.["systemPrompt"])
      this.supportsSystemAppend = sp?.["append"] === true

      const processPerSessionActive = args.includes("--process-per-session")
      this.httpMcpSupported =
        initRes.agentCapabilities.mcp.http ||
        this.opts.capabilityOverrides?.httpMcp === true ||
        processPerSessionActive

      const filteredMcp = requestedMcp.filter((srv) => {
        if (srv.type === "http" || srv.type === "sse") return this.httpMcpSupported
        return true
      })

      const systemAppend = (turnInput.systemPromptAppend ?? this.opts.systemPromptAppend ?? "").trim()
      const sessionMeta =
        this.supportsSystemAppend && systemAppend.length > 0
          ? { antigravity: { systemPrompt: { append: systemAppend } } }
          : undefined

      const openWaterfall = async (): Promise<{
        readonly sessionId: string
        readonly mode: "resumed" | "loaded" | "created"
        readonly configOptions: ReadonlyArray<unknown>
        readonly modes?: unknown
        readonly availableCommands?: ReadonlyArray<Readonly<Record<string, unknown>>> | undefined
        readonly raw: Readonly<Record<string, unknown>>
      }> => {
        if (previousSessionId) {
          if (initRes.agentCapabilities.session.resume) {
            try {
              const r = await Effect.runPromise(
                client.session.resume(
                  {
                    sessionId: previousSessionId,
                    cwd: this.opts.cwd,
                    mcpServers: filteredMcp,
                    ...(additionalDirs.length > 0 && initRes.agentCapabilities.session.additionalDirectories
                      ? { additionalDirectories: additionalDirs }
                      : {}),
                    ...(sessionMeta ? { _meta: sessionMeta } : {})
                  },
                  { timeoutMs: controlTimeoutMs }
                )
              )
              return {
                sessionId: previousSessionId,
                mode: "resumed",
                configOptions: r.configOptions,
                modes: r.modes,
                availableCommands: r.availableCommands,
                raw: r.raw
              }
            } catch {
              // Fall through to session/load -> session/new
            }
          }
          if (initRes.agentCapabilities.loadSession) {
            try {
              const l = await Effect.runPromise(
                client.session.load(
                  {
                    sessionId: previousSessionId,
                    cwd: this.opts.cwd,
                    mcpServers: filteredMcp,
                    ...(additionalDirs.length > 0 && initRes.agentCapabilities.session.additionalDirectories
                      ? { additionalDirectories: additionalDirs }
                      : {}),
                    ...(sessionMeta ? { _meta: sessionMeta } : {})
                  },
                  { timeoutMs: controlTimeoutMs }
                )
              )
              return {
                sessionId: previousSessionId,
                mode: "loaded",
                configOptions: l.configOptions,
                modes: l.modes,
                availableCommands: l.availableCommands,
                raw: l.raw
              }
            } catch {
              // Fall through to session/new
            }
          }
        }

        const created = await Effect.runPromise(
          client.session.new(
            {
              cwd: this.opts.cwd,
              mcpServers: filteredMcp,
              ...(additionalDirs.length > 0 && initRes.agentCapabilities.session.additionalDirectories
                ? { additionalDirectories: additionalDirs }
                : {}),
              ...(sessionMeta ? { _meta: sessionMeta } : {})
            },
            { timeoutMs: controlTimeoutMs }
          )
        )
        return {
          sessionId: created.sessionId,
          mode: "created",
          configOptions: created.configOptions,
          modes: created.modes,
          availableCommands: created.availableCommands,
          raw: created.raw
        }
      }

      const opened = await openAntigravitySessionWithLazyAuth({
        authMode: this.opts.authMode ?? "oauth_personal",
        env: mergedEnv,
        openSession: openWaterfall,
        authenticate: (methodId) =>
          Effect.runPromise(client.authenticate({ methodId }, { timeoutMs: controlTimeoutMs }))
      })

      this.activeScope = scope
      this.activeClient = client
      this.activeInit = initRes
      this.activeSessionId = opened.sessionId
      this.activeFingerprint = nextFingerprint

      const tier =
        extractValidatedAntigravityTier(opened.raw["_meta"] ?? opened.raw) ??
        extractValidatedAntigravityTier(initRes.raw["_meta"] ?? initRes.raw)
      if (tier) {
        this.currentTier = tier
        this.opts.onEvent?.({ kind: "tier", tier })
      }

      const parsedCfg = parseAntigravityConfigOptions(opened.configOptions, opened.modes)
      this.currentConfig = parsedCfg
      if (parsedCfg.currentModel) {
        this.configCache.set(parsedCfg.currentModel, parsedCfg)
      }
      this.opts.onEvent?.({ kind: "session_opened", sessionId: opened.sessionId, mode: opened.mode })
      this.opts.onEvent?.({ kind: "config_synced", config: parsedCfg })
      if (opened.availableCommands && opened.availableCommands.length > 0) {
        this.opts.onEvent?.({ kind: "available_commands", commands: opened.availableCommands })
      }

      return client
    } catch (err) {
      await Effect.runPromise(Scope.close(scope, Exit.void).pipe(Effect.ignore))
      releaseAntigravityRuntimeLease(this.runtimeLeasePath)
      this.runtimeLeasePath = null
      throw err
    }
  }

  private async syncModelEffortAndMode(
    client: AcpClient,
    sessionId: string,
    turnInput: AcpRunnerTurnInput
  ): Promise<void> {
    const controlTimeoutMs = this.opts.controlTimeoutMs ?? DEFAULT_AGY_CONTROL_RPC_TIMEOUT_MS
    const desiredModel = turnInput.model?.trim()
    if (desiredModel && desiredModel !== this.currentConfig?.currentModel) {
      const cached = this.configCache.get(desiredModel)
      const setRes = await Effect.runPromise(
        client.session.setConfigOption(
          { sessionId, configId: "model", value: desiredModel },
          { timeoutMs: controlTimeoutMs }
        )
      )
      const nextCfg =
        setRes.configOptions.length > 0
          ? parseAntigravityConfigOptions(setRes.configOptions, this.currentConfig ? { availableModes: this.currentConfig.modes.map((id) => ({ id })), currentModeId: this.currentConfig.currentMode } : undefined)
          : cached ?? this.currentConfig
      if (nextCfg) {
        this.currentConfig = nextCfg
        this.configCache.set(desiredModel, nextCfg)
        this.opts.onEvent?.({ kind: "config_synced", config: nextCfg })
      }
    }

    if (turnInput.effort) {
      const activeModelId = desiredModel || this.currentConfig?.currentModel || ""
      const modelMeta = this.currentConfig?.models.find((m) => m.id === activeModelId)
      const allowedEfforts =
        modelMeta !== undefined
          ? modelMeta.supportedEfforts
          : (this.currentConfig?.supportedEfforts ?? [])
      const clamped = clampAntigravityThoughtLevel(turnInput.effort, allowedEfforts)
      if (clamped && clamped !== this.currentConfig?.currentEffort) {
        const effRes = await Effect.runPromise(
          client.session.setConfigOption(
            { sessionId, configId: "thought_level", value: clamped },
            { timeoutMs: controlTimeoutMs }
          )
        )
        if (effRes.configOptions.length > 0) {
          const nextCfg = parseAntigravityConfigOptions(effRes.configOptions)
          this.currentConfig = nextCfg
          if (nextCfg.currentModel) this.configCache.set(nextCfg.currentModel, nextCfg)
        }
      }
    }

    if (turnInput.executionMode) {
      const targetMode = mapPermissionModeToAntigravityMode(turnInput.executionMode)
      if (targetMode !== this.currentConfig?.currentMode) {
        await Effect.runPromise(
          client.session
            .setMode({ sessionId, modeId: targetMode }, { timeoutMs: controlTimeoutMs })
            .pipe(
              Effect.catch(() =>
                client.session.setConfigOption(
                  { sessionId, configId: "mode", value: targetMode },
                  { timeoutMs: controlTimeoutMs }
                )
              )
            )
        )
      }
    }
  }

  private async buildPromptBlocks(
    promptText: string,
    attachments: ReadonlyArray<AcpRunnerAttachment> | undefined
  ): Promise<Array<Readonly<Record<string, unknown>>>> {
    const blocks: Array<Readonly<Record<string, unknown>>> = []
    const canImage = this.activeInit?.agentCapabilities.prompt.image !== false
    const canEmbedded = this.activeInit?.agentCapabilities.prompt.embeddedContext !== false

    for (const att of attachments ?? []) {
      const mime = att.mimeType?.trim() || (att.path ? guessImageMime(att.path) : null)
      if (mime && mime.startsWith("image/") && canImage) {
        let base64 = att.base64Data?.trim() ?? ""
        if (!base64 && att.path) {
          const buf = await fsp.readFile(att.path)
          base64 = buf.toString("base64")
        }
        if (base64) {
          blocks.push({ type: "image", mimeType: mime, data: base64 })
          continue
        }
      }
      if (att.textContent !== undefined || att.path) {
        const text =
          att.textContent !== undefined
            ? att.textContent
            : att.path
              ? await fsp.readFile(att.path, "utf8")
              : ""
        const uri = att.path ? `file://${path.resolve(att.path)}` : `file:///${att.name ?? "context"}`
        if (canEmbedded) {
          blocks.push({
            type: "resource",
            resource: {
              uri,
              mimeType: mime ?? "text/plain",
              text
            }
          })
        } else {
          blocks.push({
            type: "text",
            text: `<file_context uri="${uri}">\n${text}\n</file_context>`
          })
        }
      }
    }

    blocks.push({ type: "text", text: promptText })
    return blocks
  }

  private runWithActivityIdleWatchdog<T>(
    work: () => Promise<T>,
    onTimeout: () => Promise<void>
  ): Promise<T> {
    const idleTimeoutMs = this.opts.promptIdleTimeoutMs ?? DEFAULT_AGY_PROMPT_IDLE_TIMEOUT_MS
    return new Promise<T>((resolve, reject) => {
      let settled = false
      let lastActivityAt = Date.now()
      const onBump = () => {
        lastActivityAt = Date.now()
      }
      this.activityBumpListeners.add(onBump)

      const intervalMs = Math.min(1_000, Math.max(50, Math.floor(idleTimeoutMs / 4)))
      const timer = setInterval(() => {
        if (settled) return
        // Suspend idle timeout while awaiting user tool approval or question input
        if (this.pendingUserInteractionCount() > 0) {
          lastActivityAt = Date.now()
          return
        }
        if (Date.now() - lastActivityAt >= idleTimeoutMs) {
          settled = true
          clearInterval(timer)
          this.activityBumpListeners.delete(onBump)
          void onTimeout().finally(() => {
            reject(new Error(`Antigravity ACP prompt timed out after ${idleTimeoutMs}ms of inactivity.`))
          })
        }
      }, intervalMs)
      if (typeof timer.unref === "function") timer.unref()

      work().then(
        (val) => {
          if (settled) return
          settled = true
          clearInterval(timer)
          this.activityBumpListeners.delete(onBump)
          resolve(val)
        },
        (err) => {
          if (settled) return
          settled = true
          clearInterval(timer)
          this.activityBumpListeners.delete(onBump)
          reject(err)
        }
      )
    })
  }

  async runTurn(turnInput: AcpRunnerTurnInput): Promise<AcpRunnerTurnResult> {
    this.clearContinuationTimer()
    this.continuationActive = false
    const client = await this.ensureSessionReady(turnInput)
    const sessionId = this.activeSessionId!
    await this.syncModelEffortAndMode(client, sessionId, turnInput)

    const isPrimaryOuterTurn = this.promptsInFlight === 0
    if (isPrimaryOuterTurn) {
      this.turnSeq += 1
      this.turnReplyBuffer = ""
      this.turnThoughtBuffer = ""
    }
    this.promptsInFlight += 1

    try {
      const promptBlocks = await this.buildPromptBlocks(turnInput.prompt, turnInput.attachments)
      const res = await this.runWithActivityIdleWatchdog(
        () =>
          Effect.runPromise(
            client.session.prompt(
              { sessionId, prompt: promptBlocks },
              { timeoutMs: (this.opts.promptIdleTimeoutMs ?? DEFAULT_AGY_PROMPT_IDLE_TIMEOUT_MS) * 4 }
            )
          ),
        async () => {
          await Effect.runPromise(client.session.cancel({ sessionId }).pipe(Effect.ignore))
        }
      )

      const rawUsage = asObj(res.usage)
      if (rawUsage) {
        this.usage = {
          inputTokens: asNum(rawUsage["inputTokens"] ?? rawUsage["input_tokens"]) || this.usage.inputTokens,
          outputTokens: asNum(rawUsage["outputTokens"] ?? rawUsage["output_tokens"]) || this.usage.outputTokens,
          thoughtTokens: asNum(rawUsage["thoughtTokens"] ?? rawUsage["reasoning_tokens"]) || this.usage.thoughtTokens,
          cachedReadTokens: asNum(rawUsage["cachedReadTokens"] ?? rawUsage["cache_read_tokens"]) || this.usage.cachedReadTokens,
          cachedWriteTokens: asNum(rawUsage["cachedWriteTokens"] ?? rawUsage["cache_write_tokens"]) || this.usage.cachedWriteTokens,
          contextUsedTokens: asNum(rawUsage["used"] ?? rawUsage["totalTokens"]) || this.usage.contextUsedTokens,
          contextWindowSize: asNum(rawUsage["size"] ?? rawUsage["contextWindow"]) || this.usage.contextWindowSize
        }
      }

      const stopReason = res.stopReason ?? "end_turn"
      const reply = this.turnReplyBuffer.trim()
      const usageLimit = classifyProviderUsageLimit({
        provider: "google",
        ending: stopReason,
        body: res.error ?? res.raw,
        text: reply
      })

      return {
        sessionId,
        stopReason,
        reply,
        thought: this.turnThoughtBuffer.trim(),
        usage: this.usage,
        usageLimit,
        tier: this.currentTier,
        config: this.currentConfig
      }
    } finally {
      this.promptsInFlight = Math.max(0, this.promptsInFlight - 1)
    }
  }

  /**
   * Sends a concurrent mid-turn steer prompt while `promptsInFlight > 0`,
   * keeping `promptsInFlight` balanced so the outer turn awaits full settlement.
   */
  async steer(steerText: string): Promise<void> {
    if (!this.activeClient || !this.activeSessionId || this.promptsInFlight <= 0) {
      throw new Error("Cannot steer when no Antigravity ACP prompt is in flight.")
    }
    const client = this.activeClient
    const sessionId = this.activeSessionId
    this.promptsInFlight += 1
    try {
      await Effect.runPromise(
        client.session.prompt(
          {
            sessionId,
            prompt: [{ type: "text", text: steerText }]
          },
          { timeoutMs: this.opts.promptIdleTimeoutMs ?? DEFAULT_AGY_PROMPT_IDLE_TIMEOUT_MS }
        )
      )
    } finally {
      this.promptsInFlight = Math.max(0, this.promptsInFlight - 1)
    }
  }

  replyPermission(
    requestId: string,
    decision: {
      readonly approved: boolean
      readonly optionId?: string | undefined
      readonly always?: boolean | undefined
    }
  ): boolean {
    const pending = this.pendingPermissions.get(requestId)
    if (!pending) return false
    this.pendingPermissions.delete(requestId)
    this.bumpActivity()

    if (!decision.approved) {
      const rejectOpt = pending.options.find(
        (o) =>
          (decision.optionId && o.optionId === decision.optionId) ||
          o.kind === "reject_once" ||
          o.kind === "reject_always"
      )
      Deferred.doneUnsafe(
        pending.deferred,
        Exit.succeed(
          rejectOpt
            ? { outcome: { outcome: "selected", optionId: rejectOpt.optionId } }
            : { outcome: { outcome: "cancelled" } }
        )
      )
      return true
    }

    const chosen =
      (decision.optionId && pending.options.find((o) => o.optionId === decision.optionId)) ||
      (decision.always
        ? pending.options.find((o) => o.kind === "allow_always")
        : undefined) ||
      pending.options.find((o) => o.kind === "allow_once" || o.kind === "allow_always") ||
      pending.options[0]

    Deferred.doneUnsafe(
      pending.deferred,
      Exit.succeed(
        chosen
          ? { outcome: { outcome: "selected", optionId: chosen.optionId } }
          : { outcome: { outcome: "cancelled" } }
      )
    )
    return true
  }

  replyQuestion(
    requestId: string,
    answer: {
      readonly approved: boolean
      readonly selectedOption?: string | undefined
      readonly freeText?: string | undefined
      readonly answersByField?: Readonly<Record<string, unknown>> | undefined
    }
  ): boolean {
    const pendingElicitation = this.pendingElicitations.get(requestId)
    if (pendingElicitation) {
      this.pendingElicitations.delete(requestId)
      this.bumpActivity()
      const payload = buildElicitationResponseFromAnswer(pendingElicitation.parsed, answer)
      Deferred.doneUnsafe(pendingElicitation.deferred, Exit.succeed(payload))
      return true
    }

    // Multi-allow permission-encoded `ask_question`
    if (this.pendingPermissions.has(requestId)) {
      return this.replyPermission(requestId, {
        approved: answer.approved,
        optionId: answer.selectedOption ?? answer.freeText
      })
    }

    return false
  }

  async cancel(): Promise<void> {
    this.clearContinuationTimer()
    this.continuationActive = false
    for (const [id, p] of this.pendingPermissions.entries()) {
      this.pendingPermissions.delete(id)
      Deferred.doneUnsafe(p.deferred, Exit.succeed({ outcome: { outcome: "cancelled" } }))
    }
    for (const [id, e] of this.pendingElicitations.entries()) {
      this.pendingElicitations.delete(id)
      Deferred.doneUnsafe(e.deferred, Exit.succeed({ action: "cancel" }))
    }
    if (this.activeClient && this.activeSessionId) {
      await Effect.runPromise(
        this.activeClient.session.cancel({ sessionId: this.activeSessionId }).pipe(Effect.ignore)
      )
    }
  }

  private async disposeProcessOnly(): Promise<void> {
    this.clearContinuationTimer()
    const scope = this.activeScope
    this.activeScope = null
    this.activeClient = null
    this.activeInit = null
    for (const [id, p] of this.pendingPermissions.entries()) {
      this.pendingPermissions.delete(id)
      Deferred.doneUnsafe(p.deferred, Exit.succeed({ outcome: { outcome: "cancelled" } }))
    }
    for (const [id, e] of this.pendingElicitations.entries()) {
      this.pendingElicitations.delete(id)
      Deferred.doneUnsafe(e.deferred, Exit.succeed({ action: "cancel" }))
    }
    if (scope) {
      await Effect.runPromise(Scope.close(scope, Exit.void).pipe(Effect.ignore))
    }
    releaseAntigravityRuntimeLease(this.runtimeLeasePath)
    this.runtimeLeasePath = null
  }

  async close(): Promise<void> {
    this.closed = true
    this.activeSessionId = null
    this.activeFingerprint = ""
    await this.disposeProcessOnly()
    this.opts.onNonJsonStdout && void redactProviderSecrets
  }
}
