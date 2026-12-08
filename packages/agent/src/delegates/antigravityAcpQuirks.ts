// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 Antigravity ACP protocol quirks, confinement, and client handlers #14416).
import fs from "node:fs"
import fsp from "node:fs/promises"
import path from "node:path"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as ManagedRuntime from "effect/ManagedRuntime"
import {
  AcpProtocolError,
  type AcpClient,
  type AcpClientRequestHandlers,
  type AcpInitializeResult,
  type AcpMcpServer
} from "@openagentsinc/effect-acp"
import {
  AntigravityConfigOptionsCache,
  extractAntigravitySecurityWarning,
  isAntigravityPermissionQuestion,
  normalizeAcpModelSelection,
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
import {
  MAX_ACP_TOOL_TERMINAL_BYTES,
  type AntigravityAuthMode,
  type AntigravityExecutionMode,
  type AntigravityTierMetadata
} from "./antigravityDelegateTypes.ts"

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
  readonly exitCode?: number | undefined
  readonly childSessionId?: string | undefined
  readonly executedModel?: string | undefined
  readonly revived?: boolean | undefined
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

export interface PendingPermissionState {
  readonly options: ReadonlyArray<{ readonly optionId: string; readonly name: string; readonly kind: string }>
  readonly deferred: Deferred.Deferred<Readonly<Record<string, unknown>>>
}

export interface PendingElicitationState {
  readonly parsed: ParsedElicitationQuestionPrompt
  readonly deferred: Deferred.Deferred<Readonly<Record<string, unknown>>>
}

export interface KnownAcpToolState {
  readonly toolName: string
  readonly title: string
  readonly argsText: string
  readonly rawKind: string
  readonly isSubagentTask: boolean
  readonly isUpdateSteps: boolean
  readonly mcpServer?: string | undefined
  readonly targetPath?: string | undefined
  readonly childSessionId?: string | undefined
  readonly executedModel?: string | undefined
  readonly revived?: boolean | undefined
  readonly ownerTurn: number
}

export const asAcpObj = (val: unknown): Record<string, unknown> | null =>
  typeof val === "object" && val !== null && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null

export const asAcpStr = (val: unknown): string => (typeof val === "string" ? val : "")
export const asAcpNum = (val: unknown): number =>
  typeof val === "number" && Number.isFinite(val) ? val : 0

export const guessAcpImageMime = (filePath: string): string | null => {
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

/**
 * Caps in-memory per-tool terminal output at `maxBytes` (`1.25 MiB` default, `#49863`, `#49409`),
 * preserving both the head and tail around a truncation marker without splitting UTF-8 characters.
 */
export const capTerminalOutputHeadTail = (
  text: string,
  maxBytes: number = MAX_ACP_TOOL_TERMINAL_BYTES
): string => {
  if (!text || maxBytes <= 0) return ""
  const buf = Buffer.from(text, "utf8")
  if (buf.byteLength <= maxBytes) return text

  const omittedEstimate = buf.byteLength - maxBytes + 64
  const markerTemplate = `\n...[truncated ${omittedEstimate} bytes]...\n`
  const markerReserve = Buffer.byteLength(markerTemplate, "utf8") + 16
  if (maxBytes <= markerReserve) {
    return buf.subarray(0, maxBytes).toString("utf8").replace(/\uFFFD/g, "")
  }

  const budget = maxBytes - markerReserve
  const headBudget = Math.floor(budget / 2)
  const tailBudget = budget - headBudget

  let headEnd = headBudget
  while (headEnd > 0 && (buf[headEnd]! & 0xc0) === 0x80) {
    headEnd -= 1
  }
  let tailStart = buf.byteLength - tailBudget
  while (tailStart < buf.byteLength && (buf[tailStart]! & 0xc0) === 0x80) {
    tailStart += 1
  }

  const headStr = buf.subarray(0, headEnd).toString("utf8")
  const tailStr = buf.subarray(tailStart).toString("utf8")
  const omittedBytes = buf.byteLength - headEnd - (buf.byteLength - tailStart)
  return `${headStr}\n...[truncated ${omittedBytes} bytes]...\n${tailStr}`
}

/**
 * Extracts the latest `PLANNER_RESPONSE` executed model ID from an Antigravity child
 * subagent `transcript.jsonl` file when present on disk (`#48952`).
 */
export const extractAntigravityTranscriptExecutedModel = (
  transcriptJsonl: string
): string | undefined => {
  if (!transcriptJsonl) return undefined
  let latestModel: string | undefined
  for (const rawLine of transcriptJsonl.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || !line.includes("PLANNER_RESPONSE")) continue
    try {
      const parsed = asAcpObj(JSON.parse(line))
      if (!parsed) continue
      const step = asAcpObj(parsed["step"]) ?? parsed
      const stepType = asAcpStr(step["type"] ?? parsed["type"]).trim()
      if (stepType !== "PLANNER_RESPONSE") continue
      const planner = asAcpObj(step["plannerResponse"]) ?? step
      const model = asAcpStr(
        planner["model"] ?? planner["executedModel"] ?? step["model"] ?? parsed["model"]
      ).trim()
      if (model) latestModel = model
    } catch {
      // ignore partial/malformed jsonl line
    }
  }
  return latestModel
}

export const resolveSubagentExecutedModelFromDisk = (
  geminiHome: string | undefined,
  childConversationId: string | undefined,
  fallbackModel?: string | undefined
): string | undefined => {
  const cleanHome = (geminiHome ?? "").trim()
  if (childConversationId && cleanHome) {
    const candidates = [
      path.join(
        cleanHome,
        "antigravity-acp",
        "brain",
        childConversationId,
        ".system_generated",
        "logs",
        "transcript.jsonl"
      ),
      path.join(
        cleanHome,
        "brain",
        childConversationId,
        ".system_generated",
        "logs",
        "transcript.jsonl"
      )
    ]
    for (const transcriptPath of candidates) {
      try {
        if (!fs.existsSync(transcriptPath)) continue
        const st = fs.statSync(transcriptPath)
        if (!st.isFile() || st.size > 1024 * 1024) continue
        const content = fs.readFileSync(transcriptPath, "utf8")
        const model = extractAntigravityTranscriptExecutedModel(content)
        if (model) return model
      } catch {
        // ignore best-effort transcript read
      }
    }
  }
  return normalizeAcpModelSelection(fallbackModel)
}

export const canonicalizePathSafe = (targetPath: string): string => {
  const resolved = path.resolve(targetPath)
  const missingSegments: Array<string> = []
  let cursor = resolved

  for (let depth = 0; depth < 64; depth += 1) {
    try {
      const lstat = fs.lstatSync(cursor)
      if (lstat.isSymbolicLink()) {
        const realTarget = fs.realpathSync(cursor)
        return missingSegments.length === 0
          ? realTarget
          : path.join(realTarget, ...missingSegments.reverse())
      }
      const realExisting = fs.realpathSync(cursor)
      return missingSegments.length === 0
        ? realExisting
        : path.join(realExisting, ...missingSegments.reverse())
    } catch {
      const parent = path.dirname(cursor)
      if (parent === cursor) break
      missingSegments.push(path.basename(cursor))
      cursor = parent
    }
  }
  return resolved
}

export const isWithinAllowedWorkspaceRoots = (
  candidatePath: string,
  roots: ReadonlyArray<string>
): boolean => {
  if (!candidatePath.trim()) return false
  const canonCandidate = canonicalizePathSafe(candidatePath)
  for (const rawRoot of roots) {
    if (!rawRoot || !rawRoot.trim()) continue
    const canonRoot = canonicalizePathSafe(rawRoot)
    const rel = path.relative(canonRoot, canonCandidate)
    // Allow filenames starting with `..` (e.g. `..foo`, `..env`) that are NOT `..` parent traversal (#48738)
    if (
      rel === "" ||
      (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
    ) {
      return true
    }
  }
  return false
}

export const isTransientAntigravity404SessionError = (err: unknown): boolean => {
  if (!err) return false
  if (typeof err === "object" && "code" in err && (err as { code?: unknown }).code === -32002) {
    return true
  }
  const msg = err instanceof Error ? err.message : String(err)
  if (/authentication|unauthorized|api[\s_-]*key|-32000/i.test(msg)) return false
  return (
    /\b(?:http\s*404|status\s*[:=]?\s*404|404\s+not\s+found)\b/i.test(msg) ||
    /\b(?:session|conversation|resource)\s+not\s+found\b/i.test(msg) ||
    /\bfailed\s+to\s+(?:read|find|load|resume)\s+session\b/i.test(msg)
  )
}

const AGY_NONZERO_EXIT_RE = /(?:^|\r?\n)Command exited with code (-?\d+)\./

export const detectToolFailureAndExitCode = (params: {
  readonly rawStatus: string
  readonly toolName: string
  readonly rawKind: string
  readonly rawOutput: unknown
  readonly rawMeta: unknown
  readonly rawText: string
}): {
  readonly failed: boolean
  readonly exitCode?: number | undefined
  readonly errorMessage?: string | undefined
} => {
  const outObj = asAcpObj(params.rawOutput)
  const metaObj = asAcpObj(params.rawMeta)
  const agyMeta = asAcpObj(metaObj?.["antigravity"]) ?? asAcpObj(metaObj?.["agy"])

  let exitCode: number | undefined
  const rawExit =
    outObj?.["exitCode"] ??
    outObj?.["exit_code"] ??
    agyMeta?.["exitCode"] ??
    agyMeta?.["exit_code"]
  if (typeof rawExit === "number" && Number.isFinite(rawExit)) {
    exitCode = Math.trunc(rawExit)
  } else {
    const exitMatch = AGY_NONZERO_EXIT_RE.exec(params.rawText)
    if (exitMatch?.[1]) {
      const parsed = Number.parseInt(exitMatch[1], 10)
      if (Number.isFinite(parsed)) exitCode = parsed
    }
  }

  if (exitCode !== undefined && exitCode !== 0) {
    return { failed: true, exitCode }
  }

  const lowerTool = params.toolName.toLowerCase()
  const lowerKind = params.rawKind.toLowerCase()
  const isEditTool =
    lowerKind === "edit" ||
    lowerTool === "edit_file" ||
    lowerTool === "write_file" ||
    lowerTool === "edit" ||
    lowerTool === "write"

  const explicitErrStr =
    typeof outObj?.["error"] === "string" && outObj["error"].trim().length > 0
      ? outObj["error"].trim()
      : undefined
  const isExplicitErr = outObj?.["isError"] === true || explicitErrStr !== undefined

  if (isExplicitErr) {
    return {
      failed: true,
      ...(exitCode !== undefined ? { exitCode } : {}),
      ...(explicitErrStr ? { errorMessage: explicitErrStr } : {})
    }
  }

  if (
    isEditTool &&
    (/\bEncountered error in tool execution:/i.test(params.rawText) ||
      /\btarget content not found in the file\b/i.test(params.rawText) ||
      /\bFailed to (?:edit|write) file\b/i.test(params.rawText))
  ) {
    return {
      failed: true,
      ...(exitCode !== undefined ? { exitCode } : {}),
      errorMessage: params.rawText.trim()
    }
  }

  return {
    failed: params.rawStatus === "failed",
    ...(exitCode !== undefined ? { exitCode } : {})
  }
}

export const extractUpdateContent = (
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
    const rec = asAcpObj(item)
    if (!rec) return
    const innerContent = asAcpObj(rec["content"])
    const target = innerContent ?? rec
    const t = asAcpStr(target["type"])
    if (t === "diff") {
      const p = asAcpStr(target["path"] ?? rec["path"]).trim()
      if (p && !filePath) filePath = p
      const patch = asAcpStr(target["patch"] ?? target["diff"])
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
      const outObj = asAcpObj(rawOutput)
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

export const buildAcpPromptBlocks = async (
  promptText: string,
  attachments: ReadonlyArray<AcpRunnerAttachment> | undefined,
  activeInit: AcpInitializeResult | null
): Promise<Array<Readonly<Record<string, unknown>>>> => {
  const blocks: Array<Readonly<Record<string, unknown>>> = []
  const canImage = activeInit?.agentCapabilities.prompt.image !== false
  const canEmbedded = activeInit?.agentCapabilities.prompt.embeddedContext !== false

  for (const att of attachments ?? []) {
    const mime = att.mimeType?.trim() || (att.path ? guessAcpImageMime(att.path) : null)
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

const quirksRuntime = ManagedRuntime.make(Layer.empty)

/**
 * Discovers per-model effort levels when the default model advertises none (`#48039`).
 */
export const discoverEffortsWhenDefaultHasNoneEffect = (params: {
  readonly client: AcpClient
  readonly sessionId: string
  readonly parsedCfg: ParsedAntigravitySessionConfig
  readonly modesRaw: unknown
  readonly configCache: AntigravityConfigOptionsCache
  readonly controlTimeoutMs: number
}): Effect.Effect<ParsedAntigravitySessionConfig> =>
  Effect.gen(function* () {
    const { client, sessionId, parsedCfg, modesRaw, configCache, controlTimeoutMs } = params
    if (parsedCfg.supportedEfforts.length > 0 || parsedCfg.models.length === 0) {
      return parsedCfg
    }
    const initialModel = parsedCfg.currentModel
    const candidateAlternates = parsedCfg.models.filter(
      (m) => m.id !== initialModel && !/\borchestrator\b/i.test(m.id) && !/\borchestrator\b/i.test(m.label)
    )
    if (candidateAlternates.length === 0) return parsedCfg

    const effortsByModel = new Map<string, ReadonlyArray<AntigravityThoughtLevel>>()
    for (const alt of candidateAlternates) {
      const cachedAlt = configCache.get(alt.id)
      if (cachedAlt && cachedAlt.supportedEfforts.length > 0) {
        effortsByModel.set(alt.id, cachedAlt.supportedEfforts)
        continue
      }
      const probed = yield* client.session
        .setConfigOption(
          { sessionId, configId: "model", value: alt.id },
          { timeoutMs: controlTimeoutMs }
        )
        .pipe(Effect.option)
      if (probed._tag === "Some" && probed.value.configOptions.length > 0) {
        const altCfg = parseAntigravityConfigOptions(probed.value.configOptions, modesRaw)
        configCache.set(alt.id, altCfg)
        effortsByModel.set(alt.id, altCfg.supportedEfforts)
      }
    }
    if (initialModel) {
      yield* client.session
        .setConfigOption(
          { sessionId, configId: "model", value: initialModel },
          { timeoutMs: controlTimeoutMs }
        )
        .pipe(Effect.ignore)
    }
    if (effortsByModel.size === 0) return parsedCfg

    const mergedEfforts: Array<AntigravityThoughtLevel> = []
    for (const list of effortsByModel.values()) {
      for (const eff of list) {
        if (!mergedEfforts.includes(eff)) mergedEfforts.push(eff)
      }
    }
    return {
      ...parsedCfg,
      models: parsedCfg.models.map((m) => {
        const discovered = effortsByModel.get(m.id)
        return discovered ? { ...m, supportedEfforts: discovered } : m
      }),
      supportedEfforts:
        initialModel && effortsByModel.has(initialModel)
          ? (effortsByModel.get(initialModel) ?? [])
          : parsedCfg.supportedEfforts.length > 0
            ? parsedCfg.supportedEfforts
            : mergedEfforts
    }
  })

export const discoverEffortsWhenDefaultHasNone = (params: {
  readonly client: AcpClient
  readonly sessionId: string
  readonly parsedCfg: ParsedAntigravitySessionConfig
  readonly modesRaw: unknown
  readonly configCache: AntigravityConfigOptionsCache
  readonly controlTimeoutMs: number
}): Promise<ParsedAntigravitySessionConfig> =>
  quirksRuntime.runPromise(discoverEffortsWhenDefaultHasNoneEffect(params))

export const createAcpRunnerClientHandlers = (ctx: {
  readonly cwd: string
  readonly roots: ReadonlyArray<string>
  readonly readSnapshots: Map<string, string | null>
  readonly synthesizedDiffByPath: Map<string, string>
  readonly pendingMcpInitConnections: Set<string>
  readonly pendingPermissions: Map<string, PendingPermissionState>
  readonly pendingElicitations: Map<string, PendingElicitationState>
  readonly nextId: () => number
  readonly onEvent?: ((event: AcpRunnerStreamEvent) => void) | undefined
}): AcpClientRequestHandlers => ({
  fsReadTextFile: (rawParams) =>
    Effect.tryPromise({
      try: async () => {
        const rec = asAcpObj(rawParams) ?? {}
        const reqPath = asAcpStr(rec["path"]).trim()
        if (!reqPath) throw new Error("fs/read_text_file requires path")
        if (!ctx.cwd.trim()) {
          throw new Error("fs/read_text_file requires non-empty session cwd")
        }
        const resolved = path.isAbsolute(reqPath) ? reqPath : path.resolve(ctx.cwd, reqPath)
        if (!isWithinAllowedWorkspaceRoots(resolved, ctx.roots)) {
          throw new Error(`Path outside allowed workspace roots: ${reqPath}`)
        }
        const canon = canonicalizePathSafe(resolved)
        const st = await fsp.stat(canon)
        if (st.size > MAX_AGY_FS_READ_BYTES) {
          throw new Error(`File exceeds 256 KiB ACP read ceiling (${st.size} bytes): ${reqPath}`)
        }
        const rawBuf = await fsp.readFile(canon)
        if (rawBuf.includes(0)) {
          throw new Error(`Binary file cannot be read via fs/read_text_file: ${reqPath}`)
        }
        const fullText = rawBuf.toString("utf8")
        const rawLine =
          typeof rec["line"] === "number" && Number.isFinite(rec["line"])
            ? Math.floor(rec["line"])
            : undefined
        const rawLimit =
          typeof rec["limit"] === "number" && Number.isFinite(rec["limit"])
            ? Math.floor(rec["limit"])
            : undefined
        if (rawLine === undefined && rawLimit === undefined) {
          ctx.readSnapshots.set(canon, fullText)
          return { content: fullText }
        }
        const lines = fullText.split("\n")
        const startIdx = rawLine !== undefined && rawLine > 1 ? rawLine - 1 : 0
        const endIdx = rawLimit !== undefined && rawLimit >= 0 ? startIdx + rawLimit : lines.length
        return { content: lines.slice(startIdx, endIdx).join("\n") }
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
        const rec = asAcpObj(rawParams) ?? {}
        const reqPath = asAcpStr(rec["path"]).trim()
        const content = typeof rec["content"] === "string" ? rec["content"] : ""
        if (!reqPath) throw new Error("fs/write_text_file requires path")
        if (!ctx.cwd.trim()) {
          throw new Error("fs/write_text_file requires non-empty session cwd")
        }
        const resolved = path.isAbsolute(reqPath) ? reqPath : path.resolve(ctx.cwd, reqPath)
        if (!isWithinAllowedWorkspaceRoots(resolved, ctx.roots)) {
          throw new Error(`Path outside allowed workspace roots: ${reqPath}`)
        }
        const canon = canonicalizePathSafe(resolved)
        let oldText = ctx.readSnapshots.get(canon)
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
        ctx.readSnapshots.set(canon, content)
        const relDisplay = path.relative(ctx.cwd, canon) || path.basename(canon)
        const synth = synthesizeUnifiedDiffFromSnapshots(relDisplay, oldText ?? null, content)
        if (synth) {
          ctx.synthesizedDiffByPath.set(canon, synth)
        }
        return {}
      },
      catch: (e) =>
        new AcpProtocolError({
          code: -32603,
          errorMessage: e instanceof Error ? e.message : String(e)
        })
    }),
  mcpMessage: (rawParams) =>
    Effect.sync(() => {
      const rec = asAcpObj(rawParams) ?? {}
      const connId = asAcpStr(rec["connectionId"]).trim()
      const innerMsg = asAcpObj(rec["message"]) ?? rec
      const innerMethod = asAcpStr(innerMsg["method"]).trim()
      if (connId) {
        if (innerMethod === "initialize") {
          ctx.pendingMcpInitConnections.add(connId)
        } else if (innerMethod === "notifications/initialized" || innerMethod === "initialized") {
          ctx.pendingMcpInitConnections.delete(connId)
        }
      }
      return {}
    }),
  custom: {
    "mcp/connect": (rawParams) =>
      Effect.sync(() => {
        const rec = asAcpObj(rawParams) ?? {}
        const connId = asAcpStr(rec["connectionId"]).trim() || `agy_mcp_${ctx.nextId()}`
        ctx.pendingMcpInitConnections.add(connId)
        return { connectionId: connId }
      }),
    "mcp/disconnect": (rawParams) =>
      Effect.sync(() => {
        const rec = asAcpObj(rawParams) ?? {}
        const connId = asAcpStr(rec["connectionId"]).trim()
        if (connId) ctx.pendingMcpInitConnections.delete(connId)
        return {}
      })
  },
  elicitationCreate: (rawParams) =>
    Effect.gen(function* () {
      const rec = asAcpObj(rawParams) ?? {}
      const parsed = parseElicitationCreateQuestion(rec)
      const requestId = `agy_q_${ctx.nextId()}`
      const deferred = yield* Deferred.make<Readonly<Record<string, unknown>>>()
      ctx.pendingElicitations.set(requestId, { parsed, deferred })
      ctx.onEvent?.({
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
        Effect.ensuring(Effect.sync(() => ctx.pendingElicitations.delete(requestId)))
      )
    }),
  requestPermission: (rawParams) =>
    Effect.gen(function* () {
      const rec = asAcpObj(rawParams) ?? {}
      const toolCall = asAcpObj(rec["toolCall"]) ?? {}
      const toolCallId = asAcpStr(toolCall["toolCallId"]).trim()
      const title = asAcpStr(toolCall["title"]).trim() || "Permission requested"
      const rawOpts = Array.isArray(rec["options"]) ? rec["options"] : []
      const parsedOptions: Array<{ readonly optionId: string; readonly name: string; readonly kind: string }> = []
      for (const item of rawOpts) {
        const o = asAcpObj(item)
        if (!o) continue
        const optionId = asAcpStr(o["optionId"]).trim()
        if (!optionId) continue
        parsedOptions.push({
          optionId,
          name: asAcpStr(o["name"]).trim() || optionId,
          kind: asAcpStr(o["kind"]).trim() || "allow_once"
        })
      }
      const requestId = `agy_perm_${ctx.nextId()}`
      const deferred = yield* Deferred.make<Readonly<Record<string, unknown>>>()
      ctx.pendingPermissions.set(requestId, { options: parsedOptions, deferred })

      if (isAntigravityPermissionQuestion(toolCallId, parsedOptions)) {
        ctx.onEvent?.({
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
        const rawIn = asAcpObj(toolCall["rawInput"] ?? toolCall["input"])
        const command =
          asAcpStr(rawIn?.["CommandLine"] ?? rawIn?.["command"] ?? rawIn?.["Path"] ?? rawIn?.["path"]).trim() ||
          (rawIn ? JSON.stringify(rawIn) : "")
        ctx.onEvent?.({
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
        Effect.ensuring(Effect.sync(() => ctx.pendingPermissions.delete(requestId)))
      )
    })
})
