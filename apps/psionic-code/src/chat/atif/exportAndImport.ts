/**
 * ATIF v2.0 validation, owner-only file export, lossless v1->v2 path upgrade, and `/resume` import.
 */
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  parseAndValidateAtif,
  redactAtifContent,
  type ParsedAtifTrace
} from "@openagentsinc/shared/atif-traces.ts"
import {
  ATIF_EXT_PSIONIC_CODE,
  detectAtifFormat,
  downgradeV2RecordsToV1Document,
  upgradeAnyAtifToV2Jsonl,
  type AtifContentPart,
  type AtifOutputContentPart,
  type AtifTrajectoryRecord
} from "@openagentsinc/shared/atif-v2.ts"
import { makeSessionId, makeToolCallId } from "../../contracts/ids.ts"
import type { ChatMessage } from "../provider.ts"
import type { SubagentRecord } from "../subagent.ts"
import {
  exportConversationMarkdown,
  type RestoredSessionTurn,
  type RestoredToolCall
} from "../transcript.ts"
import {
  ATIF_SCHEMA_VERSION,
  detectGitBranch,
  formatUtcStamp,
  inferExportFormatFromPath,
  resolveExportsDir,
  resolveShouldRedactSecrets,
  sanitizeIdFragment,
  type AtifV2DocumentBundle,
  type ExportFormat,
  type ExportSessionOptions,
  type ExportedSessionResult,
  type ImportedAtifSession,
  type UpgradeAtifResult
} from "./typesAndArgs.ts"
import {
  extractActionRawArguments,
  extractAtifRawArgumentsMap,
  extractAtifSemanticEdges,
  extractAtifStepSemanticMetadata
} from "./semanticAndSecurityMetadata.ts"
import {
  buildAtifDocument,
  buildAtifEventStreamJsonl,
  buildSubagentAtifDocument
} from "./documentBuilder.ts"

function expandHomePath(rawPath: string, homeDir: string): string {
  if (rawPath === "~") return homeDir
  if (rawPath.startsWith("~/")) return path.join(homeDir, rawPath.slice(2))
  return rawPath
}

function resolveDefaultExportPath(options: {
  readonly sessionId: string
  readonly format: ExportFormat
  readonly homeDir: string
  readonly exportedAt: Date
}): string {
  const dir = resolveExportsDir(options.homeDir)
  const ext =
    options.format === "events"
      ? ".atif-e.jsonl"
      : options.format === "markdown"
        ? ".md"
        : options.format === "atif-v1"
          ? ".atif.json"
          : ".atif.jsonl"
  const stem = `psionic-code-${formatUtcStamp(options.exportedAt)}-${sanitizeIdFragment(options.sessionId)}`
  for (let n = 1; n < 100; n += 1) {
    const candidate = path.join(dir, n === 1 ? `${stem}${ext}` : `${stem}-${n}${ext}`)
    if (!fs.existsSync(candidate)) {
      return candidate
    }
  }
  return path.join(dir, `${stem}-${Date.now()}${ext}`)
}

function writeOwnerOnlyFile(filePath: string, content: string, force: boolean): number {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const flag = force ? "w" : "wx"
  try {
    fs.writeFileSync(filePath, content, { encoding: "utf8", mode: 0o600, flag })
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === "EEXIST") {
      throw new Error(
        `Export file already exists: ${filePath}. Existing files are preserved (pass --force to overwrite).`
      )
    }
    throw error
  }
  return Buffer.byteLength(content, "utf8")
}

export function validateAndSerializeAtif(
  bundle: AtifV2DocumentBundle,
  options: { readonly format: Exclude<ExportFormat, "markdown">; readonly redact: boolean }
): { readonly content: string; readonly parsed: ParsedAtifTrace; readonly schemaVersion: string } {
  const validated = parseAndValidateAtif(bundle.canonical_jsonl, {
    source: "openagents",
    externalSessionId: bundle.session_id,
    skipSecretScan: !options.redact
  })
  if (!validated.ok) {
    throw new Error(`The trajectory is not valid ATIF (${validated.code}): ${validated.message}`)
  }

  if (options.format === "events") {
    const eventsJsonl = buildAtifEventStreamJsonl(bundle)
    const eventValidated = parseAndValidateAtif(eventsJsonl, {
      source: "openagents",
      externalSessionId: bundle.session_id,
      skipSecretScan: !options.redact
    })
    if (!eventValidated.ok) {
      throw new Error(
        `The ATIF event stream is not valid (${eventValidated.code}): ${eventValidated.message}`
      )
    }
    return {
      content: eventsJsonl,
      parsed: eventValidated.parsed,
      schemaVersion: ATIF_SCHEMA_VERSION
    }
  }

  if (options.format === "atif-v1") {
    const v1Doc = downgradeV2RecordsToV1Document(bundle.records)
    const v1Pretty = `${JSON.stringify(v1Doc, null, 2)}\n`
    return {
      content: v1Pretty,
      parsed: validated.parsed,
      schemaVersion: "ATIF-v1.8"
    }
  }

  return {
    content: validated.parsed.canonicalAtifJsonl,
    parsed: validated.parsed,
    schemaVersion: ATIF_SCHEMA_VERSION
  }
}

export function exportSession(options: ExportSessionOptions): ExportedSessionResult {
  const exportedAt = options.exportedAt ?? new Date()
  const homeDir = options.homeDir ?? os.homedir()
  const redact = resolveShouldRedactSecrets(options)
  const force = options.force === true
  const format = options.format ?? inferExportFormatFromPath(options.outputPath)

  const hasMessages = options.history.some((m) => m.role !== "system")
  if (!hasMessages && options.allowEmpty !== true) {
    throw new Error("This session has no messages to export yet.")
  }

  const explicitTarget = options.outputPath?.trim()
  const filePath =
    explicitTarget && explicitTarget.length > 0
      ? path.resolve(options.cwd, expandHomePath(explicitTarget, homeDir))
      : resolveDefaultExportPath({
          sessionId: options.sessionId,
          format,
          homeDir,
          exportedAt
        })

  if (format === "markdown") {
    const mdHistory = redact
      ? options.history.map((msg) => ({
          ...msg,
          content: redactAtifContent(msg.content),
          ...(msg.reasoningContent !== undefined
            ? { reasoningContent: redactAtifContent(msg.reasoningContent) }
            : {}),
          ...(msg.toolCalls !== undefined
            ? {
                toolCalls: msg.toolCalls.map((tc) => ({
                  ...tc,
                  arguments: redactAtifContent(tc.arguments)
                }))
              }
            : {})
        }))
      : options.history

    const mdSubagents =
      options.subagents && redact
        ? options.subagents.map((sub) => ({
            ...sub,
            description: redactAtifContent(sub.description)
          }))
        : options.subagents

    if (!force && explicitTarget && fs.existsSync(filePath)) {
      throw new Error(
        `Export file already exists: ${filePath}. Existing files are preserved (pass --force to overwrite).`
      )
    }
    const md = exportConversationMarkdown({
      sessionId: options.sessionId,
      cwd: options.cwd,
      model: options.model,
      provider: options.provider,
      history: mdHistory,
      outputPath: filePath,
      homeDir,
      exportedAt,
      startedAt: options.startedAt,
      state: options.state,
      totalInputTokens: options.totalInputTokens,
      totalOutputTokens: options.totalOutputTokens,
      subagents: mdSubagents
    })
    return {
      filePath: md.filePath,
      format: "markdown",
      bytes: md.bytes,
      stepCount: options.history.length,
      subagentCount: options.subagents?.length ?? 0,
      redacted: redact
    }
  }

  const bundle = buildAtifDocument({ ...options, exportedAt, redact })
  const { content, parsed, schemaVersion } = validateAndSerializeAtif(bundle, { format, redact })
  const bytes = writeOwnerOnlyFile(filePath, content, force)
  return {
    filePath,
    format,
    bytes,
    stepCount: bundle.steps.length,
    subagentCount: Math.max(0, bundle.trajectories.length - 1),
    redacted: redact,
    schemaVersion,
    artifactSha256: parsed.artifactSha256,
    stepsDigest: parsed.stepsDigest
  }
}

export function exportSubagentAtif(options: {
  readonly record: SubagentRecord
  readonly cwd: string
  readonly provider?: string | undefined
  readonly format?: Exclude<ExportFormat, "markdown"> | undefined
  readonly outputPath?: string | undefined
  readonly homeDir?: string | undefined
  readonly redact?: boolean | undefined
  readonly redactSecrets?: boolean | undefined
  readonly force?: boolean | undefined
  readonly exportedAt?: Date | undefined
}): ExportedSessionResult {
  const exportedAt = options.exportedAt ?? new Date()
  const homeDir = options.homeDir ?? os.homedir()
  const redact = resolveShouldRedactSecrets(options)
  const force = options.force === true
  const inferred = inferExportFormatFromPath(options.outputPath)
  const format: Exclude<ExportFormat, "markdown"> =
    options.format ?? (inferred === "markdown" ? "atif" : inferred)

  const bundle = buildSubagentAtifDocument(options.record, {
    cwd: options.cwd,
    provider: options.provider,
    exportedAt,
    gitBranch: detectGitBranch(options.cwd),
    redact
  })
  const { content, parsed, schemaVersion } = validateAndSerializeAtif(bundle, { format, redact })

  const explicitTarget = options.outputPath?.trim()
  const filePath =
    explicitTarget && explicitTarget.length > 0
      ? path.resolve(options.cwd, expandHomePath(explicitTarget, homeDir))
      : resolveDefaultExportPath({
          sessionId: options.record.id,
          format,
          homeDir,
          exportedAt
        })

  const bytes = writeOwnerOnlyFile(filePath, content, force)
  return {
    filePath,
    format,
    bytes,
    stepCount: bundle.steps.length,
    subagentCount: 0,
    redacted: redact,
    schemaVersion,
    artifactSha256: parsed.artifactSha256,
    stepsDigest: parsed.stepsDigest
  }
}

/**
 * Losslessly upgrade a non-2.0 ATIF file or directory (`.atif.json`, legacy `.atif.jsonl`,
 * or `.atif-e.jsonl`) to canonical `ATIF-v2.0` `.atif.jsonl`.
 */
export function upgradeAtifPathToV2(
  targetPath: string,
  options: { readonly inPlace?: boolean | undefined; readonly force?: boolean | undefined } = {}
): UpgradeAtifResult {
  const inPlace = options.inPlace !== false
  const force = options.force !== false
  const resolved = path.resolve(targetPath)
  if (!fs.existsSync(resolved)) {
    throw new Error(`ATIF upgrade target does not exist: ${resolved}`)
  }

  const stat = fs.statSync(resolved)
  const candidates: Array<string> = []
  if (stat.isFile()) {
    candidates.push(resolved)
  } else if (stat.isDirectory()) {
    for (const entry of fs.readdirSync(resolved, { withFileTypes: true })) {
      if (!entry.isFile()) continue
      const lower = entry.name.toLowerCase()
      if (
        lower.endsWith(".atif.jsonl") ||
        lower.endsWith(".atif-e.jsonl") ||
        lower.endsWith(".atif.json")
      ) {
        candidates.push(path.join(resolved, entry.name))
      }
    }
    candidates.sort()
  }

  let upgraded = 0
  let alreadyV2 = 0
  const outputPaths: Array<string> = []

  for (const file of candidates) {
    const raw = fs.readFileSync(file, "utf8")
    const detected = detectAtifFormat(raw)
    if (detected === "unknown") continue
    if (detected === "v2_trajectories" && file.toLowerCase().endsWith(".atif.jsonl")) {
      const checkRes = upgradeAnyAtifToV2Jsonl(raw)
      const normalizedRaw = raw.endsWith("\n") ? raw : `${raw}\n`
      if (checkRes.ok && checkRes.jsonl !== normalizedRaw) {
        fs.writeFileSync(file, checkRes.jsonl, "utf8")
        upgraded += 1
        outputPaths.push(file)
        continue
      }
      alreadyV2 += 1
      outputPaths.push(file)
      continue
    }

    const res = upgradeAnyAtifToV2Jsonl(raw)
    if (!res.ok) {
      throw new Error(`Cannot upgrade ${file}: ${res.message}`)
    }
    const validated = parseAndValidateAtif(res.jsonl, { skipSecretScan: true })
    if (!validated.ok) {
      throw new Error(`Upgraded ATIF failed validation for ${file}: ${validated.message}`)
    }

    let outFile = file
    if (file.toLowerCase().endsWith(".atif.json")) {
      outFile = `${file.slice(0, -".atif.json".length)}.atif.jsonl`
    } else if (file.toLowerCase().endsWith(".atif-e.jsonl")) {
      outFile = `${file.slice(0, -".atif-e.jsonl".length)}.atif.jsonl`
    } else if (file.toLowerCase().endsWith(".json")) {
      outFile = `${file.slice(0, -".json".length)}.atif.jsonl`
    }

    writeOwnerOnlyFile(outFile, validated.parsed.canonicalAtifJsonl, force || outFile === file)
    if (inPlace && outFile !== file && fs.existsSync(file)) {
      fs.unlinkSync(file)
    }
    upgraded += 1
    outputPaths.push(outFile)
  }

  return {
    scanned: candidates.length,
    upgraded,
    alreadyV2,
    outputPaths
  }
}

export function resolveAtifFilePath(
  selector: string | undefined,
  cwd: string = process.cwd(),
  homeDir: string = os.homedir()
): string | undefined {
  const trimmed = selector?.trim()
  if (!trimmed) return undefined
  const lower = trimmed.toLowerCase()
  const looksLikeAtif =
    lower.endsWith(".atif.jsonl") ||
    lower.endsWith(".atif-e.jsonl") ||
    lower.endsWith(".atif.json") ||
    lower.endsWith(".json")
  if (!looksLikeAtif) return undefined
  const candidate = path.resolve(cwd, expandHomePath(trimmed, homeDir))
  try {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate
    }
  } catch {
    // Ignore stat errors
  }
  return undefined
}

function extractPartsText(parts: ReadonlyArray<AtifContentPart> | undefined): string {
  if (!parts) return ""
  const chunks: Array<string> = []
  for (const part of parts) {
    if (
      (part.type === "text" || part.type === undefined) &&
      typeof part.text === "string" &&
      part.text.length > 0
    ) {
      chunks.push(part.text)
    }
  }
  return chunks.join("\n")
}

function extractPartsReasoning(parts: ReadonlyArray<AtifContentPart> | undefined): string {
  if (!parts) return ""
  const chunks: Array<string> = []
  for (const part of parts) {
    if (part.type === "reasoning" && part.reasoning?.text && part.reasoning.text.length > 0) {
      chunks.push(part.reasoning.text)
    }
  }
  return chunks.join("\n")
}

function extractActionOutputText(output: ReadonlyArray<AtifOutputContentPart> | undefined): string {
  if (!output) return ""
  const chunks: Array<string> = []
  for (const part of output) {
    if ((part.type === "text" || part.type === undefined) && typeof part.text === "string") {
      chunks.push(part.text)
    } else if (part.data !== undefined) {
      chunks.push(JSON.stringify(part.data))
    }
  }
  return chunks.join("\n")
}

/**
 * Import an `.atif.jsonl`, `.atif-e.jsonl`, or legacy `.atif.json` trajectory file
 * into a `LoadedSession` for inspection or continuation. Never reruns historical tool calls.
 */
export function importAtifFile(filePath: string): ImportedAtifSession {
  const raw = fs.readFileSync(filePath, "utf8")
  const validated = parseAndValidateAtif(raw, { skipSecretScan: true })
  if (!validated.ok) {
    throw new Error(`Invalid ATIF trajectory (${validated.code}): ${validated.message}`)
  }
  const parsed = validated.parsed

  const trajectories = parsed.records.filter(
    (r): r is AtifTrajectoryRecord => r.type === "trajectory"
  )
  const rootTrajectory =
    trajectories.find((t) => !t.trajectory.parent_trajectory_id) ?? trajectories[0]
  const rootTrajectoryId = rootTrajectory?.trajectory_id

  const history: Array<ChatMessage> = []
  const restoredTurns: Array<RestoredSessionTurn> = []
  let turnIndex = 0
  let currentPrompt = ""
  let currentReasoning = ""
  let currentTools: Array<RestoredToolCall> = []
  let currentReply = ""

  const flushTurn = (): void => {
    if (
      currentPrompt.length === 0 &&
      currentReply.length === 0 &&
      currentTools.length === 0 &&
      currentReasoning.length === 0
    ) {
      return
    }
    restoredTurns.push({
      turn: Math.max(1, turnIndex),
      prompt: currentPrompt,
      reasoning: currentReasoning,
      tools: currentTools,
      reply: currentReply
    })
    currentPrompt = ""
    currentReasoning = ""
    currentTools = []
    currentReply = ""
  }

  for (const rec of parsed.records) {
    if (rec.type !== "step") continue
    if (rootTrajectoryId && rec.trajectory_id !== rootTrajectoryId) continue
    const step = rec.step

    const message = extractPartsText(step.content)
    const reasoning = extractPartsReasoning(step.content)

    if (step.source === "user") {
      flushTurn()
      turnIndex += 1
      currentPrompt = message
      history.push({ role: "user", content: message })
      continue
    }

    if (step.source === "system") {
      if (message.trim().length > 0) {
        history.push({ role: "system", content: message })
      }
      continue
    }

    if (step.source === "agent") {
      if (reasoning.length > 0) {
        currentReasoning =
          currentReasoning.length > 0 ? `${currentReasoning}\n${reasoning}` : reasoning
      }
      if (message.length > 0) {
        currentReply = currentReply.length > 0 ? `${currentReply}\n${message}` : message
      }

      const actions = (step.actions ?? []).filter((a) => a.type !== "internal")
      const toolCalls: Array<{
        readonly id: string
        readonly name: string
        readonly arguments: string
      }> = []
      for (const action of actions) {
        const callId = action.action_id || `call-${toolCalls.length + 1}`
        const fnName = action.name || "tool"
        const rawArgsStr = extractActionRawArguments(action, step)
        const argsStr = rawArgsStr ?? JSON.stringify(action.arguments ?? {})
        toolCalls.push({ id: callId, name: fnName, arguments: argsStr })
      }

      history.push({
        role: "assistant",
        content: message,
        ...(reasoning.length > 0 ? { reasoningContent: reasoning } : {}),
        ...(toolCalls.length > 0 ? { toolCalls } : {})
      })

      for (const action of actions) {
        if (!action.output || action.output.length === 0) continue
        const callId = action.action_id || ""
        const fnName = action.name ?? "tool"
        const resContent = extractActionOutputText(action.output)
        const isError = action.errored === true || Boolean(action.error)
        const extDuration = action.extensions?.[ATIF_EXT_PSIONIC_CODE]?.["duration_ms"]
        const durationMs =
          typeof extDuration === "number" && Number.isFinite(extDuration)
            ? extDuration
            : typeof action.metrics?.duration_ms === "number" &&
                Number.isFinite(action.metrics.duration_ms)
              ? action.metrics.duration_ms
              : 0
        const matchingCall = toolCalls.find((tc) => tc.id === callId)
        history.push({
          role: "tool",
          content: resContent,
          ...(callId.length > 0 ? { toolCallId: callId } : {}),
          toolName: matchingCall?.name ?? fnName
        })
        currentTools.push({
          id: makeToolCallId(callId || `tool-${currentTools.length + 1}`),
          name: matchingCall?.name ?? fnName,
          summary: matchingCall?.arguments.slice(0, 80) ?? "",
          ok: !isError,
          preview: resContent.slice(0, 120),
          durationMs
        })
      }
    }
  }
  flushTurn()

  const nowIso = new Date().toISOString()
  return {
    summary: {
      sessionId: makeSessionId(
        parsed.externalSessionId.trim().length > 0 ? parsed.externalSessionId : "atif-session"
      ),
      filePath,
      cwd: parsed.cwd ?? process.cwd(),
      provider: parsed.sourceHarness,
      model: parsed.modelNames[0] ?? "unknown",
      startedAt: parsed.startedAt ?? nowIso,
      updatedAt: parsed.endedAt ?? parsed.startedAt ?? nowIso,
      turns: restoredTurns.length,
      firstPrompt: parsed.title,
      totalTokens: parsed.promptTokens + parsed.completionTokens
    },
    history,
    restoredTurns,
    totalInputTokens: parsed.promptTokens,
    totalOutputTokens: parsed.completionTokens,
    rawArgumentsByActionId: extractAtifRawArgumentsMap(parsed.records),
    semanticEdges: extractAtifSemanticEdges(parsed.records),
    stepSemanticMetadata: extractAtifStepSemanticMetadata(parsed.records, rootTrajectoryId)
  }
}

export function copyPathToClipboard(text: string): boolean {
  if (process.env["VITEST"] || process.env["CI"] || process.env["PSIONIC_NO_CLIPBOARD"] === "1") {
    return false
  }
  const candidates: ReadonlyArray<readonly [string, ReadonlyArray<string>]> =
    process.platform === "darwin"
      ? [["pbcopy", []]]
      : process.platform === "win32"
        ? [["clip", []]]
        : [
            ["wl-copy", []],
            ["xclip", ["-selection", "clipboard"]],
            ["xsel", ["--clipboard", "--input"]]
          ]

  for (const [cmd, args] of candidates) {
    try {
      const res = spawnSync(cmd, args, {
        input: text,
        encoding: "utf8",
        timeout: 1_500,
        stdio: ["pipe", "ignore", "ignore"]
      })
      if (res.status === 0) return true
    } catch {
      // Try next clipboard utility
    }
  }
  return false
}

export function formatExportNotice(
  exported: ExportedSessionResult,
  options: {
    readonly copied?: boolean | undefined
    readonly subagentLabel?: string | undefined
  } = {}
): string {
  const schemaVer = exported.schemaVersion ?? ATIF_SCHEMA_VERSION
  const label =
    exported.format === "markdown"
      ? "Markdown"
      : exported.format === "events"
        ? `${schemaVer} Event Stream`
        : exported.format === "atif-v1"
          ? "ATIF-v1.8 JSON"
          : `${schemaVer} JSONL`
  const details: Array<string> = [
    `${exported.stepCount} ${exported.stepCount === 1 ? "step" : "steps"}`,
    `${exported.bytes.toLocaleString("en-US")} bytes`
  ]
  if (exported.subagentCount > 0) {
    details.push(
      `${exported.subagentCount} ${exported.subagentCount === 1 ? "subagent" : "subagents"}`
    )
  }
  if (exported.stepsDigest) {
    details.push(`digest ${exported.stepsDigest.slice(0, 12)}`)
  }
  if (!exported.redacted) {
    details.push("unredacted")
  }
  const targetPrefix = options.subagentLabel ? `subagent ${options.subagentLabel} ` : ""
  const clipSuffix = options.copied ? " (path copied to clipboard)" : ""
  return `Exported ${targetPrefix}${label} (${details.join(" · ")}) to ${exported.filePath}${clipSuffix}`
}
