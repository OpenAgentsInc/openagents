import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { ByteSize, Effect, FileSystem, Layer, Option, Path, PlatformError, Schema } from "effect"
import {
  cleanAntigravityUserMessage,
  cleanImportedMarkdownText
} from "../atif-conversation-adapters.ts"
import { recordNonFatalError } from "../error-format.ts"
import { NodePathLayer, NodePersistenceLayer } from "./effect-filesystem.ts"

const JsonRecordSchema = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
const JsonUnknownSchema = Schema.fromJsonString(Schema.Unknown)
const decodeJsonRecordOption = Schema.decodeUnknownOption(JsonRecordSchema)
const decodeJsonUnknownOption = Schema.decodeUnknownOption(JsonUnknownSchema)

const toSyncFsError = (method: string, pathOrDescriptor: string, cause: unknown): PlatformError.PlatformError =>
  PlatformError.systemError({
    _tag: (cause as { readonly code?: string } | null)?.code === "ENOENT" ? "NotFound" : "Unknown",
    module: "FileSystem",
    method,
    pathOrDescriptor,
    description: cause instanceof Error ? cause.message : String(cause),
    cause
  })

const syncStatOrNull = (p: string): fs.Stats | null => {
  try { return fs.statSync(p) } catch { return null }
}
const syncReadBytes = (p: string): Buffer => fs.readFileSync(p)

const syncNodeFileSystem: FileSystem.FileSystem = FileSystem.makeNoop({
  exists: (p) => Effect.sync(() => syncStatOrNull(p) !== null),
  realPath: (p) => Effect.try({ try: () => fs.realpathSync(p), catch: (c) => toSyncFsError("realPath", p, c) }),
  stat: (p) =>
    Effect.suspend(() => {
      const st = syncStatOrNull(p)
      if (!st) return Effect.fail(toSyncFsError("stat", p, new Error(`ENOENT: ${p}`)))
      const type: FileSystem.File.Type = st.isDirectory() ? "Directory" : st.isSymbolicLink() ? "SymbolicLink" : "File"
      return Effect.succeed({
        type, mtime: Option.some(new Date(st.mtimeMs)), atime: Option.some(new Date(st.atimeMs)),
        birthtime: Option.some(new Date(st.birthtimeMs)), dev: 0n, ino: Option.none(), mode: st.mode,
        nlink: Option.some(BigInt(st.nlink)), uid: Option.none(), gid: Option.none(), rdev: Option.none(),
        size: ByteSize.bytes(st.size), blksize: Option.none(), blocks: Option.none()
      })
    }),
  readDirectory: (p) => Effect.try({ try: () => fs.readdirSync(p), catch: (c) => toSyncFsError("readDirectory", p, c) }),
  readFile: (p) => Effect.try({ try: () => new Uint8Array(syncReadBytes(p)), catch: (c) => toSyncFsError("readFile", p, c) }),
  readFileString: (p) => Effect.try({ try: () => syncReadBytes(p).toString("utf8"), catch: (c) => toSyncFsError("readFileString", p, c) })
})

const SyncCompatPersistenceLayer: Layer.Layer<FileSystem.FileSystem | Path.Path> = Layer.mergeAll(
  Layer.succeed(FileSystem.FileSystem, syncNodeFileSystem),
  NodePathLayer
)

const runSyncWithPersistence = <A>(
  effect: Effect.Effect<A, never, FileSystem.FileSystem | Path.Path>
): A => Effect.runSync(effect.pipe(Effect.provide(SyncCompatPersistenceLayer)))

const infoMtimeMs = (info: FileSystem.File.Info): number =>
  Option.isSome(info.mtime) ? info.mtime.value.getTime() : 0

/**
 * Safe, opt-in, read-only local Desktop Chat History reader for OpenAgents
 * Project Coordinators and threads (`oa-desktop chats`).
 *
 * Security invariants:
 *   1. Never admits `~/.gemini` or `~/.openagents` as shell NIP-WS workspace roots.
 *   2. Executes strictly in-process (never via `/bin/sh` or child processes).
 *   3. Strictly validates chat IDs and verifies realpath containment inside the
 *      expected read-only base directory (zero path traversal or symlink escape).
 *   4. Deterministically scrubs common secrets/tokens/keys from every returned
 *      text field before leaving the user's machine.
 *   5. Enforces hard bounds on limits (`<= 30`) and response sizes (`<= 32_000` chars).
 */

export const DESKTOP_CHATS_COMMAND_PREFIX = "__oa_chats__ "
export const DESKTOP_CHATS_CAPABILITY = "chats_read"
export const DESKTOP_CHATS_REFUSAL_CODE = "chats_read_disabled"
export const DESKTOP_CHATS_DISABLED_ERROR =
  "Desktop chat history reading is disabled on this host. Restart desktop-host-bridge.mjs with --allow-chat-history (or OA_ALLOW_CHAT_HISTORY=1) to opt in."

export const DESKTOP_CHATS_DEFAULT_LIMIT = 15
export const DESKTOP_CHATS_MAX_LIMIT = 30
export const DESKTOP_CHATS_DEFAULT_TAIL = 24
export const DESKTOP_CHATS_MAX_TAIL = 100
export const DESKTOP_CHATS_DEFAULT_MAX_CHARS = 12_000
export const DESKTOP_CHATS_MAX_CHARS = 32_000
export const DESKTOP_CHATS_DEFAULT_MAX_SCAN_FILES = 150

const MAX_MESSAGE_CHARS = 4_000
const MAX_ARTIFACT_EXCERPT_CHARS = 500
const MAX_PREVIEW_CHARS = 240
const MAX_TITLE_CHARS = 120
const MAX_READ_BYTES = 8 * 1024 * 1024
const MAX_SCAN_FILE_BYTES = 1_536 * 1024
const AJR1_HEADER_BYTES = 57
const AJR1_TRAILER_BYTES = 32
const AJR1_MIN_RECORD_BYTES = AJR1_HEADER_BYTES + AJR1_TRAILER_BYTES

const ANTIGRAVITY_ID_RE = /^[a-zA-Z0-9_-]{4,80}$/
const OPENAGENTS_ID_RE = /^[a-zA-Z0-9._-]{3,120}$/

export type DesktopChatsSource = "all" | "antigravity" | "openagents" | "claude"
export type DesktopChatsConcreteSource = "antigravity" | "openagents" | "claude"

export interface DesktopChatsListRequest {
  readonly action: "list"
  readonly source?: DesktopChatsSource | undefined
  readonly limit?: number | undefined
}

export interface DesktopChatsSearchRequest {
  readonly action: "search"
  readonly query: string
  readonly source?: DesktopChatsSource | undefined
  readonly limit?: number | undefined
}

export interface DesktopChatsReadRequest {
  readonly action: "read"
  readonly chatId: string
  readonly source?: DesktopChatsConcreteSource | undefined
  readonly tail?: number | undefined
  readonly maxChars?: number | undefined
}

export type DesktopChatsRequest =
  | DesktopChatsListRequest
  | DesktopChatsSearchRequest
  | DesktopChatsReadRequest

export interface DesktopChatsOptions {
  readonly antigravityDir?: string | undefined
  readonly openagentsDir?: string | undefined
  readonly claudeDir?: string | undefined
  readonly maxScanFiles?: number | undefined
}

export interface DesktopChatMessage {
  readonly role: "user" | "assistant"
  readonly text: string
  readonly timestampMs?: number | undefined
}

export interface DesktopChatArtifactSummary {
  readonly filename: string
  readonly title: string
  readonly excerpt: string
  readonly updatedAtMs: number
}

export interface DesktopChatSummary {
  readonly chatId: string
  readonly source: DesktopChatsConcreteSource
  readonly title: string
  readonly preview: string
  readonly updatedAtMs: number
  readonly messageCount: number
  readonly artifactCount?: number | undefined
  readonly sessionName?: string | undefined
  readonly cwd?: string | undefined
}

export interface DesktopChatSearchHit extends DesktopChatSummary {
  readonly matchSnippet: string
  readonly matchCount: number
}

export interface DesktopChatListResponse {
  readonly ok: true
  readonly action: "list"
  readonly source: DesktopChatsSource
  readonly chats: ReadonlyArray<DesktopChatSummary>
}

export interface DesktopChatSearchResponse {
  readonly ok: true
  readonly action: "search"
  readonly source: DesktopChatsSource
  readonly query: string
  readonly hits: ReadonlyArray<DesktopChatSearchHit>
}

export interface DesktopChatReadResponse {
  readonly ok: true
  readonly action: "read"
  readonly chat: {
    readonly chatId: string
    readonly source: DesktopChatsConcreteSource
    readonly title: string
    readonly updatedAtMs: number
    readonly totalMessages: number
    readonly returnedMessages: number
    readonly truncated: boolean
    readonly sessionName?: string | undefined
    readonly cwd?: string | undefined
    readonly artifacts: ReadonlyArray<DesktopChatArtifactSummary>
    readonly messages: ReadonlyArray<DesktopChatMessage>
  }
}

export interface DesktopChatsErrorResponse {
  readonly ok: false
  readonly code: "invalid_request" | "invalid_chat_id" | "not_found"
  readonly error: string
}

export type DesktopChatsResponse =
  | DesktopChatListResponse
  | DesktopChatSearchResponse
  | DesktopChatReadResponse
  | DesktopChatsErrorResponse

export interface ParsedLocalChat {
  readonly chatId: string
  readonly source: DesktopChatsConcreteSource
  readonly title: string
  readonly preview: string
  readonly updatedAtMs: number
  readonly sessionName?: string | undefined
  readonly cwd?: string | undefined
  readonly artifacts: ReadonlyArray<DesktopChatArtifactSummary>
  readonly messages: ReadonlyArray<DesktopChatMessage>
}

/**
 * Deterministically redacts common API keys, tokens, headers, env secrets, JWTs,
 * and PEM private key blocks so accidental credentials in local transcripts never
 * leave the user's machine.
 */
export const scrubChatSecrets = (input: string): string => {
  if (typeof input !== "string" || input.length === 0) return ""
  let out = input
  // 1. Full PEM private key blocks (and truncated PEM headers)
  out = out.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    "[REDACTED_PRIVATE_KEY]"
  )
  out = out.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[^\n]*/g, "[REDACTED_PRIVATE_KEY]")
  // 2. HTTP secret headers (`x-goog-api-key`, `x-oa-*`, `x-api-key`)
  out = out.replace(
    /\b((?:x-goog-api-key|x-oa-[a-z0-9-]+|x-api-key)\s*[:=]\s*["']?)[^\s"',;}{]{6,}/gi,
    "$1[REDACTED_HEADER_SECRET]"
  )
  // 3. OpenAgents / Convex env secret & token assignments (`OA_*_SECRET=...`, `OA_*_TOKEN=...`, `OA_*_KEY=...`)
  out = out.replace(
    /\b((?:OA_[A-Z0-9_]*(?:SECRET|TOKEN|KEY)|CONVEX_DEPLOY_KEY)\s*=\s*["']?)[^\s"'`,;}{]{4,}/g,
    "$1[REDACTED_ENV_SECRET]"
  )
  // 4. Authorization Bearer tokens
  out = out.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, "$1[REDACTED_TOKEN]")
  // 5. GitHub tokens (`ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`, `github_pat_`)
  out = out.replace(
    /\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
    "[REDACTED_GITHUB_TOKEN]"
  )
  // 6. Google API keys (`AIza...`)
  out = out.replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, "[REDACTED_GOOGLE_KEY]")
  // 7. Provider `sk-...` secret keys
  out = out.replace(
    /\bsk-(?:proj-|ant-|live-|test-|svcacct-)?[A-Za-z0-9_-]{16,}\b/g,
    "[REDACTED_SECRET]"
  )
  // 8. AWS access keys, Slack tokens, and JWTs
  out = out.replace(/\bAKIA[0-9A-Z]{16}\b/g, "[REDACTED_AWS_KEY]")
  out = out.replace(/\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g, "[REDACTED_SLACK_TOKEN]")
  out = out.replace(
    /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    "[REDACTED_JWT]"
  )
  return out
}

export const isValidAntigravityChatId = (raw: string): boolean => {
  if (typeof raw !== "string") return false
  if (!ANTIGRAVITY_ID_RE.test(raw)) return false
  if (raw.includes("..")) return false
  return true
}

export const normalizeOpenAgentsSessionFilename = (raw: string): string | null => {
  if (typeof raw !== "string") return null
  const trimmed = raw.trim()
  if (!OPENAGENTS_ID_RE.test(trimmed)) return null
  if (trimmed.includes("..") || trimmed.startsWith(".") || trimmed.includes("/") || trimmed.includes("\\")) {
    return null
  }
  const filename = trimmed.endsWith(".ajr") ? trimmed : `${trimmed}.ajr`
  if (!OPENAGENTS_ID_RE.test(filename) || filename.length <= 4) return null
  return filename
}

export const isValidOpenAgentsChatId = (raw: string): boolean =>
  normalizeOpenAgentsSessionFilename(raw) !== null

const clipText = (text: string, maxChars: number): string => {
  const cleaned = text.trim()
  if (cleaned.length <= maxChars) return cleaned
  if (maxChars <= 1) return cleaned.slice(0, Math.max(0, maxChars))
  return `${cleaned.slice(0, maxChars - 1)}…`
}

const collapseLine = (text: string, maxChars: number): string =>
  clipText(text.replace(/\s+/g, " ").trim(), maxChars)

const parseTimestampMs = (raw: unknown): number | undefined => {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return raw < 1e12 ? Math.floor(raw * 1000) : Math.floor(raw)
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    const parsed = Date.parse(raw)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return undefined
}

const resolveContainedPathEffect = (
  baseDir: string,
  ...segments: ReadonlyArray<string>
): Effect.Effect<string | null, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const baseRealOpt = yield* fileSys.realPath(pathSvc.resolve(baseDir)).pipe(Effect.option)
    if (Option.isNone(baseRealOpt)) return null
    const baseReal = baseRealOpt.value
    const candidate = pathSvc.resolve(baseReal, ...segments)
    if (candidate !== baseReal && !candidate.startsWith(`${baseReal}${pathSvc.sep}`)) {
      return null
    }
    const targetRealOpt = yield* fileSys.realPath(candidate).pipe(Effect.option)
    if (Option.isNone(targetRealOpt)) return null
    const targetReal = targetRealOpt.value
    if (targetReal !== baseReal && !targetReal.startsWith(`${baseReal}${pathSvc.sep}`)) {
      return null
    }
    return targetReal
  })

const readBoundedBufferEffect = (
  filePath: string,
  maxBytes: number
): Effect.Effect<Buffer | null, never, FileSystem.FileSystem> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const statOpt = yield* fileSys.stat(filePath).pipe(Effect.option)
    if (Option.isNone(statOpt)) return null
    const stat = statOpt.value
    if (stat.type !== "File" || Number(stat.size) <= 0) return null
    const bytesOpt = yield* fileSys.readFile(filePath).pipe(Effect.option)
    if (Option.isNone(bytesOpt)) return null
    const bytes = bytesOpt.value
    return Buffer.from(bytes.byteLength <= maxBytes ? bytes : bytes.subarray(0, maxBytes))
  })

const extractTextFromContentField = (raw: unknown): string => {
  if (typeof raw === "string") return raw.trim()
  if (Array.isArray(raw)) {
    const parts: Array<string> = []
    for (const item of raw) {
      if (typeof item === "string") {
        if (item.trim()) parts.push(item.trim())
      } else if (item && typeof item === "object") {
        const rec = item as Record<string, unknown>
        if (typeof rec["text"] === "string" && rec["text"].trim()) {
          parts.push(rec["text"].trim())
        } else if (typeof rec["content"] === "string" && rec["content"].trim()) {
          parts.push(rec["content"].trim())
        }
      }
    }
    return parts.join("\n").trim()
  }
  return ""
}

/**
 * Parses an Antigravity `transcript.jsonl` string into clean user & assistant turns,
 * skipping raw tool outputs (`GENERIC`) and system prompts (`SYSTEM_MESSAGE`).
 */
export const parseAntigravityTranscriptJsonl = (raw: string): ReadonlyArray<DesktopChatMessage> => {
  const messages: Array<DesktopChatMessage> = []
  if (!raw || raw.length === 0) return messages

  const lines = raw.split("\n")
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed[0] !== "{") continue
    const decoded = decodeJsonRecordOption(trimmed)
    if (Option.isNone(decoded)) continue
    const obj = decoded.value

    const stepType = typeof obj["type"] === "string" ? obj["type"].toUpperCase() : ""
    const rawRole = typeof obj["role"] === "string" ? obj["role"].toLowerCase() : ""

    let role: "user" | "assistant" | null = null
    if (stepType === "USER_INPUT" || rawRole === "user") {
      role = "user"
    } else if (
      stepType === "PLANNER_RESPONSE" ||
      stepType === "ASSISTANT_RESPONSE" ||
      stepType === "ASSISTANT" ||
      rawRole === "assistant" ||
      rawRole === "model"
    ) {
      role = "assistant"
    } else {
      // Skip GENERIC tool outputs, SYSTEM_MESSAGE, and unknown step types
      continue
    }

    const rawText =
      extractTextFromContentField(obj["content"]) ||
      extractTextFromContentField(obj["text"]) ||
      extractTextFromContentField(obj["message"])
    if (!rawText) continue

    const cleanedText =
      role === "user"
        ? cleanAntigravityUserMessage(rawText)
        : cleanImportedMarkdownText(rawText)
    if (!cleanedText) continue

    const scrubbed = clipText(scrubChatSecrets(cleanedText), MAX_MESSAGE_CHARS)
    if (!scrubbed) continue

    const timestampMs =
      parseTimestampMs(obj["created_at"]) ??
      parseTimestampMs(obj["timestamp"]) ??
      parseTimestampMs(obj["createdAtMs"])

    messages.push({
      role,
      text: scrubbed,
      ...(timestampMs !== undefined ? { timestampMs } : {})
    })
  }
  return messages
}

const readAntigravityArtifactsEffect = (
  brainDirReal: string
): Effect.Effect<ReadonlyArray<DesktopChatArtifactSummary>, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const artifacts: Array<DesktopChatArtifactSummary> = []
    const namesOpt = yield* fileSys.readDirectory(brainDirReal).pipe(Effect.option)
    if (Option.isNone(namesOpt)) return artifacts

    for (const name of namesOpt.value) {
      if (name.startsWith(".") || !name.endsWith(".md")) continue
      const realFile = yield* resolveContainedPathEffect(brainDirReal, name)
      if (!realFile) continue
      const statOpt = yield* fileSys.stat(realFile).pipe(
        Effect.tapError((err) => Effect.sync(() => recordNonFatalError("desktop-chat-history", err))),
        Effect.option
      )
      if (Option.isNone(statOpt)) continue
      const stat = statOpt.value
      if (stat.type !== "File" || Number(stat.size) <= 0) continue
      const buf = yield* readBoundedBufferEffect(realFile, 16 * 1024)
      if (!buf) continue
      const rawText = buf.toString("utf8")
      const headingMatch = rawText.match(/^\s*#\s+(.+)$/m)
      const fallbackTitle = name.replace(/\.md$/i, "")
      const title = collapseLine(scrubChatSecrets(headingMatch?.[1] ?? fallbackTitle), MAX_TITLE_CHARS)
      const bodyLines = rawText
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.length > 0 && !l.startsWith("#"))
      const excerpt = collapseLine(
        scrubChatSecrets(bodyLines.join(" ") || rawText),
        MAX_ARTIFACT_EXCERPT_CHARS
      )
      artifacts.push({
        filename: name,
        title: title || fallbackTitle,
        excerpt,
        updatedAtMs: Math.floor(infoMtimeMs(stat))
      })
      if (artifacts.length >= 16) break
    }

    artifacts.sort((a, b) => b.updatedAtMs - a.updatedAtMs)
    return artifacts
  })

/**
 * Effect-native reader for a single Antigravity chat directory (`<baseDir>/<chatId>/`).
 */
export const readAntigravityChatEffect = (
  baseDir: string,
  chatId: string,
  opts?: { readonly maxBytes?: number | undefined }
): Effect.Effect<ParsedLocalChat | null, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    if (!isValidAntigravityChatId(chatId)) return null
    const brainDirReal = yield* resolveContainedPathEffect(baseDir, chatId)
    if (!brainDirReal) return null

    const dirStatOpt = yield* fileSys.stat(brainDirReal).pipe(Effect.option)
    if (Option.isNone(dirStatOpt) || dirStatOpt.value.type !== "Directory") return null

    let updatedAtMs = Math.floor(infoMtimeMs(dirStatOpt.value))
    let messages: ReadonlyArray<DesktopChatMessage> = []
    const transcriptFullReal = yield* resolveContainedPathEffect(
      brainDirReal,
      ".system_generated",
      "logs",
      "transcript_full.jsonl"
    )
    const transcriptReal =
      transcriptFullReal ??
      (yield* resolveContainedPathEffect(
        brainDirReal,
        ".system_generated",
        "logs",
        "transcript.jsonl"
      ))
    if (transcriptReal) {
      const tStatOpt = yield* fileSys.stat(transcriptReal).pipe(
        Effect.tapError((err) => Effect.sync(() => recordNonFatalError("desktop-chat-history", err))),
        Effect.option
      )
      if (Option.isSome(tStatOpt)) {
        const tMtime = infoMtimeMs(tStatOpt.value)
        if (tMtime > updatedAtMs) updatedAtMs = Math.floor(tMtime)
        const buf = yield* readBoundedBufferEffect(transcriptReal, opts?.maxBytes ?? MAX_READ_BYTES)
        if (buf) {
          messages = parseAntigravityTranscriptJsonl(buf.toString("utf8"))
        }
      }
    }

    const artifacts = yield* readAntigravityArtifactsEffect(brainDirReal)
    for (const art of artifacts) {
      if (art.updatedAtMs > updatedAtMs) updatedAtMs = art.updatedAtMs
    }
    for (const msg of messages) {
      if (msg.timestampMs !== undefined && msg.timestampMs > updatedAtMs) {
        updatedAtMs = msg.timestampMs
      }
    }

    if (messages.length === 0 && artifacts.length === 0) return null

    const firstUser = messages.find((m) => m.role === "user")
    const lastMsg = messages[messages.length - 1]
    const title =
      (firstUser ? collapseLine(firstUser.text, MAX_TITLE_CHARS) : "") ||
      (artifacts[0]?.title ?? "") ||
      `Antigravity ${chatId.slice(0, 8)}`
    const preview =
      (lastMsg ? collapseLine(lastMsg.text, MAX_PREVIEW_CHARS) : "") ||
      (artifacts[0]?.excerpt ? collapseLine(artifacts[0].excerpt, MAX_PREVIEW_CHARS) : "")

    return {
      chatId,
      source: "antigravity" as const,
      title,
      preview,
      updatedAtMs,
      artifacts,
      messages
    }
  })

/**
 * Reads a single Antigravity chat directory (`<baseDir>/<chatId>/`).
 */
export const readAntigravityChat = (
  baseDir: string,
  chatId: string,
  opts?: { readonly maxBytes?: number | undefined }
): ParsedLocalChat | null => runSyncWithPersistence(readAntigravityChatEffect(baseDir, chatId, opts))

const isBinaryBuffer = (buf: Buffer): boolean => {
  const sampleLen = Math.min(buf.length, 512)
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) return true
  }
  return false
}

const extractAjrPromptMessagesFromRequest = (reqObj: Record<string, unknown>): ReadonlyArray<string> => {
  const prompts: Array<string> = []
  if (Array.isArray(reqObj["contents"])) {
    for (const item of reqObj["contents"]) {
      if (!item || typeof item !== "object") continue
      const rec = item as Record<string, unknown>
      if (String(rec["role"] || "").toLowerCase() !== "user") continue
      const text = extractTextFromContentField(rec["parts"]) || extractTextFromContentField(rec["content"])
      if (text) prompts.push(text)
    }
  } else if (Array.isArray(reqObj["messages"])) {
    for (const item of reqObj["messages"]) {
      if (!item || typeof item !== "object") continue
      const rec = item as Record<string, unknown>
      if (String(rec["role"] || "").toLowerCase() !== "user") continue
      const text = extractTextFromContentField(rec["content"])
      if (text) prompts.push(text)
    }
  }
  return prompts
}

const extractAjrAssistantReply = (rawPayload: string): string => {
  const trimmed = rawPayload.trim()
  if (!trimmed) return ""
  if (trimmed.startsWith("{")) {
    const decoded = decodeJsonRecordOption(trimmed)
    if (Option.isSome(decoded)) {
      const rec = decoded.value
      const reply = typeof rec["reply"] === "string" ? rec["reply"].trim() : ""
      const ask = typeof rec["ask"] === "string" ? rec["ask"].trim() : ""
      if (reply && ask && ask !== reply) return `${reply}\n\n${ask}`
      if (reply) return reply
      if (ask) return ask
      // Structured intermediate tool-planning JSON without user-facing reply/ask
      if ("commands" in rec || "edits" in rec || "rationale" in rec || "view" in rec) {
        return ""
      }
    }
  }
  return trimmed
}

/**
 * Parses an OpenAgents `.ajr` file supporting BOTH the production binary-framed
 * `AJR1` journal format (`~/.openagents/coder/sessions/worker-*.ajr`) AND
 * JSON-lines `.ajr` files.
 */
export const parseOpenAgentsAjrBuffer = (
  buf: Buffer
): {
  readonly sessionName?: string | undefined
  readonly cwd?: string | undefined
  readonly title?: string | undefined
  readonly messages: ReadonlyArray<DesktopChatMessage>
} | null => {
  if (buf.length === 0) return null

  // 1. Binary AJR1 framed journal format
  if (
    buf.length >= AJR1_MIN_RECORD_BYTES &&
    buf[0] === 0x41 && // A
    buf[1] === 0x4a && // J
    buf[2] === 0x52 && // R
    buf[3] === 0x31 // 1
  ) {
    let off = 0
    const grouped: Array<{ turn: bigint; kind: number; chunks: Array<string> }> = []

    while (off + AJR1_MIN_RECORD_BYTES <= buf.length) {
      if (
        buf[off] !== 0x41 ||
        buf[off + 1] !== 0x4a ||
        buf[off + 2] !== 0x52 ||
        buf[off + 3] !== 0x31
      ) {
        break
      }
      const turn = buf.readBigUInt64LE(off + 12)
      const kind = buf.readUInt8(off + 20)
      const payloadLen = buf.readUInt32LE(off + 21)
      const payloadStart = off + AJR1_HEADER_BYTES
      const payloadEnd = payloadStart + payloadLen
      const nextOff = payloadEnd + AJR1_TRAILER_BYTES
      if (nextOff > buf.length) break

      // Only collect session header (0), request (1), and assistant response (3);
      // skip raw tool invocations/outputs (5, 6, 7, 8, 10).
      if (kind === 0 || kind === 1 || kind === 3) {
        const chunkStr = buf.subarray(payloadStart, payloadEnd).toString("utf8")
        const prev = grouped[grouped.length - 1]
        if (prev && prev.turn === turn && prev.kind === kind) {
          prev.chunks.push(chunkStr)
        } else {
          grouped.push({ turn, kind, chunks: [chunkStr] })
        }
      }
      off = nextOff
    }

    let sessionName: string | undefined = undefined
    let cwd: string | undefined = undefined
    const messages: Array<DesktopChatMessage> = []
    const seenUserTexts = new Set<string>()

    for (const g of grouped) {
      const payload = g.chunks.join("")
      if (g.kind === 0) {
        const hdrOpt = decodeJsonRecordOption(payload)
        if (Option.isSome(hdrOpt)) {
          const hdr = hdrOpt.value
          if (typeof hdr["session"] === "string" && hdr["session"].trim()) {
            sessionName = collapseLine(scrubChatSecrets(hdr["session"]), 100)
          }
          if (typeof hdr["cwd"] === "string" && hdr["cwd"].trim()) {
            cwd = collapseLine(scrubChatSecrets(hdr["cwd"]), 200)
          }
        }
      } else if (g.kind === 1) {
        if (payload.length > 512 * 1024) continue
        const reqOpt = decodeJsonRecordOption(payload)
        if (Option.isSome(reqOpt)) {
          const reqObj = reqOpt.value
          const userPrompts = extractAjrPromptMessagesFromRequest(reqObj)
          for (const prompt of userPrompts) {
            const scrubbed = clipText(scrubChatSecrets(prompt), MAX_MESSAGE_CHARS)
            if (!scrubbed) continue
            const dedupeKey = scrubbed.slice(0, 300)
            if (seenUserTexts.has(dedupeKey)) continue
            seenUserTexts.add(dedupeKey)
            messages.push({ role: "user", text: scrubbed })
          }
        }
      } else if (g.kind === 3) {
        const reply = extractAjrAssistantReply(payload)
        if (!reply) continue
        const scrubbed = clipText(scrubChatSecrets(reply), MAX_MESSAGE_CHARS)
        if (scrubbed) {
          messages.push({ role: "assistant", text: scrubbed })
        }
      }
    }

    return {
      ...(sessionName ? { sessionName } : {}),
      ...(cwd ? { cwd } : {}),
      messages
    }
  }

  // 2. Reject arbitrary non-AJR1 binary files
  if (isBinaryBuffer(buf)) return null

  // 3. JSON-lines `.ajr` format
  const text = buf.toString("utf8")
  let sessionName: string | undefined = undefined
  let cwd: string | undefined = undefined
  let title: string | undefined = undefined
  const messages: Array<DesktopChatMessage> = []

  for (const line of text.split("\n")) {
    const trimmed = line.trim()
    if (!trimmed || trimmed[0] !== "{") continue
    const decoded = decodeJsonRecordOption(trimmed)
    if (Option.isNone(decoded)) continue
    const obj = decoded.value

    if (typeof obj["session"] === "string" && obj["session"].trim() && !sessionName) {
      sessionName = collapseLine(scrubChatSecrets(obj["session"]), 100)
    }
    if (typeof obj["cwd"] === "string" && obj["cwd"].trim() && !cwd) {
      cwd = collapseLine(scrubChatSecrets(obj["cwd"]), 200)
    }
    if (typeof obj["title"] === "string" && obj["title"].trim() && !title) {
      title = collapseLine(scrubChatSecrets(obj["title"]), MAX_TITLE_CHARS)
    }

    const kind = String(obj["kind"] ?? obj["type"] ?? "").toLowerCase()
    const rawRole = String(obj["role"] ?? "").toLowerCase()
    let role: "user" | "assistant" | null = null

    if (
      rawRole === "user" ||
      kind === "user" ||
      kind === "user_message" ||
      kind === "user_input" ||
      kind === "prompt"
    ) {
      role = "user"
    } else if (
      rawRole === "assistant" ||
      rawRole === "model" ||
      kind === "assistant" ||
      kind === "assistant_message" ||
      kind === "planner_response" ||
      kind === "completed" ||
      kind === "reply"
    ) {
      role = "assistant"
    } else {
      continue
    }

    const rawText =
      extractTextFromContentField(obj["text"]) ||
      extractTextFromContentField(obj["content"]) ||
      extractTextFromContentField(obj["reply"]) ||
      extractTextFromContentField(obj["prompt"]) ||
      extractTextFromContentField(obj["message"])
    if (!rawText) continue

    const scrubbed = clipText(scrubChatSecrets(rawText), MAX_MESSAGE_CHARS)
    if (!scrubbed) continue
    const timestampMs =
      parseTimestampMs(obj["timestampMs"]) ??
      parseTimestampMs(obj["createdAtMs"]) ??
      parseTimestampMs(obj["createdMs"]) ??
      parseTimestampMs(obj["created_at"]) ??
      parseTimestampMs(obj["timestamp"])

    messages.push({
      role,
      text: scrubbed,
      ...(timestampMs !== undefined ? { timestampMs } : {})
    })
  }

  return {
    ...(sessionName ? { sessionName } : {}),
    ...(cwd ? { cwd } : {}),
    ...(title ? { title } : {}),
    messages
  }
}

export const readOpenAgentsChatEffect = (
  baseDir: string,
  chatIdRaw: string,
  opts?: { readonly maxBytes?: number | undefined }
): Effect.Effect<ParsedLocalChat | null, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const filename = normalizeOpenAgentsSessionFilename(chatIdRaw)
    if (!filename) return null
    const fileReal = yield* resolveContainedPathEffect(baseDir, filename)
    if (!fileReal) return null
    const statOpt = yield* fileSys.stat(fileReal).pipe(Effect.option)
    if (Option.isNone(statOpt) || statOpt.value.type !== "File" || Number(statOpt.value.size) <= 0) {
      return null
    }
    const buf = yield* readBoundedBufferEffect(fileReal, opts?.maxBytes ?? MAX_READ_BYTES)
    if (!buf) return null
    const parsed = parseOpenAgentsAjrBuffer(buf)
    if (!parsed || parsed.messages.length === 0) return null

    let updatedAtMs = Math.floor(infoMtimeMs(statOpt.value))
    for (const m of parsed.messages) {
      if (m.timestampMs !== undefined && m.timestampMs > updatedAtMs) updatedAtMs = m.timestampMs
    }
    const stem = filename.replace(/\.ajr$/, "")
    const firstUser = parsed.messages.find((m) => m.role === "user")
    const lastMsg = parsed.messages[parsed.messages.length - 1]
    const title =
      parsed.title ||
      (firstUser ? collapseLine(firstUser.text, MAX_TITLE_CHARS) : "") ||
      parsed.sessionName ||
      stem
    const preview = lastMsg ? collapseLine(lastMsg.text, MAX_PREVIEW_CHARS) : ""

    return {
      chatId: stem,
      source: "openagents" as const,
      title,
      preview,
      updatedAtMs,
      ...(parsed.sessionName ? { sessionName: parsed.sessionName } : {}),
      ...(parsed.cwd ? { cwd: parsed.cwd } : {}),
      artifacts: [],
      messages: parsed.messages
    }
  })

/**
 * Reads a single OpenAgents `.ajr` session file (`<baseDir>/<chatId>.ajr`).
 */
export const readOpenAgentsChat = (
  baseDir: string,
  chatIdRaw: string,
  opts?: { readonly maxBytes?: number | undefined }
): ParsedLocalChat | null =>
  runSyncWithPersistence(readOpenAgentsChatEffect(baseDir, chatIdRaw, opts))

const toSummary = (chat: ParsedLocalChat): DesktopChatSummary => ({
  chatId: chat.chatId,
  source: chat.source,
  title: chat.title,
  preview: chat.preview,
  updatedAtMs: chat.updatedAtMs,
  messageCount: chat.messages.length,
  ...(chat.artifacts.length > 0 ? { artifactCount: chat.artifacts.length } : {}),
  ...(chat.sessionName ? { sessionName: chat.sessionName } : {}),
  ...(chat.cwd ? { cwd: chat.cwd } : {})
})

const listAntigravityCandidatesEffect = (
  baseDir: string,
  maxScan: number
): Effect.Effect<ReadonlyArray<{ id: string; mtimeMs: number }>, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const namesOpt = yield* fileSys.readDirectory(baseDir).pipe(Effect.option)
    if (Option.isNone(namesOpt)) return []
    const candidates: Array<{ id: string; mtimeMs: number }> = []
    for (const name of namesOpt.value) {
      if (!isValidAntigravityChatId(name)) continue
      const dirPath = pathSvc.join(baseDir, name)
      const stOpt = yield* fileSys.stat(dirPath).pipe(
        Effect.tapError((err) => Effect.sync(() => recordNonFatalError("desktop-chat-history", err))),
        Effect.option
      )
      if (Option.isNone(stOpt) || stOpt.value.type !== "Directory") continue
      let mtimeMs = infoMtimeMs(stOpt.value)
      const transcriptPath = pathSvc.join(dirPath, ".system_generated", "logs", "transcript.jsonl")
      const tStatOpt = yield* fileSys.stat(transcriptPath).pipe(
        Effect.tapError((err) => Effect.sync(() => recordNonFatalError("desktop-chat-history", err))),
        Effect.option
      )
      if (Option.isSome(tStatOpt)) {
        const tMtime = infoMtimeMs(tStatOpt.value)
        if (tMtime > mtimeMs) mtimeMs = tMtime
      }
      candidates.push({ id: name, mtimeMs })
    }
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs)
    return candidates.slice(0, maxScan)
  })

const listOpenAgentsCandidatesEffect = (
  baseDir: string,
  maxScan: number
): Effect.Effect<ReadonlyArray<{ filename: string; mtimeMs: number }>, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const namesOpt = yield* fileSys.readDirectory(baseDir).pipe(Effect.option)
    if (Option.isNone(namesOpt)) return []
    const candidates: Array<{ filename: string; mtimeMs: number }> = []
    for (const name of namesOpt.value) {
      if (!name.endsWith(".ajr") || !normalizeOpenAgentsSessionFilename(name)) continue
      const stOpt = yield* fileSys.stat(pathSvc.join(baseDir, name)).pipe(
        Effect.tapError((err) => Effect.sync(() => recordNonFatalError("desktop-chat-history", err))),
        Effect.option
      )
      if (Option.isNone(stOpt) || stOpt.value.type !== "File" || Number(stOpt.value.size) <= 0) continue
      candidates.push({ filename: name, mtimeMs: infoMtimeMs(stOpt.value) })
    }
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs)
    return candidates.slice(0, maxScan)
  })

const buildMatchSnippet = (text: string, lowerQuery: string): string => {
  const lower = text.toLowerCase()
  const idx = lower.indexOf(lowerQuery)
  if (idx === -1) return collapseLine(text, MAX_PREVIEW_CHARS)
  const start = Math.max(0, idx - 80)
  const end = Math.min(text.length, idx + lowerQuery.length + 140)
  const slice = text.slice(start, end).replace(/\s+/g, " ").trim()
  const prefix = start > 0 ? "…" : ""
  const suffix = end < text.length ? "…" : ""
  return `${prefix}${slice}${suffix}`
}

const searchChatForQuery = (
  chat: ParsedLocalChat,
  lowerQuery: string
): { readonly matchCount: number; readonly matchSnippet: string } | null => {
  let matchCount = 0
  let firstSnippet = ""

  const checkField = (value: string): void => {
    if (!value) return
    const lower = value.toLowerCase()
    let pos = 0
    while (pos < lower.length) {
      const idx = lower.indexOf(lowerQuery, pos)
      if (idx === -1) break
      matchCount += 1
      if (!firstSnippet) firstSnippet = buildMatchSnippet(value, lowerQuery)
      pos = idx + lowerQuery.length
    }
  }

  checkField(chat.title)
  if (chat.sessionName) checkField(chat.sessionName)
  for (const art of chat.artifacts) {
    checkField(art.title)
    checkField(art.excerpt)
  }
  for (const msg of chat.messages) {
    checkField(msg.text)
  }

  if (matchCount === 0) return null
  return { matchCount, matchSnippet: firstSnippet || chat.preview }
}

const clampLimit = (raw: unknown): number => {
  const n = typeof raw === "number" ? raw : Number(raw)
  if (!Number.isFinite(n) || n <= 0) return DESKTOP_CHATS_DEFAULT_LIMIT
  return Math.max(1, Math.min(DESKTOP_CHATS_MAX_LIMIT, Math.floor(n)))
}

const clampTail = (raw: unknown): number => {
  const n = typeof raw === "number" ? raw : Number(raw)
  if (!Number.isFinite(n) || n <= 0) return DESKTOP_CHATS_DEFAULT_TAIL
  return Math.max(1, Math.min(DESKTOP_CHATS_MAX_TAIL, Math.floor(n)))
}

const clampMaxChars = (raw: unknown): number => {
  const n = typeof raw === "number" ? raw : Number(raw)
  if (!Number.isFinite(n) || n <= 0) return DESKTOP_CHATS_DEFAULT_MAX_CHARS
  return Math.max(256, Math.min(DESKTOP_CHATS_MAX_CHARS, Math.floor(n)))
}

const normalizeSource = (raw: unknown): DesktopChatsSource => {
  if (raw === "antigravity" || raw === "openagents" || raw === "claude" || raw === "all") return raw
  return "all"
}

const resolveBaseDirs = (
  opts?: DesktopChatsOptions
): { antigravityDir: string; openagentsDir: string; claudeDir: string; maxScanFiles: number } => {
  const home = os.homedir()
  const maxScanFiles =
    typeof opts?.maxScanFiles === "number" && Number.isFinite(opts.maxScanFiles) && opts.maxScanFiles > 0
      ? Math.min(500, Math.floor(opts.maxScanFiles))
      : DESKTOP_CHATS_DEFAULT_MAX_SCAN_FILES
  const hasExplicitOtherDir = opts?.antigravityDir !== undefined || opts?.openagentsDir !== undefined
  return {
    antigravityDir: opts?.antigravityDir ?? path.join(home, ".gemini", "antigravity", "brain"),
    openagentsDir: opts?.openagentsDir ?? path.join(home, ".openagents", "coder", "sessions"),
    claudeDir: opts?.claudeDir ?? (hasExplicitOtherDir ? "" : path.join(home, ".claude", "projects")),
    maxScanFiles
  }
}

const CLAUDE_ID_RE = /^[a-zA-Z0-9._-]{3,160}$/

const extractClaudeContentText = (content: unknown): string => {
  if (typeof content === "string") return content.trim()
  if (!Array.isArray(content)) return ""
  const parts: Array<string> = []
  for (const item of content) {
    if (typeof item === "string" && item.trim().length > 0) {
      parts.push(item.trim())
    } else if (
      item &&
      typeof item === "object" &&
      (item as Record<string, unknown>)["type"] === "text" &&
      typeof (item as Record<string, unknown>)["text"] === "string"
    ) {
      const t = String((item as Record<string, unknown>)["text"]).trim()
      if (t.length > 0) parts.push(t)
    }
  }
  return parts.join("\n").trim()
}

const listClaudeCandidatesEffect = (
  claudeDir: string,
  maxFiles: number
): Effect.Effect<
  ReadonlyArray<{ readonly chatId: string; readonly fullPath: string; readonly mtimeMs: number }>,
  never,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    if (!claudeDir || !(yield* fileSys.exists(claudeDir).pipe(Effect.orElseSucceed(() => false)))) return []
    const rootRealOpt = yield* fileSys.realPath(claudeDir).pipe(Effect.option)
    if (Option.isNone(rootRealOpt)) return []
    const rootReal = rootRealOpt.value
    const found: Array<{ readonly chatId: string; readonly fullPath: string; readonly mtimeMs: number }> = []
    const scanDir = (dir: string, depth: number): Effect.Effect<void, never> =>
      Effect.gen(function*() {
        if (depth > 2 || found.length >= maxFiles * 3) return
        const namesOpt = yield* fileSys.readDirectory(dir).pipe(Effect.option)
        if (Option.isNone(namesOpt)) return
        for (const name of namesOpt.value) {
          if (name.startsWith(".")) continue
          const full = pathSvc.join(dir, name)
          const realOpt = yield* fileSys.realPath(full).pipe(
            Effect.tapError((err) => Effect.sync(() => recordNonFatalError("desktop-chat-history", err))),
            Effect.option
          )
          if (Option.isNone(realOpt)) continue
          const real = realOpt.value
          if (real !== rootReal && !real.startsWith(`${rootReal}${pathSvc.sep}`)) continue
          const stOpt = yield* fileSys.stat(real).pipe(
            Effect.tapError((err) => Effect.sync(() => recordNonFatalError("desktop-chat-history", err))),
            Effect.option
          )
          if (Option.isNone(stOpt)) continue
          if (stOpt.value.type === "Directory") {
            yield* scanDir(real, depth + 1)
          } else if (stOpt.value.type === "File" && name.endsWith(".jsonl")) {
            const base = name.slice(0, -".jsonl".length)
            if (!CLAUDE_ID_RE.test(base)) continue
            found.push({ chatId: base, fullPath: real, mtimeMs: infoMtimeMs(stOpt.value) })
          }
        }
      })
    yield* scanDir(rootReal, 0)
    found.sort((a, b) => b.mtimeMs - a.mtimeMs)
    return found.slice(0, maxFiles)
  })

const readClaudeChatEffect = (
  claudeDir: string,
  fullPath: string,
  chatId: string,
  opts?: { readonly maxBytes?: number | undefined }
): Effect.Effect<ParsedLocalChat | null, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const rootRealOpt = yield* fileSys.realPath(claudeDir).pipe(Effect.option)
    const fileRealOpt = yield* fileSys.realPath(fullPath).pipe(Effect.option)
    if (Option.isNone(rootRealOpt) || Option.isNone(fileRealOpt)) return null
    const rootReal = rootRealOpt.value
    const fileReal = fileRealOpt.value
    if (!fileReal.startsWith(`${rootReal}${pathSvc.sep}`)) return null
    const stOpt = yield* fileSys.stat(fileReal).pipe(Effect.option)
    if (Option.isNone(stOpt)) return null
    const maxBytes = opts?.maxBytes ?? MAX_READ_BYTES
    const rawOpt = yield* fileSys.readFileString(fileReal).pipe(Effect.option)
    if (Option.isNone(rawOpt)) return null
    const raw = Number(stOpt.value.size) > maxBytes ? rawOpt.value.slice(-maxBytes) : rawOpt.value
    const messages: Array<DesktopChatMessage> = []
    let cwd: string | undefined
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed.startsWith("{")) continue
      const decoded = decodeJsonRecordOption(trimmed)
      if (Option.isNone(decoded)) continue
      const obj = decoded.value
      if (!cwd && typeof obj["cwd"] === "string" && obj["cwd"].trim().length > 0) {
        cwd = obj["cwd"].trim()
      }
      const rawType = obj["type"]
      const msgObj =
        obj["message"] && typeof obj["message"] === "object"
          ? (obj["message"] as Record<string, unknown>)
          : null
      const role =
        rawType === "user" || msgObj?.["role"] === "user"
          ? "user"
          : rawType === "assistant" || msgObj?.["role"] === "assistant"
            ? "assistant"
            : null
      if (!role) continue
      const extracted = extractClaudeContentText(msgObj?.["content"] ?? obj["content"])
      if (extracted.length === 0) continue
      const tsRaw = obj["timestamp"]
      const tsMs = typeof tsRaw === "string" ? Date.parse(tsRaw) : typeof tsRaw === "number" ? tsRaw : undefined
      messages.push({
        role,
        text: scrubChatSecrets(extracted).slice(0, MAX_MESSAGE_CHARS),
        ...(tsMs !== undefined && Number.isFinite(tsMs) ? { timestampMs: tsMs } : {})
      })
    }
    if (messages.length === 0) return null
    const firstUser = messages.find((m) => m.role === "user") ?? messages[0]!
    const title = firstUser.text.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE_CHARS) || chatId
    const lastMsg = messages[messages.length - 1]!
    return {
      chatId,
      source: "claude" as const,
      title,
      preview: lastMsg.text.replace(/\s+/g, " ").trim().slice(0, MAX_PREVIEW_CHARS),
      updatedAtMs: Math.round(infoMtimeMs(stOpt.value)),
      messages,
      artifacts: [],
      ...(cwd ? { cwd } : {})
    }
  })

/**
 * Parses an `__oa_chats__ <json>` command string into a validated request object.
 */
export const parseDesktopChatsCommand = (
  command: string
): { readonly ok: true; readonly request: DesktopChatsRequest } | { readonly ok: false; readonly error: string } => {
  if (typeof command !== "string" || !command.startsWith(DESKTOP_CHATS_COMMAND_PREFIX)) {
    return { ok: false, error: "Not a desktop chats command." }
  }
  const rawJson = command.slice(DESKTOP_CHATS_COMMAND_PREFIX.length).trim()
  if (!rawJson) {
    return { ok: false, error: "Missing JSON payload for desktop chats request." }
  }
  const parsedOpt = decodeJsonUnknownOption(rawJson)
  if (Option.isNone(parsedOpt)) {
    return { ok: false, error: "Malformed JSON payload for desktop chats request." }
  }
  const parsed = parsedOpt.value
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "Desktop chats payload must be a JSON object." }
  }
  const rec = parsed as Record<string, unknown>
  const action = rec["action"]
  if (action === "list") {
    return {
      ok: true,
      request: {
        action: "list",
        source: normalizeSource(rec["source"]),
        limit: clampLimit(rec["limit"])
      }
    }
  }
  if (action === "search") {
    const query = typeof rec["query"] === "string" ? rec["query"].trim() : ""
    if (!query) {
      return { ok: false, error: "Search action requires a non-empty query string." }
    }
    return {
      ok: true,
      request: {
        action: "search",
        query: query.slice(0, 200),
        source: normalizeSource(rec["source"]),
        limit: clampLimit(rec["limit"])
      }
    }
  }
  if (action === "read") {
    const chatId = typeof rec["chatId"] === "string" ? rec["chatId"].trim() : ""
    if (!chatId) {
      return { ok: false, error: "Read action requires a non-empty chatId." }
    }
    const source =
      rec["source"] === "antigravity" || rec["source"] === "openagents"
        ? rec["source"]
        : undefined
    return {
      ok: true,
      request: {
        action: "read",
        chatId,
        ...(source ? { source } : {}),
        tail: clampTail(rec["tail"]),
        maxChars: clampMaxChars(rec["maxChars"])
      }
    }
  }
  return { ok: false, error: `Unsupported desktop chats action: ${String(action ?? "")}` }
}

/**
 * Executes a read-only local chat history request (`list`, `search`, or `read`)
 * across Antigravity and OpenAgents Desktop local transcript stores.
 */
export const handleDesktopChatsRequestEffect = (
  req: DesktopChatsRequest,
  opts?: DesktopChatsOptions
): Effect.Effect<DesktopChatsResponse, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const { antigravityDir, claudeDir, openagentsDir, maxScanFiles } = resolveBaseDirs(opts)

    if (!req || typeof req !== "object") {
      return { ok: false as const, code: "invalid_request" as const, error: "Desktop chats request must be an object." }
    }

    if (req.action === "list") {
      const source = normalizeSource(req.source)
      const limit = clampLimit(req.limit)
      const summaries: Array<DesktopChatSummary> = []

      if (source === "all" || source === "antigravity") {
        let added = 0
        for (const c of yield* listAntigravityCandidatesEffect(antigravityDir, Math.max(limit * 3, 40))) {
          const chat = yield* readAntigravityChatEffect(antigravityDir, c.id, { maxBytes: MAX_SCAN_FILE_BYTES })
          if (!chat) continue
          summaries.push(toSummary(chat))
          if (++added >= limit) break
        }
      }
      if (source === "all" || source === "openagents") {
        let added = 0
        for (const c of yield* listOpenAgentsCandidatesEffect(openagentsDir, Math.max(limit * 3, 40))) {
          const chat = yield* readOpenAgentsChatEffect(openagentsDir, c.filename, { maxBytes: MAX_SCAN_FILE_BYTES })
          if (!chat) continue
          summaries.push(toSummary(chat))
          if (++added >= limit) break
        }
      }
      if (source === "all" || source === "claude") {
        let added = 0
        for (const c of yield* listClaudeCandidatesEffect(claudeDir, Math.max(limit * 3, 40))) {
          const chat = yield* readClaudeChatEffect(claudeDir, c.fullPath, c.chatId, { maxBytes: MAX_SCAN_FILE_BYTES })
          if (!chat) continue
          summaries.push(toSummary(chat))
          if (++added >= limit) break
        }
      }

      summaries.sort((a, b) => b.updatedAtMs - a.updatedAtMs)
      return { ok: true as const, action: "list" as const, source, chats: summaries.slice(0, limit) }
    }

    if (req.action === "search") {
      const query = typeof req.query === "string" ? req.query.trim().slice(0, 200) : ""
      if (!query) {
        return { ok: false as const, code: "invalid_request" as const, error: "Search query must be non-empty." }
      }
      const lowerQuery = query.toLowerCase()
      const source = normalizeSource(req.source)
      const limit = clampLimit(req.limit)
      const hits: Array<DesktopChatSearchHit> = []

      const collectHit = (chat: ParsedLocalChat | null): void => {
        if (!chat) return
        const found = searchChatForQuery(chat, lowerQuery)
        if (found) hits.push({ ...toSummary(chat), matchSnippet: found.matchSnippet, matchCount: found.matchCount })
      }

      if (source === "all" || source === "antigravity") {
        for (const c of yield* listAntigravityCandidatesEffect(antigravityDir, maxScanFiles)) {
          collectHit(yield* readAntigravityChatEffect(antigravityDir, c.id, { maxBytes: MAX_SCAN_FILE_BYTES }))
        }
      }
      if (source === "all" || source === "openagents") {
        for (const c of yield* listOpenAgentsCandidatesEffect(openagentsDir, maxScanFiles)) {
          collectHit(yield* readOpenAgentsChatEffect(openagentsDir, c.filename, { maxBytes: MAX_SCAN_FILE_BYTES }))
        }
      }
      if (source === "all" || source === "claude") {
        for (const c of yield* listClaudeCandidatesEffect(claudeDir, maxScanFiles)) {
          collectHit(yield* readClaudeChatEffect(claudeDir, c.fullPath, c.chatId, { maxBytes: MAX_SCAN_FILE_BYTES }))
        }
      }

      hits.sort((a, b) => b.updatedAtMs - a.updatedAtMs)
      return { ok: true as const, action: "search" as const, source, query, hits: hits.slice(0, limit) }
    }

    if (req.action === "read") {
      const rawChatId = typeof req.chatId === "string" ? req.chatId.trim() : ""
      const requestedSource =
        req.source === "antigravity" || req.source === "openagents" || req.source === "claude"
          ? req.source
          : undefined

      const validAg = isValidAntigravityChatId(rawChatId)
      const validOa = isValidOpenAgentsChatId(rawChatId)
      const validClaude = CLAUDE_ID_RE.test(rawChatId)
      if (
        (requestedSource === "antigravity" && !validAg) ||
        (requestedSource === "openagents" && !validOa) ||
        (requestedSource === "claude" && !validClaude) ||
        (!requestedSource && !validAg && !validOa && !validClaude)
      ) {
        return {
          ok: false as const,
          code: "invalid_chat_id" as const,
          error: `Invalid chat ID "${rawChatId}": illegal characters or path traversal rejected.`
        }
      }

      const findAndReadClaude = (): Effect.Effect<
        ParsedLocalChat | null,
        never,
        FileSystem.FileSystem | Path.Path
      > =>
        Effect.gen(function*() {
          if (!validClaude) return null
          const candidates = yield* listClaudeCandidatesEffect(claudeDir, maxScanFiles)
          const match = candidates.find((c) => c.chatId === rawChatId)
          return match ? yield* readClaudeChatEffect(claudeDir, match.fullPath, match.chatId) : null
        })

      let chat: ParsedLocalChat | null = null
      if (requestedSource === "antigravity") {
        chat = yield* readAntigravityChatEffect(antigravityDir, rawChatId)
      } else if (requestedSource === "openagents") {
        chat = yield* readOpenAgentsChatEffect(openagentsDir, rawChatId)
      } else if (requestedSource === "claude") {
        chat = yield* findAndReadClaude()
      } else {
        if (validAg) chat = yield* readAntigravityChatEffect(antigravityDir, rawChatId)
        if (!chat && validOa) chat = yield* readOpenAgentsChatEffect(openagentsDir, rawChatId)
        if (!chat && validClaude) chat = yield* findAndReadClaude()
      }

      if (!chat) {
        return { ok: false as const, code: "not_found" as const, error: `Local chat "${rawChatId}" was not found.` }
      }

      const tail = clampTail(req.tail)
      const maxChars = clampMaxChars(req.maxChars)
      const totalMessages = chat.messages.length
      const tailSlice = totalMessages > tail ? chat.messages.slice(totalMessages - tail) : [...chat.messages]
      let truncated = totalMessages > tail

      const keptReversed: Array<DesktopChatMessage> = []
      let usedChars = 0
      for (let i = tailSlice.length - 1; i >= 0; i--) {
        const msg = tailSlice[i]!
        const cost = msg.text.length + 24
        if (usedChars + cost <= maxChars) {
          keptReversed.push(msg)
          usedChars += cost
        } else {
          const remaining = maxChars - usedChars - 24
          if (keptReversed.length === 0 && remaining >= 64) {
            keptReversed.push({ ...msg, text: clipText(msg.text, remaining) })
            usedChars = maxChars
          }
          truncated = true
          break
        }
      }
      const messages = keptReversed.reverse()

      return {
        ok: true as const,
        action: "read" as const,
        chat: {
          chatId: chat.chatId,
          source: chat.source,
          title: chat.title,
          updatedAtMs: chat.updatedAtMs,
          totalMessages,
          returnedMessages: messages.length,
          truncated,
          ...(chat.sessionName ? { sessionName: chat.sessionName } : {}),
          ...(chat.cwd ? { cwd: chat.cwd } : {}),
          artifacts: chat.artifacts,
          messages
        }
      }
    }

    return { ok: false as const, code: "invalid_request" as const, error: "Unsupported desktop chats request action." }
  })

export const handleDesktopChatsRequestAsync = (
  req: DesktopChatsRequest,
  opts?: DesktopChatsOptions
): Promise<DesktopChatsResponse> =>
  Effect.runPromise(
    handleDesktopChatsRequestEffect(req, opts).pipe(Effect.provide(NodePersistenceLayer))
  )

export const handleDesktopChatsRequest = (
  req: DesktopChatsRequest,
  opts?: DesktopChatsOptions
): DesktopChatsResponse => runSyncWithPersistence(handleDesktopChatsRequestEffect(req, opts))
