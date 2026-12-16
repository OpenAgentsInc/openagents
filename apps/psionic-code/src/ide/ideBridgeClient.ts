/**
 * Layer 3 — Loopback WebSocket / SSE MCP IDE Bridge Client (`R2-25` / `S6-42..44`).
 *
 * Connects strictly over local loopback (`127.0.0.1` / `localhost` / `[::1]`) to a
 * discovered local IDE companion server using either:
 * - Zero-dependency RFC 6455 WebSocket transport (`ws://127.0.0.1:<port>/...`)
 * - Server-Sent Events + HTTP POST JSON-RPC 2.0 transport (`http://127.0.0.1:<port>/sse`)
 *
 * Sends both `x-ide-auth-token` and `x-claude-code-ide-authorization` headers on
 * every handshake and RPC request. Supports MCP `tools/call` and direct JSON-RPC
 * methods for:
 * - `getCurrentSelection`
 * - `getOpenEditors`
 * - `getDiagnostics`
 * - `openFile`
 * - `openDiff` (native IDE diff preview with accept/reject/edited content feedback)
 * - `closeDiff`
 * Plus live notification subscriptions (`selection_changed`, `diagnostics_changed`),
 * exponential-backoff reconnect, clean `disconnect()`, and idempotent `dispose()`.
 */
import crypto from "node:crypto"
import http from "node:http"
import type { Socket } from "node:net"
import { fileURLToPath } from "node:url"
import { isStrictLoopbackHost, isStrictLoopbackUrl } from "../runtime/loopback.ts"
import {
  formatLoopbackHostForUrl,
  isStrictLoopbackIdeUrl,
  isValidTcpPort,
  type DiscoveredIdeCompanion,
  type IdeTransportKind
} from "./lockfileDiscovery.ts"

const WS_MAGIC_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
const DEFAULT_CONNECT_TIMEOUT_MS = 5_000
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000
const DEFAULT_RECONNECT_BASE_MS = 500
const DEFAULT_RECONNECT_MAX_MS = 15_000
const DEFAULT_MAX_RECONNECT_ATTEMPTS = 8
const DEFAULT_MAX_MESSAGE_BYTES = 16 * 1024 * 1024

export const IDE_AUTH_HEADER_PRIMARY = "x-ide-auth-token"
export const IDE_AUTH_HEADER_COMPAT = "x-claude-code-ide-authorization"

export type IdeBridgeConnectionState =
  | "disconnected"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "disposed"

export type IdeRpcCallStyle = "mcp-tools" | "direct" | "auto"

export type IdeDiagnosticSeverity = "error" | "warning" | "info" | "hint"

export interface IdePosition {
  /** 1-based line number. */
  readonly line: number
  /** 1-based column/character offset. */
  readonly character: number
}

export interface IdeRange {
  readonly start: IdePosition
  readonly end: IdePosition
}

export interface IdeSelection {
  readonly filePath: string
  readonly uri?: string | undefined
  readonly text: string
  readonly range?: IdeRange | undefined
  readonly isEmpty: boolean
  readonly languageId?: string | undefined
  readonly updatedAtMs: number
}

export interface IdeOpenEditor {
  readonly filePath: string
  readonly uri?: string | undefined
  readonly label?: string | undefined
  readonly isActive: boolean
  readonly isDirty: boolean
  readonly languageId?: string | undefined
}

export interface IdeDiagnosticItem {
  readonly message: string
  readonly severity: IdeDiagnosticSeverity
  /** 1-based line number. */
  readonly line: number
  /** 1-based column number. */
  readonly character: number
  readonly endLine?: number | undefined
  readonly endCharacter?: number | undefined
  readonly source?: string | undefined
  readonly code?: string | undefined
}

export interface IdeFileDiagnostics {
  readonly filePath: string
  readonly uri?: string | undefined
  readonly diagnostics: ReadonlyArray<IdeDiagnosticItem>
}

export interface IdeOpenFileParams {
  readonly filePath: string
  readonly startLine?: number | undefined
  readonly endLine?: number | undefined
  readonly startText?: string | undefined
  readonly endText?: string | undefined
  readonly preview?: boolean | undefined
  readonly makeFrontmost?: boolean | undefined
}

export interface IdeOpenFileResult {
  readonly ok: boolean
  readonly filePath: string
  readonly message?: string | undefined
}

export interface IdeOpenDiffParams {
  readonly oldFilePath: string
  readonly newFilePath?: string | undefined
  readonly newFileContents: string
  readonly tabName?: string | undefined
}

export interface IdeOpenDiffResult {
  readonly status: "accepted" | "rejected" | "opened" | "error"
  readonly tabName?: string | undefined
  readonly finalContents?: string | undefined
  readonly message?: string | undefined
}

export interface IdeCloseDiffParams {
  readonly tabName?: string | undefined
  readonly diffId?: string | undefined
}

export interface IdeCloseDiffResult {
  readonly ok: boolean
  readonly closed: number
  readonly message?: string | undefined
}

export interface IdeBridgeNotification {
  readonly method: string
  readonly params: unknown
}

export interface IdeBridgeStateChangeEvent {
  readonly previousState: IdeBridgeConnectionState
  readonly state: IdeBridgeConnectionState
  readonly transport?: "ws" | "sse" | undefined
  readonly error?: string | undefined
  readonly attempt?: number | undefined
}

export interface IdeBridgeTarget {
  readonly host?: string | undefined
  readonly port?: number | undefined
  readonly wsUrl?: string | undefined
  readonly sseUrl?: string | undefined
  readonly httpBaseUrl?: string | undefined
  readonly wsPath?: string | undefined
  readonly ssePath?: string | undefined
  readonly messagePath?: string | undefined
  readonly transport?: IdeTransportKind | undefined
  readonly authToken: string
  readonly ideName?: string | undefined
}

export interface IdeBridgeClientOptions {
  readonly target: IdeBridgeTarget | DiscoveredIdeCompanion
  readonly transport?: IdeTransportKind | undefined
  readonly callStyle?: IdeRpcCallStyle | undefined
  readonly skipInitialize?: boolean | undefined
  readonly connectTimeoutMs?: number | undefined
  readonly requestTimeoutMs?: number | undefined
  readonly autoReconnect?: boolean | undefined
  readonly reconnectBaseDelayMs?: number | undefined
  readonly reconnectMaxDelayMs?: number | undefined
  readonly maxReconnectAttempts?: number | undefined
  readonly maxMessageBytes?: number | undefined
  readonly clientName?: string | undefined
  readonly clientVersion?: string | undefined
}

export class IdeBridgeLoopbackError extends Error {
  readonly url: string
  constructor(url: string, detail?: string) {
    super(
      detail ??
        `IDE bridge refuses non-loopback endpoint "${url}". Only local loopback (127.0.0.1, localhost, [::1]) over plain ws:// or http:// is permitted.`
    )
    this.name = "IdeBridgeLoopbackError"
    this.url = url
  }
}

export class IdeBridgeRpcError extends Error {
  readonly code: number
  readonly data?: unknown
  constructor(message: string, code: number, data?: unknown) {
    super(message)
    this.name = "IdeBridgeRpcError"
    this.code = code
    this.data = data
  }
}

interface JsonRpcRequest {
  readonly jsonrpc: "2.0"
  readonly id: number
  readonly method: string
  readonly params?: unknown
}

interface JsonRpcNotification {
  readonly jsonrpc: "2.0"
  readonly method: string
  readonly params?: unknown
}

interface PendingRpcRequest {
  readonly method: string
  readonly resolve: (value: unknown) => void
  readonly reject: (err: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

interface NormalizedBridgeEndpoints {
  readonly host: string
  readonly port: number
  readonly httpBaseUrl: string
  readonly wsUrl: string
  readonly sseUrl: string
  readonly messageUrl?: string | undefined
  readonly transport: IdeTransportKind
  readonly authToken: string
}

interface ActiveTransport {
  readonly kind: "ws" | "sse"
  readonly sendJson: (payload: JsonRpcRequest | JsonRpcNotification) => Promise<unknown | undefined>
  readonly close: () => void
}

/**
 * Compute RFC 6455 `Sec-WebSocket-Accept` digest from a client `Sec-WebSocket-Key`.
 */
export function computeWebSocketAcceptKey(secWebSocketKey: string): string {
  return crypto
    .createHash("sha1")
    .update(`${secWebSocketKey.trim()}${WS_MAGIC_GUID}`, "utf8")
    .digest("base64")
}

/**
 * Encode an RFC 6455 frame. Client-to-server frames are always masked per RFC 6455 §5.1.
 */
function encodeWsFrame(
  opcode: number,
  payload: Buffer,
  options?: { readonly mask?: boolean | undefined; readonly fin?: boolean | undefined }
): Buffer {
  const fin = options?.fin ?? true
  const mask = options?.mask ?? true
  const len = payload.length
  let headerLen = 2
  if (len >= 126 && len <= 0xffff) {
    headerLen += 2
  } else if (len > 0xffff) {
    headerLen += 8
  }
  if (mask) {
    headerLen += 4
  }

  const out = Buffer.allocUnsafe(headerLen + len)
  out[0] = (fin ? 0x80 : 0x00) | (opcode & 0x0f)

  let offset = 2
  if (len < 126) {
    out[1] = (mask ? 0x80 : 0x00) | len
  } else if (len <= 0xffff) {
    out[1] = (mask ? 0x80 : 0x00) | 126
    out.writeUInt16BE(len, 2)
    offset = 4
  } else {
    out[1] = (mask ? 0x80 : 0x00) | 127
    out.writeBigUInt64BE(BigInt(len), 2)
    offset = 10
  }

  if (mask) {
    const maskKey = crypto.randomBytes(4)
    maskKey.copy(out, offset)
    offset += 4
    for (let i = 0; i < len; i += 1) {
      out[offset + i] = payload[i]! ^ maskKey[i & 3]!
    }
  } else {
    payload.copy(out, offset)
  }

  return out
}

interface DecodedWsFrame {
  readonly fin: boolean
  readonly opcode: number
  readonly payload: Buffer
  readonly bytesConsumed: number
}

function tryDecodeWsFrame(buffer: Buffer, maxMessageBytes: number): DecodedWsFrame | "incomplete" | "oversized" {
  if (buffer.length < 2) return "incomplete"
  const b0 = buffer[0]!
  const b1 = buffer[1]!
  const fin = (b0 & 0x80) !== 0
  const opcode = b0 & 0x0f
  const masked = (b1 & 0x80) !== 0
  let payloadLen = b1 & 0x7f
  let offset = 2

  if (payloadLen === 126) {
    if (buffer.length < 4) return "incomplete"
    payloadLen = buffer.readUInt16BE(2)
    offset = 4
  } else if (payloadLen === 127) {
    if (buffer.length < 10) return "incomplete"
    const bigLen = buffer.readBigUInt64BE(2)
    if (bigLen > BigInt(maxMessageBytes)) return "oversized"
    payloadLen = Number(bigLen)
    offset = 10
  }

  if (payloadLen > maxMessageBytes) return "oversized"

  const maskBytes = masked ? 4 : 0
  const totalNeeded = offset + maskBytes + payloadLen
  if (buffer.length < totalNeeded) return "incomplete"

  let payload: Buffer
  if (masked) {
    const maskKey = buffer.subarray(offset, offset + 4)
    offset += 4
    payload = Buffer.allocUnsafe(payloadLen)
    for (let i = 0; i < payloadLen; i += 1) {
      payload[i] = buffer[offset + i]! ^ maskKey[i & 3]!
    }
  } else {
    payload = Buffer.from(buffer.subarray(offset, offset + payloadLen))
  }

  return {
    fin,
    opcode,
    payload,
    bytesConsumed: totalNeeded
  }
}

function normalizeEndpointPath(rawPath: string | undefined, fallback: string): string {
  if (!rawPath || rawPath.trim().length === 0) return fallback
  const trimmed = rawPath.trim()
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`
}

/**
 * Validate and normalize target endpoints strictly for loopback.
 * Throws `IdeBridgeLoopbackError` on any non-loopback host or URL.
 */
export function normalizeAndValidateIdeBridgeTarget(
  target: IdeBridgeTarget | DiscoveredIdeCompanion,
  transportOverride?: IdeTransportKind
): NormalizedBridgeEndpoints {
  const authToken = (target.authToken ?? "").trim()
  if (authToken.length === 0) {
    throw new Error("IDE bridge requires a non-empty authToken.")
  }

  const transport = transportOverride ?? target.transport ?? "ws"

  // Validate any explicit URLs first so non-loopback URLs fail closed immediately
  for (const candidateUrl of [target.wsUrl, target.sseUrl, target.httpBaseUrl]) {
    if (candidateUrl !== undefined && candidateUrl.trim().length > 0) {
      if (!isStrictLoopbackIdeUrl(candidateUrl)) {
        throw new IdeBridgeLoopbackError(candidateUrl)
      }
    }
  }

  let host = target.host?.trim()
  let port = target.port
  let wsPath = target.wsPath
  let ssePath = target.ssePath

  const firstExplicitUrl = target.wsUrl ?? target.sseUrl ?? target.httpBaseUrl
  if ((!host || !isValidTcpPort(port)) && firstExplicitUrl) {
    const parsed = new URL(firstExplicitUrl.replace(/^ws:\/\//i, "http://"))
    if (!host) host = parsed.hostname
    if (!isValidTcpPort(port) && parsed.port.length > 0) {
      port = Number.parseInt(parsed.port, 10)
    }
  }

  host = host && host.length > 0 ? host : "127.0.0.1"
  if (!isStrictLoopbackHost(host)) {
    throw new IdeBridgeLoopbackError(host, `IDE bridge refuses non-loopback host "${host}".`)
  }
  if (!isValidTcpPort(port)) {
    throw new Error(`IDE bridge requires a valid loopback TCP port (got ${String(port)}).`)
  }

  const urlHost = formatLoopbackHostForUrl(host)
  const httpBaseUrl = target.httpBaseUrl
    ? target.httpBaseUrl.replace(/\/+$/, "")
    : `http://${urlHost}:${port}`

  const resolvedWsUrl =
    target.wsUrl ?? `ws://${urlHost}:${port}${normalizeEndpointPath(wsPath, "/")}`
  const resolvedSseUrl =
    target.sseUrl ?? `${httpBaseUrl}${normalizeEndpointPath(ssePath, "/sse")}`
  const resolvedMessageUrl = target.messagePath
    ? `${httpBaseUrl}${normalizeEndpointPath(target.messagePath, "/message")}`
    : undefined

  if (!isStrictLoopbackUrl(httpBaseUrl)) {
    throw new IdeBridgeLoopbackError(httpBaseUrl)
  }
  if (!isStrictLoopbackIdeUrl(resolvedWsUrl)) {
    throw new IdeBridgeLoopbackError(resolvedWsUrl)
  }
  if (!isStrictLoopbackUrl(resolvedSseUrl)) {
    throw new IdeBridgeLoopbackError(resolvedSseUrl)
  }
  if (resolvedMessageUrl && !isStrictLoopbackUrl(resolvedMessageUrl)) {
    throw new IdeBridgeLoopbackError(resolvedMessageUrl)
  }

  return {
    host,
    port,
    httpBaseUrl,
    wsUrl: resolvedWsUrl,
    sseUrl: resolvedSseUrl,
    messageUrl: resolvedMessageUrl,
    transport,
    authToken
  }
}

function buildAuthHeaders(authToken: string): Record<string, string> {
  return {
    [IDE_AUTH_HEADER_PRIMARY]: authToken,
    [IDE_AUTH_HEADER_COMPAT]: authToken
  }
}

function uriToFilePath(uriOrPath: string): string {
  const trimmed = uriOrPath.trim()
  if (trimmed.startsWith("file://")) {
    try {
      return fileURLToPath(trimmed)
    } catch {
      return trimmed.slice("file://".length)
    }
  }
  return trimmed
}

function unwrapMcpResult(raw: unknown): unknown {
  if (!raw || typeof raw !== "object") return raw
  const record = raw as Record<string, unknown>

  if (record.structuredContent !== undefined) {
    return record.structuredContent
  }

  if (Array.isArray(record.content)) {
    const textChunks: Array<string> = []
    for (const item of record.content) {
      if (
        item &&
        typeof item === "object" &&
        (item as { type?: unknown }).type === "text" &&
        typeof (item as { text?: unknown }).text === "string"
      ) {
        textChunks.push((item as { text: string }).text)
      }
    }
    if (textChunks.length > 0) {
      const joined = textChunks.join("\n").trim()
      if (joined.length === 0) return null
      try {
        return JSON.parse(joined)
      } catch {
        return { text: joined, isError: Boolean(record.isError) }
      }
    }
  }

  return raw
}

function toPositiveInt(raw: unknown, fallback: number, zeroBasedBias = 0): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback
  const shifted = Math.trunc(raw) + zeroBasedBias
  return shifted >= 1 ? shifted : 1
}

function normalizeRange(raw: unknown, assumeZeroBased = false): IdeRange | undefined {
  if (!raw || typeof raw !== "object") return undefined
  const record = raw as Record<string, unknown>
  const start = record.start as Record<string, unknown> | undefined
  const end = record.end as Record<string, unknown> | undefined
  if (!start || !end) return undefined

  const startLineRaw = start.line
  const startCharRaw = start.character ?? start.column
  const endLineRaw = end.line
  const endCharRaw = end.character ?? end.column

  // Heuristic: if explicitly 0-based or line === 0, convert to 1-based for display
  const lineBias =
    assumeZeroBased || startLineRaw === 0 || endLineRaw === 0 ? 1 : 0
  const charBias =
    assumeZeroBased || startCharRaw === 0 || endCharRaw === 0 ? 1 : 0

  return {
    start: {
      line: toPositiveInt(startLineRaw, 1, lineBias),
      character: toPositiveInt(startCharRaw, 1, charBias)
    },
    end: {
      line: toPositiveInt(endLineRaw, 1, lineBias),
      character: toPositiveInt(endCharRaw, 1, charBias)
    }
  }
}

export function normalizeIdeSelection(raw: unknown): IdeSelection | null {
  if (!raw || typeof raw !== "object") return null
  const record = raw as Record<string, unknown>
  if (record.success === false && !record.filePath && !record.file_path && !record.uri) {
    return null
  }

  const rawFile =
    typeof record.filePath === "string"
      ? record.filePath
      : typeof record.file_path === "string"
        ? record.file_path
        : typeof record.uri === "string"
          ? record.uri
          : typeof record.fileUrl === "string"
            ? record.fileUrl
            : ""
  if (rawFile.trim().length === 0) return null

  const filePath = uriToFilePath(rawFile)
  const uri =
    typeof record.uri === "string"
      ? record.uri
      : typeof record.fileUrl === "string"
        ? record.fileUrl
        : undefined
  const text =
    typeof record.text === "string"
      ? record.text
      : typeof record.selectedText === "string"
        ? record.selectedText
        : typeof record.selectionText === "string"
          ? record.selectionText
          : ""
  const range = normalizeRange(record.selection ?? record.range)
  const isEmpty =
    typeof record.isEmpty === "boolean" ? record.isEmpty : text.length === 0

  return {
    filePath,
    uri,
    text,
    range,
    isEmpty,
    languageId: typeof record.languageId === "string" ? record.languageId : undefined,
    updatedAtMs: Date.now()
  }
}

export function normalizeIdeOpenEditors(raw: unknown): ReadonlyArray<IdeOpenEditor> {
  let list: ReadonlyArray<unknown> = []
  if (Array.isArray(raw)) {
    list = raw
  } else if (raw && typeof raw === "object") {
    const rec = raw as Record<string, unknown>
    if (Array.isArray(rec.tabs)) list = rec.tabs
    else if (Array.isArray(rec.editors)) list = rec.editors
    else if (Array.isArray(rec.openEditors)) list = rec.openEditors
  }

  const editors: Array<IdeOpenEditor> = []
  for (const item of list) {
    if (!item || typeof item !== "object") continue
    const rec = item as Record<string, unknown>
    const rawFile =
      typeof rec.filePath === "string"
        ? rec.filePath
        : typeof rec.file_path === "string"
          ? rec.file_path
          : typeof rec.uri === "string"
            ? rec.uri
            : typeof rec.path === "string"
              ? rec.path
              : ""
    if (rawFile.trim().length === 0) continue
    editors.push({
      filePath: uriToFilePath(rawFile),
      uri: typeof rec.uri === "string" ? rec.uri : undefined,
      label: typeof rec.label === "string" ? rec.label : undefined,
      isActive: Boolean(rec.isActive ?? rec.active ?? false),
      isDirty: Boolean(rec.isDirty ?? rec.dirty ?? false),
      languageId: typeof rec.languageId === "string" ? rec.languageId : undefined
    })
  }
  return editors
}

function normalizeSeverity(raw: unknown): IdeDiagnosticSeverity {
  if (typeof raw === "number") {
    switch (raw) {
      case 1:
        return "error"
      case 2:
        return "warning"
      case 3:
        return "info"
      case 4:
        return "hint"
      default:
        return "warning"
    }
  }
  if (typeof raw === "string") {
    const lower = raw.trim().toLowerCase()
    if (lower === "error" || lower === "err" || lower === "1") return "error"
    if (lower === "warning" || lower === "warn" || lower === "2") return "warning"
    if (lower === "info" || lower === "information" || lower === "3") return "info"
    if (lower === "hint" || lower === "4") return "hint"
  }
  return "warning"
}

function normalizeDiagnosticItem(raw: unknown): IdeDiagnosticItem | undefined {
  if (!raw || typeof raw !== "object") return undefined
  const rec = raw as Record<string, unknown>
  const message = typeof rec.message === "string" ? rec.message.trim() : ""
  if (message.length === 0) return undefined

  const range = normalizeRange(rec.range)
  const line = range
    ? range.start.line
    : toPositiveInt(rec.line, 1, rec.line === 0 ? 1 : 0)
  const character = range
    ? range.start.character
    : toPositiveInt(rec.character ?? rec.column, 1, rec.character === 0 || rec.column === 0 ? 1 : 0)

  const codeVal = rec.code
  const code =
    typeof codeVal === "string" || typeof codeVal === "number"
      ? String(codeVal)
      : undefined

  return {
    message,
    severity: normalizeSeverity(rec.severity),
    line,
    character,
    endLine: range?.end.line,
    endCharacter: range?.end.character,
    source: typeof rec.source === "string" ? rec.source : undefined,
    code
  }
}

export function normalizeIdeDiagnostics(raw: unknown): ReadonlyArray<IdeFileDiagnostics> {
  if (!raw) return []

  const buckets = new Map<string, { uri?: string | undefined; items: Array<IdeDiagnosticItem> }>()
  const addToBucket = (
    rawFile: string,
    uri: string | undefined,
    items: ReadonlyArray<IdeDiagnosticItem>
  ): void => {
    if (rawFile.trim().length === 0) return
    const filePath = uriToFilePath(rawFile)
    const existing = buckets.get(filePath)
    if (existing) {
      existing.items.push(...items)
      if (!existing.uri && uri) existing.uri = uri
    } else {
      buckets.set(filePath, { uri, items: [...items] })
    }
  }

  const processEntry = (entry: unknown): void => {
    if (!entry || typeof entry !== "object") return
    const rec = entry as Record<string, unknown>

    // Bucket format: { uri | filePath, diagnostics: [...] }
    if (Array.isArray(rec.diagnostics)) {
      const rawFile =
        typeof rec.filePath === "string"
          ? rec.filePath
          : typeof rec.file_path === "string"
            ? rec.file_path
            : typeof rec.uri === "string"
              ? rec.uri
              : ""
      const uri = typeof rec.uri === "string" ? rec.uri : undefined
      const parsedItems: Array<IdeDiagnosticItem> = []
      for (const d of rec.diagnostics) {
        const item = normalizeDiagnosticItem(d)
        if (item) parsedItems.push(item)
      }
      addToBucket(rawFile, uri, parsedItems)
      return
    }

    // Flat diagnostic item format: { filePath | uri, message, severity, line, ... }
    const rawFile =
      typeof rec.filePath === "string"
        ? rec.filePath
        : typeof rec.file_path === "string"
          ? rec.file_path
          : typeof rec.uri === "string"
            ? rec.uri
            : ""
    const item = normalizeDiagnosticItem(rec)
    if (rawFile && item) {
      addToBucket(rawFile, typeof rec.uri === "string" ? rec.uri : undefined, [item])
    }
  }

  if (Array.isArray(raw)) {
    for (const entry of raw) processEntry(entry)
  } else if (typeof raw === "object") {
    const rec = raw as Record<string, unknown>
    if (Array.isArray(rec.files)) {
      for (const entry of rec.files) processEntry(entry)
    } else if (Array.isArray(rec.diagnostics)) {
      if (typeof rec.uri === "string" || typeof rec.filePath === "string") {
        processEntry(rec)
      } else {
        for (const entry of rec.diagnostics) processEntry(entry)
      }
    } else if (rec.uri || rec.filePath || rec.file_path) {
      processEntry(rec)
    }
  }

  return [...buckets.entries()].map(([filePath, bucket]) => ({
    filePath,
    uri: bucket.uri,
    diagnostics: bucket.items
  }))
}

/**
 * Loopback-enforced JSON-RPC 2.0 WebSocket / SSE client for local IDE companions.
 */
export class IdeBridgeClient {
  private readonly endpoints: NormalizedBridgeEndpoints
  private readonly configuredCallStyle: IdeRpcCallStyle
  private resolvedCallStyle: "mcp-tools" | "direct" | undefined
  private readonly skipInitialize: boolean
  private readonly connectTimeoutMs: number
  private readonly requestTimeoutMs: number
  private readonly autoReconnect: boolean
  private readonly reconnectBaseDelayMs: number
  private readonly reconnectMaxDelayMs: number
  private readonly maxReconnectAttempts: number
  private readonly maxMessageBytes: number
  private readonly clientName: string
  private readonly clientVersion: string

  private state: IdeBridgeConnectionState = "disconnected"
  private activeTransport: ActiveTransport | undefined
  private activeTransportKind: "ws" | "sse" | undefined
  private nextRpcId = 1
  private readonly pending = new Map<number, PendingRpcRequest>()
  private reconnectAttempts = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined
  private intentionalDisconnect = false

  private lastSelection: IdeSelection | null = null
  private lastDiagnostics: ReadonlyArray<IdeFileDiagnostics> = []

  private readonly selectionListeners = new Set<(selection: IdeSelection) => void>()
  private readonly diagnosticsListeners = new Set<
    (diagnostics: ReadonlyArray<IdeFileDiagnostics>) => void
  >()
  private readonly notificationListeners = new Set<(notification: IdeBridgeNotification) => void>()
  private readonly stateListeners = new Set<(event: IdeBridgeStateChangeEvent) => void>()

  constructor(options: IdeBridgeClientOptions) {
    this.endpoints = normalizeAndValidateIdeBridgeTarget(options.target, options.transport)
    this.configuredCallStyle = options.callStyle ?? "auto"
    this.resolvedCallStyle =
      this.configuredCallStyle === "auto" ? undefined : this.configuredCallStyle
    this.skipInitialize = options.skipInitialize ?? false
    this.connectTimeoutMs = Math.max(200, options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS)
    this.requestTimeoutMs = Math.max(200, options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS)
    this.autoReconnect = options.autoReconnect ?? true
    this.reconnectBaseDelayMs = Math.max(50, options.reconnectBaseDelayMs ?? DEFAULT_RECONNECT_BASE_MS)
    this.reconnectMaxDelayMs = Math.max(
      this.reconnectBaseDelayMs,
      options.reconnectMaxDelayMs ?? DEFAULT_RECONNECT_MAX_MS
    )
    this.maxReconnectAttempts = Math.max(0, options.maxReconnectAttempts ?? DEFAULT_MAX_RECONNECT_ATTEMPTS)
    this.maxMessageBytes = Math.max(4096, options.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES)
    this.clientName = options.clientName ?? "psionic-code"
    this.clientVersion = options.clientVersion ?? "0.2.0"
  }

  getState(): IdeBridgeConnectionState {
    return this.state
  }

  isConnected(): boolean {
    return this.state === "connected" && this.activeTransport !== undefined
  }

  getActiveTransport(): "ws" | "sse" | undefined {
    return this.activeTransportKind
  }

  getEndpoints(): Readonly<{
    host: string
    port: number
    httpBaseUrl: string
    wsUrl: string
    sseUrl: string
    transport: IdeTransportKind
  }> {
    return {
      host: this.endpoints.host,
      port: this.endpoints.port,
      httpBaseUrl: this.endpoints.httpBaseUrl,
      wsUrl: this.endpoints.wsUrl,
      sseUrl: this.endpoints.sseUrl,
      transport: this.endpoints.transport
    }
  }

  getLastSelection(): IdeSelection | null {
    return this.lastSelection
  }

  getLastDiagnostics(): ReadonlyArray<IdeFileDiagnostics> {
    return this.lastDiagnostics
  }

  onSelectionChanged(listener: (selection: IdeSelection) => void): () => void {
    this.selectionListeners.add(listener)
    return () => {
      this.selectionListeners.delete(listener)
    }
  }

  onDiagnosticsChanged(
    listener: (diagnostics: ReadonlyArray<IdeFileDiagnostics>) => void
  ): () => void {
    this.diagnosticsListeners.add(listener)
    return () => {
      this.diagnosticsListeners.delete(listener)
    }
  }

  onNotification(listener: (notification: IdeBridgeNotification) => void): () => void {
    this.notificationListeners.add(listener)
    return () => {
      this.notificationListeners.delete(listener)
    }
  }

  onStateChange(listener: (event: IdeBridgeStateChangeEvent) => void): () => void {
    this.stateListeners.add(listener)
    return () => {
      this.stateListeners.delete(listener)
    }
  }

  private transitionState(
    nextState: IdeBridgeConnectionState,
    extra?: { readonly error?: string | undefined; readonly attempt?: number | undefined }
  ): void {
    const previousState = this.state
    if (previousState === nextState && !extra?.error && extra?.attempt === undefined) return
    this.state = nextState
    const event: IdeBridgeStateChangeEvent = {
      previousState,
      state: nextState,
      transport: this.activeTransportKind,
      error: extra?.error,
      attempt: extra?.attempt
    }
    for (const listener of this.stateListeners) {
      try {
        listener(event)
      } catch {
        // Never allow listener exceptions to break bridge lifecycle
      }
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = undefined
    }
  }

  private rejectAllPending(reason: Error): void {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer)
      this.pending.delete(id)
      entry.reject(reason)
    }
  }

  /**
   * Establish the loopback IDE connection and run optional MCP initialize handshake.
   */
  async connect(): Promise<void> {
    if (this.state === "disposed") {
      throw new Error("IdeBridgeClient has been disposed.")
    }
    if (this.isConnected()) {
      return
    }

    this.intentionalDisconnect = false
    this.clearReconnectTimer()
    this.transitionState(this.state === "reconnecting" ? "reconnecting" : "connecting")

    let transport: ActiveTransport
    try {
      transport = await this.openConfiguredTransport()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.activeTransport = undefined
      this.activeTransportKind = undefined
      this.transitionState("disconnected", { error: msg })
      throw err
    }

    if (this.getState() === "disposed" || this.intentionalDisconnect) {
      transport.close()
      return
    }

    this.activeTransport = transport
    this.activeTransportKind = transport.kind
    this.reconnectAttempts = 0
    this.transitionState("connected")

    if (!this.skipInitialize) {
      await this.performInitializeHandshake()
    }
  }

  private async openConfiguredTransport(): Promise<ActiveTransport> {
    if (this.endpoints.transport === "ws") {
      return this.openWebSocketTransport()
    }
    if (this.endpoints.transport === "sse") {
      return this.openSseTransport()
    }
    // auto: prefer WS, gracefully fall back to SSE
    try {
      return await this.openWebSocketTransport()
    } catch (wsErr) {
      if (wsErr instanceof IdeBridgeLoopbackError) {
        throw wsErr
      }
      return this.openSseTransport()
    }
  }

  private async performInitializeHandshake(): Promise<void> {
    try {
      await this.sendRpcRequest("initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: {
          name: this.clientName,
          version: this.clientVersion
        }
      })
      await this.sendRpcNotification("notifications/initialized", {})
    } catch (err) {
      // Allow lightweight companion servers that don't implement MCP initialize
      if (err instanceof IdeBridgeRpcError && err.code === -32601) {
        return
      }
      // Non-fatal if server doesn't require initialize, unless socket dropped
      if (!this.isConnected()) {
        throw err
      }
    }
  }

  private handleTransportDropped(reason: string): void {
    const hadTransport = this.activeTransport !== undefined
    this.activeTransport = undefined
    this.activeTransportKind = undefined
    this.rejectAllPending(new Error(`IDE bridge disconnected: ${reason}`))

    if (this.state === "disposed") return
    if (this.intentionalDisconnect) {
      this.transitionState("disconnected")
      return
    }

    if (
      hadTransport &&
      this.autoReconnect &&
      this.reconnectAttempts < this.maxReconnectAttempts
    ) {
      this.scheduleReconnect(reason)
    } else {
      this.transitionState("disconnected", { error: reason })
    }
  }

  private scheduleReconnect(reason: string): void {
    this.clearReconnectTimer()
    this.reconnectAttempts += 1
    const attempt = this.reconnectAttempts
    const delayMs = Math.min(
      this.reconnectMaxDelayMs,
      this.reconnectBaseDelayMs * Math.pow(2, attempt - 1)
    )
    this.transitionState("reconnecting", { error: reason, attempt })

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined
      if (this.state === "disposed" || this.intentionalDisconnect) return
      void this.connect().catch((err) => {
        if (this.state === "disposed" || this.intentionalDisconnect) return
        const msg = err instanceof Error ? err.message : String(err)
        if (this.reconnectAttempts < this.maxReconnectAttempts) {
          this.scheduleReconnect(msg)
        } else {
          this.transitionState("disconnected", { error: msg })
        }
      })
    }, delayMs)
    if (typeof this.reconnectTimer.unref === "function") {
      this.reconnectTimer.unref()
    }
  }

  private handleIncomingJsonMessage(rawText: string): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(rawText)
    } catch {
      return
    }
    if (!parsed || typeof parsed !== "object") return

    // Support JSON-RPC batch arrays
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (item && typeof item === "object") {
          this.dispatchIncomingMessage(item as Record<string, unknown>)
        }
      }
      return
    }

    this.dispatchIncomingMessage(parsed as Record<string, unknown>)
  }

  private dispatchIncomingMessage(msg: Record<string, unknown>): void {
    const hasId = typeof msg.id === "number" || typeof msg.id === "string"
    if (hasId && (msg.result !== undefined || msg.error !== undefined)) {
      const numericId = typeof msg.id === "number" ? msg.id : Number(msg.id)
      const pending = this.pending.get(numericId)
      if (!pending) return
      clearTimeout(pending.timer)
      this.pending.delete(numericId)

      if (msg.error && typeof msg.error === "object") {
        const errObj = msg.error as Record<string, unknown>
        const code = typeof errObj.code === "number" ? errObj.code : -32000
        const message =
          typeof errObj.message === "string" ? errObj.message : "IDE RPC error"
        pending.reject(new IdeBridgeRpcError(message, code, errObj.data))
      } else {
        pending.resolve(msg.result)
      }
      return
    }

    // Server notification
    if (typeof msg.method === "string") {
      this.handleServerNotification(msg.method, msg.params)
    }
  }

  private handleServerNotification(method: string, params: unknown): void {
    const notification: IdeBridgeNotification = { method, params }
    for (const listener of this.notificationListeners) {
      try {
        listener(notification)
      } catch {
        // Ignore listener errors
      }
    }

    const normalizedMethod = method.trim().toLowerCase()
    if (
      normalizedMethod === "selection_changed" ||
      normalizedMethod === "notifications/selection_changed" ||
      normalizedMethod === "ide/selection_changed"
    ) {
      const selection = normalizeIdeSelection(params)
      if (selection) {
        this.lastSelection = selection
        for (const listener of this.selectionListeners) {
          try {
            listener(selection)
          } catch {
            // Ignore listener errors
          }
        }
      }
      return
    }

    if (
      normalizedMethod === "diagnostics_changed" ||
      normalizedMethod === "notifications/diagnostics_changed" ||
      normalizedMethod === "ide/diagnostics_changed"
    ) {
      const diagnostics = normalizeIdeDiagnostics(params)
      this.lastDiagnostics = diagnostics
      for (const listener of this.diagnosticsListeners) {
        try {
          listener(diagnostics)
        } catch {
          // Ignore listener errors
        }
      }
    }
  }

  private openWebSocketTransport(): Promise<ActiveTransport> {
    if (!isStrictLoopbackIdeUrl(this.endpoints.wsUrl)) {
      return Promise.reject(new IdeBridgeLoopbackError(this.endpoints.wsUrl))
    }

    const parsedUrl = new URL(this.endpoints.wsUrl.replace(/^ws:\/\//i, "http://"))
    const wsKey = crypto.randomBytes(16).toString("base64")
    const expectedAccept = computeWebSocketAcceptKey(wsKey)

    return new Promise<ActiveTransport>((resolve, reject) => {
      let settled = false
      const req = http.request({
        hostname: parsedUrl.hostname.replace(/^\[|\]$/g, ""),
        port: this.endpoints.port,
        path: `${parsedUrl.pathname}${parsedUrl.search}`,
        method: "GET",
        headers: {
          ...buildAuthHeaders(this.endpoints.authToken),
          Connection: "Upgrade",
          Upgrade: "websocket",
          "Sec-WebSocket-Key": wsKey,
          "Sec-WebSocket-Version": "13",
          "Sec-WebSocket-Protocol": "mcp"
        }
      })

      const connectTimer = setTimeout(() => {
        if (settled) return
        settled = true
        req.destroy()
        reject(new Error(`IDE WebSocket connect timed out after ${this.connectTimeoutMs}ms`))
      }, this.connectTimeoutMs)

      const failOnce = (err: Error): void => {
        if (settled) return
        settled = true
        clearTimeout(connectTimer)
        reject(err)
      }

      req.on("error", (err) => {
        failOnce(err)
      })

      req.on("response", (res) => {
        res.resume()
        failOnce(
          new Error(
            `IDE WebSocket upgrade rejected with HTTP ${res.statusCode ?? "unknown"}`
          )
        )
      })

      req.on("upgrade", (res, socket: Socket, head: Buffer) => {
        const acceptHeader = String(res.headers["sec-websocket-accept"] ?? "").trim()
        if (acceptHeader !== expectedAccept) {
          socket.destroy()
          failOnce(new Error("Invalid Sec-WebSocket-Accept header from IDE companion"))
          return
        }

        if (settled) {
          socket.destroy()
          return
        }
        settled = true
        clearTimeout(connectTimer)

        let closed = false
        let rxBuffer: Buffer = Buffer.alloc(0)
        let fragmentedOpcode: number | undefined
        let fragmentedChunks: Array<Buffer> = []

        const closeSocket = (sendCloseFrame: boolean): void => {
          if (closed) return
          closed = true
          if (sendCloseFrame && !socket.destroyed && socket.writable) {
            try {
              const closePayload = Buffer.allocUnsafe(2)
              closePayload.writeUInt16BE(1000, 0)
              socket.write(encodeWsFrame(0x8, closePayload, { mask: true }))
            } catch {
              // Ignore write error during shutdown
            }
          }
          socket.end()
          socket.destroy()
        }

        const processFrames = (): void => {
          while (rxBuffer.length > 0 && !closed) {
            const decoded = tryDecodeWsFrame(rxBuffer, this.maxMessageBytes)
            if (decoded === "incomplete") break
            if (decoded === "oversized") {
              closeSocket(true)
              this.handleTransportDropped("IDE WebSocket frame exceeded maximum size")
              return
            }

            rxBuffer = rxBuffer.subarray(decoded.bytesConsumed)

            // Control frames (ping/pong/close) can be interleaved inside fragmented messages
            if (decoded.opcode === 0x9) {
              // Ping -> reply with Pong echoing payload
              if (!socket.destroyed && socket.writable) {
                try {
                  socket.write(encodeWsFrame(0xa, decoded.payload, { mask: true }))
                } catch {
                  // Ignore write errors
                }
              }
              continue
            }
            if (decoded.opcode === 0xa) {
              // Pong
              continue
            }
            if (decoded.opcode === 0x8) {
              // Close frame
              closeSocket(false)
              this.handleTransportDropped("IDE closed WebSocket connection")
              return
            }

            if (decoded.opcode === 0x1 || decoded.opcode === 0x2) {
              if (decoded.fin) {
                if (decoded.opcode === 0x1) {
                  this.handleIncomingJsonMessage(decoded.payload.toString("utf8"))
                }
              } else {
                fragmentedOpcode = decoded.opcode
                fragmentedChunks = [decoded.payload]
              }
              continue
            }

            if (decoded.opcode === 0x0 && fragmentedOpcode !== undefined) {
              fragmentedChunks.push(decoded.payload)
              const totalLen = fragmentedChunks.reduce((acc, c) => acc + c.length, 0)
              if (totalLen > this.maxMessageBytes) {
                closeSocket(true)
                this.handleTransportDropped("Fragmented WebSocket message exceeded limit")
                return
              }
              if (decoded.fin) {
                const full = Buffer.concat(fragmentedChunks)
                const op = fragmentedOpcode
                fragmentedOpcode = undefined
                fragmentedChunks = []
                if (op === 0x1) {
                  this.handleIncomingJsonMessage(full.toString("utf8"))
                }
              }
            }
          }
        }

        socket.on("data", (chunk: Buffer) => {
          rxBuffer = rxBuffer.length === 0 ? chunk : Buffer.concat([rxBuffer, chunk])
          processFrames()
        })

        socket.on("close", () => {
          if (!closed) {
            closed = true
            this.handleTransportDropped("WebSocket closed")
          }
        })

        socket.on("error", (err) => {
          if (!closed) {
            closed = true
            this.handleTransportDropped(err.message)
          }
        })

        const transport: ActiveTransport = {
          kind: "ws",
          sendJson: async (payload) => {
            if (closed || socket.destroyed || !socket.writable) {
              throw new Error("IDE WebSocket is not open")
            }
            const data = Buffer.from(JSON.stringify(payload), "utf8")
            socket.write(encodeWsFrame(0x1, data, { mask: true }))
            return undefined
          },
          close: () => {
            closeSocket(true)
          }
        }

        resolve(transport)

        if (head && head.length > 0) {
          rxBuffer = Buffer.from(head)
          processFrames()
        }
      })

      req.end()
    })
  }

  private openSseTransport(): Promise<ActiveTransport> {
    if (!isStrictLoopbackUrl(this.endpoints.sseUrl)) {
      return Promise.reject(new IdeBridgeLoopbackError(this.endpoints.sseUrl))
    }

    const parsedSseUrl = new URL(this.endpoints.sseUrl)

    return new Promise<ActiveTransport>((resolve, reject) => {
      let settled = false
      let closed = false
      let messageUrl =
        this.endpoints.messageUrl ?? `${this.endpoints.httpBaseUrl}/message`
      let sseBuffer = ""

      const req = http.request({
        hostname: parsedSseUrl.hostname.replace(/^\[|\]$/g, ""),
        port: this.endpoints.port,
        path: `${parsedSseUrl.pathname}${parsedSseUrl.search}`,
        method: "GET",
        headers: {
          ...buildAuthHeaders(this.endpoints.authToken),
          Accept: "text/event-stream",
          "Cache-Control": "no-cache"
        }
      })

      const connectTimer = setTimeout(() => {
        if (settled) return
        settled = true
        req.destroy()
        reject(new Error(`IDE SSE connect timed out after ${this.connectTimeoutMs}ms`))
      }, this.connectTimeoutMs)

      const failOnce = (err: Error): void => {
        if (settled) return
        settled = true
        clearTimeout(connectTimer)
        reject(err)
      }

      const dispatchSseBlock = (rawBlock: string): void => {
        let eventName = "message"
        const dataLines: Array<string> = []
        for (const rawLine of rawBlock.split(/\r?\n/)) {
          if (rawLine.startsWith(":") || rawLine.length === 0) continue
          const colonIdx = rawLine.indexOf(":")
          const field = colonIdx === -1 ? rawLine : rawLine.slice(0, colonIdx)
          let value = colonIdx === -1 ? "" : rawLine.slice(colonIdx + 1)
          if (value.startsWith(" ")) value = value.slice(1)
          if (field === "event") {
            eventName = value.trim() || "message"
          } else if (field === "data") {
            dataLines.push(value)
          }
        }
        const data = dataLines.join("\n").trim()
        if (data.length === 0) return

        if (eventName === "endpoint") {
          try {
            const resolved = new URL(data, `${this.endpoints.httpBaseUrl}/`).toString()
            if (!isStrictLoopbackUrl(resolved)) {
              closed = true
              req.destroy()
              this.handleTransportDropped(
                `SSE server advertised non-loopback endpoint: ${resolved}`
              )
              return
            }
            messageUrl = resolved
          } catch {
            // Ignore malformed endpoint event
          }
          return
        }

        if (eventName === "message") {
          this.handleIncomingJsonMessage(data)
        }
      }

      req.on("error", (err) => {
        if (!settled) {
          failOnce(err)
        } else if (!closed) {
          closed = true
          this.handleTransportDropped(err.message)
        }
      })

      req.on("response", (res) => {
        const status = res.statusCode ?? 0
        if (status < 200 || status >= 300) {
          res.resume()
          failOnce(new Error(`IDE SSE endpoint returned HTTP ${status}`))
          return
        }

        res.setEncoding("utf8")
        res.on("data", (chunk: string) => {
          sseBuffer += chunk
          if (sseBuffer.length > this.maxMessageBytes) {
            closed = true
            res.destroy()
            req.destroy()
            this.handleTransportDropped("IDE SSE buffer exceeded maximum size")
            return
          }
          let sepMatch: RegExpExecArray | null
          while ((sepMatch = /\r?\n\r?\n/.exec(sseBuffer)) !== null) {
            const block = sseBuffer.slice(0, sepMatch.index)
            sseBuffer = sseBuffer.slice(sepMatch.index + sepMatch[0].length)
            dispatchSseBlock(block)
          }
        })

        res.on("end", () => {
          if (!closed) {
            closed = true
            this.handleTransportDropped("SSE stream ended")
          }
        })

        res.on("error", (err) => {
          if (!closed) {
            closed = true
            this.handleTransportDropped(err.message)
          }
        })

        const transport: ActiveTransport = {
          kind: "sse",
          sendJson: async (payload) => {
            if (closed) {
              throw new Error("IDE SSE connection is closed")
            }
            if (!isStrictLoopbackUrl(messageUrl)) {
              throw new IdeBridgeLoopbackError(messageUrl)
            }
            return this.postJsonRpc(messageUrl, payload)
          },
          close: () => {
            if (closed) return
            closed = true
            res.destroy()
            req.destroy()
          }
        }

        if (!settled) {
          settled = true
          clearTimeout(connectTimer)
          resolve(transport)
        }
      })

      req.end()
    })
  }

  private postJsonRpc(
    targetUrl: string,
    payload: JsonRpcRequest | JsonRpcNotification
  ): Promise<unknown | undefined> {
    if (!isStrictLoopbackUrl(targetUrl)) {
      return Promise.reject(new IdeBridgeLoopbackError(targetUrl))
    }

    const parsed = new URL(targetUrl)
    const body = Buffer.from(JSON.stringify(payload), "utf8")

    return new Promise<unknown | undefined>((resolve, reject) => {
      const req = http.request(
        {
          hostname: parsed.hostname.replace(/^\[|\]$/g, ""),
          port: parsed.port ? Number.parseInt(parsed.port, 10) : this.endpoints.port,
          path: `${parsed.pathname}${parsed.search}`,
          method: "POST",
          headers: {
            ...buildAuthHeaders(this.endpoints.authToken),
            "Content-Type": "application/json",
            "Content-Length": String(body.length)
          }
        },
        (res) => {
          const chunks: Array<Buffer> = []
          res.on("data", (c: Buffer) => chunks.push(c))
          res.on("end", () => {
            const status = res.statusCode ?? 0
            const text = Buffer.concat(chunks).toString("utf8").trim()
            if (status < 200 || status >= 300) {
              reject(new Error(`IDE HTTP RPC failed with status ${status}: ${text.slice(0, 200)}`))
              return
            }
            if (text.length === 0) {
              resolve(undefined)
              return
            }
            // If server replied synchronously with a JSON-RPC response, dispatch it right away
            const contentType = String(res.headers["content-type"] ?? "").toLowerCase()
            if (contentType.includes("application/json") || text.startsWith("{") || text.startsWith("[")) {
              this.handleIncomingJsonMessage(text)
            }
            resolve(undefined)
          })
        }
      )

      req.on("error", reject)
      req.setTimeout(this.requestTimeoutMs, () => {
        req.destroy(new Error(`IDE HTTP RPC timed out after ${this.requestTimeoutMs}ms`))
      })
      req.write(body)
      req.end()
    })
  }

  /**
   * Send a raw JSON-RPC 2.0 request and await its correlated response.
   */
  sendRpcRequest(method: string, params?: unknown): Promise<unknown> {
    const transport = this.activeTransport
    if (!transport || this.state === "disposed") {
      return Promise.reject(new Error("IDE bridge is not connected."))
    }

    const id = this.nextRpcId
    this.nextRpcId += 1

    const request: JsonRpcRequest =
      params === undefined
        ? { jsonrpc: "2.0", id, method }
        : { jsonrpc: "2.0", id, method, params }

    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`IDE RPC '${method}' timed out after ${this.requestTimeoutMs}ms`))
      }, this.requestTimeoutMs)
      if (typeof timer.unref === "function") {
        timer.unref()
      }

      this.pending.set(id, { method, resolve, reject, timer })

      transport.sendJson(request).catch((err) => {
        const entry = this.pending.get(id)
        if (entry) {
          clearTimeout(entry.timer)
          this.pending.delete(id)
          entry.reject(err instanceof Error ? err : new Error(String(err)))
        }
      })
    })
  }

  /**
   * Send a raw JSON-RPC 2.0 notification (no response expected).
   */
  async sendRpcNotification(method: string, params?: unknown): Promise<void> {
    const transport = this.activeTransport
    if (!transport || this.state === "disposed") {
      throw new Error("IDE bridge is not connected.")
    }
    const notification: JsonRpcNotification =
      params === undefined
        ? { jsonrpc: "2.0", method }
        : { jsonrpc: "2.0", method, params }
    await transport.sendJson(notification)
  }

  /**
   * Invoke an IDE companion tool via MCP `tools/call` or direct JSON-RPC method
   * (with automatic fallback in `"auto"` mode).
   */
  async callTool<T = unknown>(
    toolName: string,
    args: Record<string, unknown> = {}
  ): Promise<T> {
    const style = this.resolvedCallStyle ?? this.configuredCallStyle

    if (style === "direct") {
      const raw = await this.sendRpcRequest(toolName, args)
      return unwrapMcpResult(raw) as T
    }

    try {
      const raw = await this.sendRpcRequest("tools/call", {
        name: toolName,
        arguments: args
      })
      if (this.configuredCallStyle === "auto") {
        this.resolvedCallStyle = "mcp-tools"
      }
      return unwrapMcpResult(raw) as T
    } catch (err) {
      if (
        this.configuredCallStyle === "auto" &&
        err instanceof IdeBridgeRpcError &&
        err.code === -32601
      ) {
        this.resolvedCallStyle = "direct"
        const raw = await this.sendRpcRequest(toolName, args)
        return unwrapMcpResult(raw) as T
      }
      throw err
    }
  }

  async getCurrentSelection(): Promise<IdeSelection | null> {
    const raw = await this.callTool("getCurrentSelection", {})
    const normalized = normalizeIdeSelection(raw)
    this.lastSelection = normalized
    return normalized
  }

  async getOpenEditors(): Promise<ReadonlyArray<IdeOpenEditor>> {
    const raw = await this.callTool("getOpenEditors", {})
    return normalizeIdeOpenEditors(raw)
  }

  async getDiagnostics(options?: {
    readonly uri?: string | undefined
    readonly filePath?: string | undefined
  }): Promise<ReadonlyArray<IdeFileDiagnostics>> {
    const args: Record<string, unknown> = {}
    if (options?.uri) args.uri = options.uri
    else if (options?.filePath) args.uri = `file://${options.filePath}`
    const raw = await this.callTool("getDiagnostics", args)
    const normalized = normalizeIdeDiagnostics(raw)
    if (!options?.uri && !options?.filePath) {
      this.lastDiagnostics = normalized
    }
    return normalized
  }

  async openFile(params: IdeOpenFileParams): Promise<IdeOpenFileResult> {
    const args: Record<string, unknown> = {
      filePath: params.filePath
    }
    if (params.startLine !== undefined) args.startLine = params.startLine
    if (params.endLine !== undefined) args.endLine = params.endLine
    if (params.startText !== undefined) args.startText = params.startText
    if (params.endText !== undefined) args.endText = params.endText
    if (params.preview !== undefined) args.preview = params.preview
    if (params.makeFrontmost !== undefined) args.makeFrontmost = params.makeFrontmost

    const raw = await this.callTool("openFile", args)
    const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : undefined
    const ok = rec?.success !== false && rec?.isError !== true
    return {
      ok,
      filePath: params.filePath,
      message:
        typeof rec?.message === "string"
          ? rec.message
          : typeof rec?.text === "string"
            ? rec.text
            : undefined
    }
  }

  /**
   * Open a native side-by-side diff preview in the connected IDE and await
   * accept/reject/opened feedback (including any user-edited `finalContents`).
   */
  async openDiff(params: IdeOpenDiffParams): Promise<IdeOpenDiffResult> {
    const tabName = params.tabName ?? `Diff: ${params.oldFilePath}`
    const args: Record<string, unknown> = {
      old_file_path: params.oldFilePath,
      new_file_path: params.newFilePath ?? params.oldFilePath,
      new_file_contents: params.newFileContents,
      tab_name: tabName
    }

    const raw = await this.callTool("openDiff", args)
    if (!raw || typeof raw !== "object") {
      return { status: "opened", tabName }
    }
    const rec = raw as Record<string, unknown>

    const rawStatus =
      typeof rec.status === "string"
        ? rec.status.trim().toLowerCase()
        : typeof rec.action === "string"
          ? rec.action.trim().toLowerCase()
          : typeof rec.decision === "string"
            ? rec.decision.trim().toLowerCase()
            : ""

    let status: IdeOpenDiffResult["status"] = "opened"
    if (
      rawStatus === "accepted" ||
      rawStatus === "accept" ||
      rawStatus === "file_saved" ||
      rec.accepted === true
    ) {
      status = "accepted"
    } else if (
      rawStatus === "rejected" ||
      rawStatus === "reject" ||
      rawStatus === "diff_rejected" ||
      rec.rejected === true
    ) {
      status = "rejected"
    } else if (rawStatus === "error" || rec.isError === true || rec.success === false) {
      status = "error"
    }

    const finalContents =
      typeof rec.finalContents === "string"
        ? rec.finalContents
        : typeof rec.final_contents === "string"
          ? rec.final_contents
          : typeof rec.new_file_contents === "string"
            ? rec.new_file_contents
            : typeof rec.contents === "string"
              ? rec.contents
              : undefined

    return {
      status,
      tabName: typeof rec.tabName === "string" ? rec.tabName : tabName,
      finalContents,
      message:
        typeof rec.message === "string"
          ? rec.message
          : typeof rec.text === "string"
            ? rec.text
            : undefined
    }
  }

  async closeDiff(params: IdeCloseDiffParams = {}): Promise<IdeCloseDiffResult> {
    const args: Record<string, unknown> = {}
    if (params.tabName) args.tab_name = params.tabName
    if (params.diffId) args.diff_id = params.diffId

    const methodName = params.tabName || params.diffId ? "closeDiff" : "closeAllDiffTabs"
    let raw: unknown
    try {
      raw = await this.callTool(methodName, args)
    } catch (err) {
      if (methodName === "closeAllDiffTabs" && err instanceof IdeBridgeRpcError) {
        raw = await this.callTool("closeDiff", args)
      } else {
        throw err
      }
    }

    const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : undefined
    const closed =
      typeof rec?.closed === "number"
        ? rec.closed
        : typeof rec?.closedCount === "number"
          ? rec.closedCount
          : rec?.success === false
            ? 0
            : 1
    return {
      ok: rec?.success !== false && rec?.isError !== true,
      closed,
      message:
        typeof rec?.message === "string"
          ? rec.message
          : typeof rec?.text === "string"
            ? rec.text
            : undefined
    }
  }

  /**
   * Disconnect cleanly without triggering auto-reconnect. May reconnect later via `connect()`.
   */
  disconnect(): void {
    if (this.state === "disposed") return
    this.intentionalDisconnect = true
    this.clearReconnectTimer()
    const transport = this.activeTransport
    this.activeTransport = undefined
    this.activeTransportKind = undefined
    if (transport) {
      try {
        transport.close()
      } catch {
        // Ignore close errors
      }
    }
    this.rejectAllPending(new Error("IDE bridge disconnected by client"))
    this.transitionState("disconnected")
  }

  /**
   * Permanently tear down the client, timers, sockets, and all event subscriptions (idempotent).
   */
  dispose(): void {
    if (this.state === "disposed") return
    this.intentionalDisconnect = true
    this.clearReconnectTimer()
    const transport = this.activeTransport
    this.activeTransport = undefined
    this.activeTransportKind = undefined
    if (transport) {
      try {
        transport.close()
      } catch {
        // Ignore close errors
      }
    }
    this.rejectAllPending(new Error("IDE bridge client disposed"))
    this.transitionState("disposed")
    this.selectionListeners.clear()
    this.diagnosticsListeners.clear()
    this.notificationListeners.clear()
    this.stateListeners.clear()
  }
}
