import { Option, Schema } from "effect"

const JsonUnknownSchema = Schema.fromJsonString(Schema.Unknown)
const decodeJsonUnknownOption = Schema.decodeUnknownOption(JsonUnknownSchema)

/**
 * Base64 Tool-Output Media Stripping & Preview-Compacted Cold Thread Snapshots (`#14418`, Wave T3-N3).
 *
 * Implements:
 *   1. `stripStoredToolOutputMedia(item)` (`#49136`): strips inline `data:image/...;base64,...`,
 *      `data:application/pdf;base64,...`, and raw base64 image/PDF byte fields from stored or
 *      snapshot tool outputs whenever `viewedImagePath`, `filePath`, `path` (image/PDF/Read),
 *      or `fileId` (`file_*`) exists.
 *   2. `compactThreadSnapshotBodies(snapshot, opts)` (`#48506`, `#48522`): preview-compacts
 *      settled turns older than the active tail (`keepRecentTurns = 3` default) behind
 *      `WorkedForAnchor` summaries (`durationMs`, `toolCount`, `editedFiles[]`, `reasoningPreview`,
 *      `omittedBodyIds[]`), omitting raw command stdout, full settled reasoning, subagent
 *      transcripts, and inline file diffs from cold-open snapshots while preserving user prompts,
 *      final assistant prose, and recent/active turns.
 *   3. `hydrateSnapshotItemOnDemand(compactedSnapshot, source, target)`: restores omitted
 *      bodies for a single requested turn, message, tool row, reasoning block, or subagent item.
 */
import { foldCloudEventsToSnapshot, type CloudChatEvent } from "./cloud-wire.ts"
import type {
  ActivityItem,
  ChatMessage,
  FileAttachmentRef,
  ImageAttachment,
  SessionSnapshot,
  ToolCallEntry
} from "./wire.ts"

const MEDIA_MIME_KEYS = ["mimeType", "mime_type", "media_type", "contentType", "type"] as const
const MEDIA_BYTE_KEYS = new Set([
  "data",
  "blob",
  "base64",
  "bytes",
  "dataBase64",
  "imageBase64",
  "pdfBase64",
  "rawBase64"
])
const MAX_STRIP_DEPTH = 32
const MIN_BASE64_BODY_CHARS = 64

const DATA_URI_MEDIA_RE =
  /data:(?:image\/[a-zA-Z0-9.+-]+|application\/pdf|application\/octet-stream)(?:;[^,\s"')]*)?;base64,([A-Za-z0-9+/=\s]{32,})/gi
const INLINE_FILE_ID_RE = /(?:^|\/|\b)(file_[A-Za-z0-9_-]{4,})\b/
const BASE64_BODY_RE = /^[A-Za-z0-9+/_-]+={0,2}$/
const BASE64_FIELD_RE = /^[A-Za-z0-9+/_=-]+$/
const MEDIA_EXT_RE = /\.(?:png|jpe?g|webp|gif|svg|bmp|ico|avif|pdf)(?:$|[?#])/i
const DIFF_HEADER_FILE_RE = /^diff --git a\/([^\s]+) b\/([^\s]+)$/gm
const UNIFIED_PLUS_FILE_RE = /^\+\+\+ b\/([^\s]+)$/gm

type UnknownRecord = Record<string, unknown>

const isRecord = (v: unknown): v is UnknownRecord =>
  typeof v === "object" && v !== null && !Array.isArray(v)

export const computeDecodedBase64Bytes = (encoded: string): number => {
  const compact = encoded.replace(/\s+/g, "")
  let len = compact.length
  while (len > 0 && compact.charCodeAt(len - 1) === 0x3d) {
    len -= 1
  }
  return Math.max(0, Math.floor((len * 3) / 4))
}

const isBase64BodyString = (value: unknown, allowInternalPadding = false): value is string => {
  if (typeof value !== "string") return false
  const trimmed = value.trim()
  if (trimmed.length < MIN_BASE64_BODY_CHARS) return false
  if (DATA_URI_MEDIA_RE.test(trimmed)) {
    DATA_URI_MEDIA_RE.lastIndex = 0
    return true
  }
  DATA_URI_MEDIA_RE.lastIndex = 0
  const noWs = trimmed.replace(/\s+/g, "")
  if (noWs.length < MIN_BASE64_BODY_CHARS) return false
  return allowInternalPadding ? BASE64_FIELD_RE.test(noWs) : BASE64_BODY_RE.test(noWs)
}

const isMediaMimeValue = (value: unknown): boolean => {
  if (typeof value !== "string") return false
  const lower = value.trim().toLowerCase()
  return lower.startsWith("image/") || lower === "application/pdf"
}

const hasMediaMimeOnRecord = (rec: UnknownRecord): boolean =>
  MEDIA_MIME_KEYS.some((k) => isMediaMimeValue(rec[k]))

const isMediaContainerRecord = (rec: UnknownRecord, parentKey?: string): boolean => {
  const t = typeof rec["type"] === "string" ? rec["type"].toLowerCase() : ""
  if (t === "image" || t === "pdf" || t === "document" || t === "input_image" || t === "image_url") {
    return true
  }
  if (parentKey === "image" || parentKey === "pdf" || parentKey === "screenshot") return true
  if (hasMediaMimeOnRecord(rec)) return true
  if (rec["category"] === "image" || rec["category"] === "pdf") return true
  return false
}

const extractFileReferenceFromValue = (value: unknown, depth = 0): string | null => {
  if (depth > 8 || value === null || value === undefined) return null
  if (typeof value === "string") {
    const trimmed = value.trim()
    if (trimmed.length === 0) return null
    const fileMatch = INLINE_FILE_ID_RE.exec(trimmed)
    if (fileMatch?.[1]) return fileMatch[1]
    if (trimmed.startsWith("{") && trimmed.length <= 8_192) {
      const decoded = decodeJsonUnknownOption(trimmed)
      return Option.isSome(decoded) ? extractFileReferenceFromValue(decoded.value, depth + 1) : null
    }
    return null
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = extractFileReferenceFromValue(item, depth + 1)
      if (found) return found
    }
    return null
  }
  if (!isRecord(value)) return null

  for (const key of ["viewedImagePath", "filePath", "localPath"] as const) {
    const raw = value[key]
    if (typeof raw === "string" && raw.trim().length > 0) {
      return raw.trim()
    }
  }
  for (const key of ["fileId", "storageId", "uploadId", "id"] as const) {
    const raw = value[key]
    if (typeof raw === "string") {
      const trimmed = raw.trim()
      if (trimmed.startsWith("file_") && trimmed.length > 5) return trimmed
      if ((key === "storageId" || key === "uploadId") && trimmed.length > 0) return trimmed
    }
  }

  // Tool/activity/event path fields (`Read`, `view`, `read_pdf`, or media extension path)
  const rawPath = value["path"]
  if (typeof rawPath === "string" && rawPath.trim().length > 0) {
    const cleanPath = rawPath.trim()
    const kind = typeof value["kind"] === "string" ? value["kind"].toLowerCase() : ""
    const toolName = typeof value["toolName"] === "string" ? value["toolName"].toLowerCase() : ""
    if (
      kind === "view" ||
      toolName === "read" ||
      toolName === "view" ||
      toolName === "read_pdf" ||
      MEDIA_EXT_RE.test(cleanPath) ||
      cleanPath.startsWith("/") ||
      cleanPath.startsWith("./") ||
      cleanPath.startsWith("../")
    ) {
      return cleanPath
    }
  }

  // CloudChatEvent / CloudSyncEventInput `toolArgs` carrying path or JSON args
  const rawToolArgs = value["toolArgs"]
  if (typeof rawToolArgs === "string" && rawToolArgs.trim().length > 0) {
    const trimmedArgs = rawToolArgs.trim()
    const fromJson = extractFileReferenceFromValue(trimmedArgs, depth + 1)
    if (fromJson) return fromJson
    const toolName = typeof value["toolName"] === "string" ? value["toolName"].toLowerCase() : ""
    if (
      (toolName === "read" ||
        toolName === "view" ||
        toolName === "read_pdf" ||
        toolName === "screenshot" ||
        toolName === "view_image" ||
        MEDIA_EXT_RE.test(trimmedArgs)) &&
      !trimmedArgs.startsWith("{")
    ) {
      return trimmedArgs
    }
  }

  for (const nestedKey of ["output", "result", "content", "metadata", "args", "input"] as const) {
    if (nestedKey in value) {
      const found = extractFileReferenceFromValue(value[nestedKey], depth + 1)
      if (found) return found
    }
  }
  return null
}

export const findBackingMediaReference = (item: unknown): string | null =>
  extractFileReferenceFromValue(item, 0)

const stripBase64FromText = (raw: string, ref: string): string => {
  if (!raw || raw.length < 40) return raw

  // If the text is a JSON payload (e.g. serialized MCP/dynamic tool result), strip structured fields first.
  const trimmed = raw.trim()
  if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
    const decoded = decodeJsonUnknownOption(trimmed)
    if (Option.isSome(decoded)) {
      const parsed = decoded.value
      const stripped = stripStructuredValue(parsed, undefined, ref, 0, true)
      if (stripped !== parsed) {
        return JSON.stringify(stripped)
      }
    }
  }

  let changed = false
  let next = raw.replace(DATA_URI_MEDIA_RE, (_full, b64Group: string) => {
    changed = true
    const bytes = computeDecodedBase64Bytes(b64Group)
    return `[media-stripped ref=${ref} bytes=${bytes}]`
  })
  DATA_URI_MEDIA_RE.lastIndex = 0

  // Also strip standalone raw base64 PNG/JPEG/GIF/WEBP/PDF blocks when a file reference exists.
  const trimmedNext = next.trim()
  if (
    trimmedNext.length >= 96 &&
    BASE64_BODY_RE.test(trimmedNext.replace(/\s+/g, "")) &&
    (trimmedNext.startsWith("iVBORw0KGgo") ||
      trimmedNext.startsWith("/9j/") ||
      trimmedNext.startsWith("R0lGOD") ||
      trimmedNext.startsWith("UklGR") ||
      trimmedNext.startsWith("JVBERi0") ||
      MEDIA_EXT_RE.test(ref) ||
      ref.startsWith("file_"))
  ) {
    const bytes = computeDecodedBase64Bytes(trimmedNext)
    next = `[media-stripped ref=${ref} bytes=${bytes}]`
    changed = true
  }

  return changed ? next : raw
}

const stripStructuredValue = (
  value: unknown,
  parentKey: string | undefined,
  ref: string,
  depth: number,
  insideToolOutput: boolean
): unknown => {
  if (depth > MAX_STRIP_DEPTH || value === null || value === undefined) return value

  if (typeof value === "string") {
    if (!insideToolOutput) return value
    return stripBase64FromText(value, ref)
  }

  if (Array.isArray(value)) {
    let copy: Array<unknown> | undefined = undefined
    for (let i = 0; i < value.length; i += 1) {
      const elem = value[i]
      const elemRef = extractFileReferenceFromValue(elem, depth + 1) ?? ref
      const stripped = stripStructuredValue(elem, undefined, elemRef, depth + 1, insideToolOutput)
      if (stripped !== elem) {
        copy ??= value.slice()
        copy[i] = stripped
      }
    }
    return copy ?? value
  }

  if (!isRecord(value)) return value

  const localRef = extractFileReferenceFromValue(value, depth + 1) ?? ref
  const mediaContainer = isMediaContainerRecord(value, parentKey)
  let next: UnknownRecord | undefined = undefined
  let strippedBytes: number | undefined = undefined

  for (const key of Object.keys(value)) {
    const entry = value[key]

    // Direct base64 byte fields on media/file records
    if (
      (mediaContainer || key === "dataBase64" || key === "imageBase64" || key === "pdfBase64") &&
      MEDIA_BYTE_KEYS.has(key) &&
      typeof entry === "string" &&
      entry.length > 0 &&
      (isBase64BodyString(entry, true) || DATA_URI_MEDIA_RE.test(entry))
    ) {
      DATA_URI_MEDIA_RE.lastIndex = 0
      const dataUriMatch = /^data:[^;]+(?:;[^,]*)?;base64,([\s\S]+)$/i.exec(entry.trim())
      const rawB64 = dataUriMatch?.[1] ?? entry
      strippedBytes = computeDecodedBase64Bytes(rawB64)
      next ??= { ...value }
      delete next[key]
      continue
    }
    DATA_URI_MEDIA_RE.lastIndex = 0

    // `image_url: { url: "data:image/png;base64,..." }`
    if (
      (mediaContainer || key === "url" || key === "uri") &&
      typeof entry === "string" &&
      DATA_URI_MEDIA_RE.test(entry)
    ) {
      DATA_URI_MEDIA_RE.lastIndex = 0
      const strippedStr = stripBase64FromText(entry, localRef)
      if (strippedStr !== entry) {
        next ??= { ...value }
        next[key] = strippedStr
        continue
      }
    }
    DATA_URI_MEDIA_RE.lastIndex = 0

    // String payload columns (`text`, `output`, `diff`)
    if (
      (key === "output" || key === "text" || key === "diff") &&
      typeof entry === "string"
    ) {
      const strippedStr = stripBase64FromText(entry, localRef)
      if (strippedStr !== entry) {
        next ??= { ...value }
        next[key] = strippedStr
        continue
      }
    }

    const childInsideOutput =
      insideToolOutput ||
      key === "output" ||
      key === "result" ||
      key === "content" ||
      key === "tools" ||
      key === "activity" ||
      key === "fileAttachments"
    const strippedChild = stripStructuredValue(
      entry,
      key,
      localRef,
      depth + 1,
      childInsideOutput
    )
    if (strippedChild !== entry) {
      next ??= { ...value }
      next[key] = strippedChild
    }
  }

  if (next !== undefined && strippedBytes !== undefined && next["sizeBytes"] === undefined) {
    next["sizeBytes"] = strippedBytes
  }
  return next ?? value
}

/**
 * Strips inline `data:image/...;base64,...`, `data:application/pdf;base64,...`, and raw base64
 * image/PDF byte fields from stored/snapshot tool outputs whenever `viewedImagePath`, `filePath`,
 * `path` (Read/view/media), or `fileId` (`file_*` / `storageId`) exists (`#49136`).
 *
 * Returns the original `item` reference unchanged when no backing file reference exists or
 * nothing needed stripping.
 */
export const stripStoredToolOutputMedia = <T>(item: T): T => {
  if (typeof item !== "object" || item === null) return item
  const ref = findBackingMediaReference(item)
  if (ref === null) return item
  return stripStructuredValue(item, undefined, ref, 0, true) as T
}

/**
 * Counts inline base64 media bytes (`data:image|pdf...;base64,...` and raw media byte fields)
 * anywhere inside a serialized or in-memory snapshot structure. Used by tests & `wire-bench`
 * to assert `0` inline base64 media bytes in compacted snapshots.
 */
export const countInlineBase64MediaBytes = (value: unknown, depth = 0): number => {
  if (depth > MAX_STRIP_DEPTH || value === null || value === undefined) return 0
  if (typeof value === "string") {
    let bytes = 0
    let m: RegExpExecArray | null
    DATA_URI_MEDIA_RE.lastIndex = 0
    while ((m = DATA_URI_MEDIA_RE.exec(value)) !== null) {
      if (m[1]) bytes += Buffer.byteLength(m[1], "utf8")
    }
    DATA_URI_MEDIA_RE.lastIndex = 0
    const trimmed = value.trim()
    if (
      bytes === 0 &&
      trimmed.length >= 96 &&
      BASE64_BODY_RE.test(trimmed.replace(/\s+/g, "")) &&
      (trimmed.startsWith("iVBORw0KGgo") ||
        trimmed.startsWith("/9j/") ||
        trimmed.startsWith("R0lGOD") ||
        trimmed.startsWith("UklGR") ||
        trimmed.startsWith("JVBERi0"))
    ) {
      bytes += Buffer.byteLength(trimmed, "utf8")
    }
    if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
      const decoded = decodeJsonUnknownOption(trimmed)
      if (Option.isSome(decoded)) {
        bytes += countInlineBase64MediaBytes(decoded.value, depth + 1)
      }
    }
    return bytes
  }
  if (Array.isArray(value)) {
    let sum = 0
    for (const item of value) sum += countInlineBase64MediaBytes(item, depth + 1)
    return sum
  }
  if (!isRecord(value)) return 0

  const mediaContainer = isMediaContainerRecord(value)
  let sum = 0
  for (const key of Object.keys(value)) {
    const entry = value[key]
    if (
      (mediaContainer || key === "dataBase64" || key === "imageBase64" || key === "pdfBase64") &&
      MEDIA_BYTE_KEYS.has(key) &&
      typeof entry === "string" &&
      isBase64BodyString(entry, true)
    ) {
      sum += Buffer.byteLength(entry, "utf8")
      continue
    }
    sum += countInlineBase64MediaBytes(entry, depth + 1)
  }
  return sum
}

// ---- Settled-Turn Snapshot Preview Compaction & On-Demand Hydration (#48506, #48522) ----

export interface WorkedForAnchor {
  readonly turn: number
  readonly messageId: string
  readonly label: string
  readonly durationMs: number
  readonly toolCount: number
  readonly editedFiles: ReadonlyArray<string>
  readonly reasoningPreview: string
  readonly omittedBodyIds: ReadonlyArray<string>
}

export type CompactableChatMessage = ChatMessage & {
  readonly workedFor?: WorkedForAnchor | undefined
}

export interface SnapshotCompactionSummary {
  readonly keepRecentTurns: number
  readonly totalTurns: number
  readonly compactedTurnCount: number
  readonly omittedBodyCount: number
}

export type CompactedThreadSnapshot = Omit<SessionSnapshot, "messages"> & {
  readonly messages: ReadonlyArray<CompactableChatMessage>
  readonly workedForAnchors: ReadonlyArray<WorkedForAnchor>
  readonly compaction: SnapshotCompactionSummary
}

export interface CompactThreadSnapshotOptions {
  readonly keepRecentTurns?: number | undefined
  readonly maxReasoningPreviewChars?: number | undefined
  /** Strip inline base64 on user `ImageAttachment`s in compacted settled turns when `previewData` or id exists. */
  readonly stripSettledAttachmentData?: boolean | undefined
}

const buildReasoningPreview = (raw: string, maxChars: number): string => {
  const single = raw.replace(/\s+/g, " ").trim()
  if (single.length <= maxChars) return single
  return `${single.slice(0, Math.max(16, maxChars - 1)).trimEnd()}…`
}

const extractEditedFilesFromMessage = (msg: ChatMessage): ReadonlyArray<string> => {
  const files = new Set<string>()
  const addPath = (candidate: string | undefined) => {
    if (!candidate) return
    const clean = candidate.trim().replace(/^["']|["']$/g, "")
    if (clean.length > 0 && !clean.includes("\n") && clean.length <= 260) {
      files.add(clean)
    }
  }

  const scanPatch = (text: string | undefined) => {
    if (!text || (!text.includes("diff --git ") && !text.includes("+++ b/"))) return
    DIFF_HEADER_FILE_RE.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = DIFF_HEADER_FILE_RE.exec(text)) !== null) {
      addPath(m[2] ?? m[1])
    }
    DIFF_HEADER_FILE_RE.lastIndex = 0
    UNIFIED_PLUS_FILE_RE.lastIndex = 0
    while ((m = UNIFIED_PLUS_FILE_RE.exec(text)) !== null) {
      if (m[1] && m[1] !== "/dev/null") addPath(m[1])
    }
    UNIFIED_PLUS_FILE_RE.lastIndex = 0
  }

  const scanCommand = (cmd: string | undefined, pathField?: string) => {
    if (pathField && cmd && /^(?:edit|write|patch|apply_patch|multiedit)\b/i.test(cmd.trim())) {
      addPath(pathField)
    }
    if (!cmd) return
    const m = /^(?:Edit|Write|Patch|Update)\s+([^\s]+)/i.exec(cmd.trim())
    if (m?.[1]) addPath(m[1])
  }

  for (const tool of msg.tools) {
    scanCommand(tool.command, tool.path)
    scanPatch(tool.output)
  }
  for (const act of msg.activity ?? []) {
    scanCommand(act.command, act.path)
    scanPatch(act.output)
  }

  return Array.from(files)
}

const formatWorkedForLabel = (durationMs: number, toolCount: number): string => {
  if (durationMs >= 1000) {
    const secs = Math.max(1, Math.round(durationMs / 1000))
    if (secs < 60) return `Worked for ${secs}s`
    const mins = Math.floor(secs / 60)
    const rem = secs % 60
    return rem > 0 ? `Worked for ${mins}m ${rem}s` : `Worked for ${mins}m`
  }
  return toolCount > 0
    ? `Worked (${toolCount} ${toolCount === 1 ? "tool" : "tools"})`
    : "Worked"
}

const stripUserMessageMedia = (
  msg: ChatMessage,
  stripAttachments: boolean
): ChatMessage => {
  let nextAttachments: ReadonlyArray<ImageAttachment> | undefined = msg.attachments
  if (msg.attachments && msg.attachments.length > 0 && stripAttachments) {
    nextAttachments = msg.attachments.map((att) => ({
      ...att,
      sizeBytes: att.sizeBytes ?? computeDecodedBase64Bytes(att.data.replace(/^data:[^,]+,/, "")),
      data: "",
      ...(att.previewData !== undefined ? { previewData: "" } : {})
    }))
  }

  let nextFileAttachments: ReadonlyArray<FileAttachmentRef> | undefined = msg.fileAttachments
  if (msg.fileAttachments && msg.fileAttachments.length > 0) {
    nextFileAttachments = msg.fileAttachments.map((fa) => {
      if (fa.dataBase64 && (fa.storageId || fa.uploadId || fa.id.startsWith("file_"))) {
        const { dataBase64: _dropped, ...rest } = fa
        return rest
      }
      return fa
    })
  }

  const nextText =
    (msg.fileAttachments?.some((fa) => Boolean(fa.storageId || fa.uploadId || fa.id.startsWith("file_"))) ?? false)
      ? stripBase64FromText(msg.text, msg.fileAttachments?.[0]?.storageId ?? msg.fileAttachments?.[0]?.id ?? "file_attachment")
      : msg.text

  if (
    nextAttachments === msg.attachments &&
    nextFileAttachments === msg.fileAttachments &&
    nextText === msg.text
  ) {
    return msg
  }

  return {
    ...msg,
    text: nextText,
    ...(nextAttachments !== undefined ? { attachments: [...nextAttachments] } : {}),
    ...(nextFileAttachments !== undefined ? { fileAttachments: [...nextFileAttachments] } : {})
  }
}

const stripAssistantMessageMediaOnly = (msg: ChatMessage): ChatMessage => {
  let toolsChanged = false
  const nextTools: Array<ToolCallEntry> = msg.tools.map((tool) => {
    const stripped = stripStoredToolOutputMedia(tool)
    if (stripped !== tool) toolsChanged = true
    return stripped
  })

  let activityChanged = false
  const nextActivity: Array<ActivityItem> | undefined = msg.activity?.map((act) => {
    const stripped = stripStoredToolOutputMedia(act)
    if (stripped !== act) activityChanged = true
    return stripped
  })

  if (!toolsChanged && !activityChanged) return msg
  return {
    ...msg,
    tools: toolsChanged ? nextTools : msg.tools,
    ...(nextActivity !== undefined ? { activity: activityChanged ? nextActivity : msg.activity } : {})
  }
}

/**
 * Preview-compacts settled turns older than the active tail (`keepRecentTurns = 3` default)
 * behind `WorkedForAnchor` summaries, while stripping backed base64 media across ALL turns.
 */
export const compactThreadSnapshotBodies = (
  snapshot: SessionSnapshot,
  opts?: CompactThreadSnapshotOptions
): CompactedThreadSnapshot => {
  const keepRecentTurns = Math.max(0, Math.trunc(opts?.keepRecentTurns ?? 3))
  const maxReasoningPreviewChars = Math.max(32, Math.trunc(opts?.maxReasoningPreviewChars ?? 140))
  const stripSettledAttachments = opts?.stripSettledAttachmentData ?? true

  const distinctTurns: Array<number> = []
  const streamingTurns = new Set<number>()
  for (const msg of snapshot.messages) {
    if (!distinctTurns.includes(msg.turn)) distinctTurns.push(msg.turn)
    if (msg.streaming) streamingTurns.add(msg.turn)
  }
  if (
    (snapshot.status === "running" || snapshot.status === "waiting_approval") &&
    snapshot.activeTurn > 0
  ) {
    streamingTurns.add(snapshot.activeTurn)
  }

  const keptTurns = new Set<number>(streamingTurns)
  const tailSlice = keepRecentTurns > 0 ? distinctTurns.slice(-keepRecentTurns) : []
  for (const t of tailSlice) keptTurns.add(t)

  const workedForAnchors: Array<WorkedForAnchor> = []
  const compactedTurnSet = new Set<number>()
  let omittedBodyCount = 0

  const nextMessages: Array<CompactableChatMessage> = snapshot.messages.map((msg) => {
    const isRecentOrActive = keptTurns.has(msg.turn) || msg.streaming
    if (msg.role === "user") {
      return stripUserMessageMedia(msg, !isRecentOrActive && stripSettledAttachments)
    }

    if (isRecentOrActive) {
      return stripAssistantMessageMediaOnly(msg)
    }

    // Older settled assistant message -> compact behind WorkedForAnchor
    compactedTurnSet.add(msg.turn)
    const omittedBodyIds: Array<string> = []

    const rawThinking =
      msg.thinking.trim().length > 0
        ? msg.thinking
        : (msg.activity
            ?.filter((a) => a.kind === "thought" && a.text)
            .map((a) => a.text!)
            .join(" ") ?? "")
    const reasoningPreview = buildReasoningPreview(rawThinking, maxReasoningPreviewChars)
    if (msg.thinking.length > 0) {
      omittedBodyIds.push(`${msg.id}:thinking`)
    }

    const compactedTools: Array<ToolCallEntry> = msg.tools.map((tool) => {
      if (tool.output.length > 0) {
        omittedBodyIds.push(tool.id)
        return { ...tool, output: "" }
      }
      return tool
    })

    const compactedActivity: Array<ActivityItem> | undefined = msg.activity?.map((act) => {
      if (act.kind === "thought") {
        if (act.text && act.text.length > 0) {
          omittedBodyIds.push(act.id)
        }
        const { text: _omittedText, output: _omittedOut, ...rest } = act
        return rest
      }
      if (act.kind === "subagent") {
        if ((act.output && act.output.length > 0) || (act.text && act.text.length > 0)) {
          omittedBodyIds.push(act.id)
        }
        const { output: _omittedOut, text: _omittedText, ...rest } = act
        return rest
      }
      if (act.output && act.output.length > 0) {
        if (!omittedBodyIds.includes(act.id)) {
          omittedBodyIds.push(act.id)
        }
        const { output: _omittedOut, ...rest } = act
        return rest
      }
      return act
    })

    const activityDurationSum = (msg.activity ?? []).reduce(
      (acc, a) => acc + (a.durationMs ?? 0),
      0
    )
    const statsDuration = msg.stats ? msg.stats.ttftMs + msg.stats.decodeMs : 0
    const durationMs =
      msg.durationMs !== undefined && msg.durationMs > 0
        ? msg.durationMs
        : activityDurationSum > 0
          ? activityDurationSum
          : statsDuration

    const activityToolCount = (msg.activity ?? []).filter(
      (a) => a.kind === "command" || a.kind === "view" || a.kind === "subagent"
    ).length
    const toolCount = Math.max(msg.tools.length, activityToolCount)
    const editedFiles = extractEditedFilesFromMessage(msg)

    const anchor: WorkedForAnchor = {
      turn: msg.turn,
      messageId: msg.id,
      label: formatWorkedForLabel(durationMs, toolCount),
      durationMs,
      toolCount,
      editedFiles,
      reasoningPreview,
      omittedBodyIds
    }
    workedForAnchors.push(anchor)
    omittedBodyCount += omittedBodyIds.length

    return {
      ...msg,
      thinking: "",
      tools: compactedTools,
      ...(compactedActivity !== undefined ? { activity: compactedActivity } : {}),
      workedFor: anchor
    }
  })

  return {
    ...snapshot,
    messages: nextMessages,
    workedForAnchors,
    compaction: {
      keepRecentTurns,
      totalTurns: distinctTurns.length,
      compactedTurnCount: compactedTurnSet.size,
      omittedBodyCount
    }
  }
}

export interface HydrateSnapshotTarget {
  /** Hydrate an entire settled turn by 1-based turn number. */
  readonly turn?: number | undefined
  /** Hydrate an entire assistant message (`msg-N`). */
  readonly messageId?: string | undefined
  /** Hydrate a single omitted item ID (`tool-N`, `msg-N:thinking`, or activity ID). */
  readonly itemId?: string | undefined
  /** Keep backing-file base64 media stripped on hydration (default `true`). */
  readonly stripMedia?: boolean | undefined
}

const resolveFullSnapshot = (
  sessionId: string,
  source: SessionSnapshot | ReadonlyArray<CloudChatEvent>
): SessionSnapshot =>
  Array.isArray(source)
    ? foldCloudEventsToSnapshot(sessionId, null, source as ReadonlyArray<CloudChatEvent>)
    : (source as SessionSnapshot)

/**
 * Hydrates a single omitted body item (`tool-N`, `msg-N:thinking`, activity ID) or full turn/message
 * on demand into a `CompactedThreadSnapshot` without re-inflating other settled turns (`#48506`).
 */
export const hydrateSnapshotItemOnDemand = (
  compacted: CompactedThreadSnapshot,
  source: SessionSnapshot | ReadonlyArray<CloudChatEvent>,
  target: HydrateSnapshotTarget
): CompactedThreadSnapshot => {
  const full = resolveFullSnapshot(compacted.sessionId, source)
  const stripMedia = target.stripMedia !== false

  const fullById = new Map<string, ChatMessage>()
  const fullAssistantByTurn = new Map<number, ChatMessage>()
  for (const m of full.messages) {
    fullById.set(m.id, m)
    if (m.role === "assistant") fullAssistantByTurn.set(m.turn, m)
  }

  let hydratedAny = false
  const updatedAnchors: Array<WorkedForAnchor> = []

  const nextMessages: Array<CompactableChatMessage> = compacted.messages.map((msg) => {
    if (msg.role !== "assistant") return msg
    const fullMsgRaw = fullById.get(msg.id) ?? fullAssistantByTurn.get(msg.turn)
    if (!fullMsgRaw) {
      if (msg.workedFor) updatedAnchors.push(msg.workedFor)
      return msg
    }
    const fullMsg = stripMedia ? stripAssistantMessageMediaOnly(fullMsgRaw) : fullMsgRaw

    const hydrateWholeMessage =
      (target.turn !== undefined && msg.turn === target.turn) ||
      (target.messageId !== undefined && msg.id === target.messageId)

    if (hydrateWholeMessage) {
      hydratedAny = true
      return fullMsg
    }

    if (target.itemId === undefined) {
      if (msg.workedFor) updatedAnchors.push(msg.workedFor)
      return msg
    }

    const wantId = target.itemId
    let nextThinking = msg.thinking
    let matchedItem = false

    if (wantId === `${msg.id}:thinking`) {
      nextThinking = fullMsg.thinking
      matchedItem = true
    }

    const fullToolsById = new Map(fullMsg.tools.map((t) => [t.id, t]))
    const nextTools = msg.tools.map((t) => {
      if (t.id === wantId && fullToolsById.has(wantId)) {
        matchedItem = true
        return fullToolsById.get(wantId)!
      }
      return t
    })

    const fullActById = new Map((fullMsg.activity ?? []).map((a) => [a.id, a]))
    const nextActivity = msg.activity?.map((a) => {
      if (a.id === wantId && fullActById.has(wantId)) {
        matchedItem = true
        return fullActById.get(wantId)!
      }
      return a
    })

    if (!matchedItem) {
      if (msg.workedFor) updatedAnchors.push(msg.workedFor)
      return msg
    }

    hydratedAny = true
    const remainingOmitted = (msg.workedFor?.omittedBodyIds ?? []).filter((id) => id !== wantId)
    const nextAnchor =
      msg.workedFor && remainingOmitted.length > 0
        ? { ...msg.workedFor, omittedBodyIds: remainingOmitted }
        : undefined
    if (nextAnchor) updatedAnchors.push(nextAnchor)

    const { workedFor: _prevAnchor, ...restMsg } = msg
    return {
      ...restMsg,
      thinking: nextThinking,
      tools: nextTools,
      ...(nextActivity !== undefined ? { activity: nextActivity } : {}),
      ...(nextAnchor !== undefined ? { workedFor: nextAnchor } : {})
    }
  })

  if (!hydratedAny) return compacted

  const remainingOmittedCount = updatedAnchors.reduce(
    (sum, a) => sum + a.omittedBodyIds.length,
    0
  )
  const remainingCompactedTurns = new Set(updatedAnchors.map((a) => a.turn)).size

  return {
    ...compacted,
    messages: nextMessages,
    workedForAnchors: updatedAnchors,
    compaction: {
      ...compacted.compaction,
      compactedTurnCount: remainingCompactedTurns,
      omittedBodyCount: remainingOmittedCount
    }
  }
}
