// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — ARC-05 #14948 shared Content-Length framed stdio JSON-RPC 2.0 LSP client & ExternalLspBackend)
/**
 * Shared Content-Length framed stdio JSON-RPC 2.0 LSP Client & `ExternalLspBackend`
 * adapter (`#14948`).
 *
 * Speaks standard Language Server Protocol 3.17 over stdio pipes:
 * - Exact byte-accurate `Content-Length: <bytes>\r\n\r\n` framing (UTF-8 multi-byte safe)
 * - Lazy `initialize` / `initialized` handshake
 * - Automatic `textDocument/didOpen` & `textDocument/didChange` file synchronization
 * - Passive `textDocument/publishDiagnostics` ingestion
 * - Graceful responses to server-initiated requests (`workspace/configuration`,
 *   `client/registerCapability`, `window/workDoneProgress/create`)
 * - All 9 LSP operations: `diagnostics`, `definition`, `references`, `symbols`,
 *   `hover`, `goToImplementation`, `prepareCallHierarchy`, `incomingCalls`, `outgoingCalls`
 * - Bounded per-request timeouts, bounded stderr capture, and clean `shutdown`/`exit` teardown.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import * as Effect from "effect/Effect"
import {
  CanonicalAbsPath,
  FileUri,
  LspNamespaceError,
  MAX_LSP_FILE_BYTES,
  MAX_LSP_REFERENCES_DEFAULT,
  formatWorkspaceRelativePath,
  normalizeToCanonicalAbsPath,
  type LspDefinitionItem,
  type LspDiagnosticItem,
  type LspReferenceItem,
  type LspSymbolItem
} from "../lspNamespace.ts"
import { scrubSubprocessEnv } from "../sandbox/secretScrub.ts"

export interface LspDiagnosticsResult {
  readonly diagnostics: ReadonlyArray<LspDiagnosticItem>
  readonly totalCount: number
  readonly truncated: boolean
}

export interface LspDefinitionResult {
  readonly definitions: ReadonlyArray<LspDefinitionItem>
}

export interface LspReferencesResult {
  readonly references: ReadonlyArray<LspReferenceItem>
  readonly totalCount: number
  readonly truncated: boolean
}

export interface LspSymbolsResult {
  readonly symbols: ReadonlyArray<LspSymbolItem>
}

export interface LspRange {
  readonly startLine: number
  readonly startCharacter: number
  readonly endLine: number
  readonly endCharacter: number
}

export interface LspHoverResult {
  readonly found: boolean
  readonly contents: string
  readonly range?: LspRange | undefined
}

export interface LspImplementationResult {
  readonly implementations: ReadonlyArray<LspDefinitionItem>
}

export interface LspCallHierarchyItem {
  readonly name: string
  readonly kind: string
  readonly kindNumber?: number | undefined
  readonly detail?: string | undefined
  readonly uri: string
  readonly filePath: string
  readonly range: LspRange
  readonly selectionRange: LspRange
  readonly data?: unknown | undefined
}

export interface LspPrepareCallHierarchyResult {
  readonly items: ReadonlyArray<LspCallHierarchyItem>
}

export interface LspCallHierarchyIncomingCall {
  readonly from: LspCallHierarchyItem
  readonly fromRanges: ReadonlyArray<LspRange>
}

export interface LspIncomingCallsResult {
  readonly calls: ReadonlyArray<LspCallHierarchyIncomingCall>
}

export interface LspCallHierarchyOutgoingCall {
  readonly to: LspCallHierarchyItem
  readonly fromRanges: ReadonlyArray<LspRange>
}

export interface LspOutgoingCallsResult {
  readonly calls: ReadonlyArray<LspCallHierarchyOutgoingCall>
}

export interface ExternalLspBackend {
  readonly id: string
  readonly extensions: ReadonlyArray<string>
  readonly command?: readonly [string, ...Array<string>] | undefined
  readonly supportsFile: (filePath: string) => boolean
  readonly diagnostics: (
    cwd: string,
    input: {
      readonly paths?: ReadonlyArray<string> | undefined
      readonly severity?: "error" | "warning" | undefined
    }
  ) => Effect.Effect<LspDiagnosticsResult, LspNamespaceError>
  readonly definition?:
    | ((
        cwd: string,
        input: {
          readonly filePath: string
          readonly line: number
          readonly character?: number | undefined
          readonly symbol?: string | undefined
        }
      ) => Effect.Effect<LspDefinitionResult, LspNamespaceError>)
    | undefined
  readonly references?:
    | ((
        cwd: string,
        input: {
          readonly filePath: string
          readonly line: number
          readonly character?: number | undefined
          readonly symbol?: string | undefined
          readonly includeDeclaration?: boolean | undefined
          readonly maxResults?: number | undefined
        }
      ) => Effect.Effect<LspReferencesResult, LspNamespaceError>)
    | undefined
  readonly symbols?:
    | ((
        cwd: string,
        input: {
          readonly query?: string | undefined
          readonly filePath?: string | undefined
        }
      ) => Effect.Effect<LspSymbolsResult, LspNamespaceError>)
    | undefined
  readonly hover?:
    | ((
        cwd: string,
        input: {
          readonly filePath: string
          readonly line: number
          readonly character?: number | undefined
          readonly symbol?: string | undefined
        }
      ) => Effect.Effect<LspHoverResult, LspNamespaceError>)
    | undefined
  readonly goToImplementation?:
    | ((
        cwd: string,
        input: {
          readonly filePath: string
          readonly line: number
          readonly character?: number | undefined
          readonly symbol?: string | undefined
        }
      ) => Effect.Effect<LspImplementationResult, LspNamespaceError>)
    | undefined
  readonly prepareCallHierarchy?:
    | ((
        cwd: string,
        input: {
          readonly filePath: string
          readonly line: number
          readonly character?: number | undefined
          readonly symbol?: string | undefined
        }
      ) => Effect.Effect<LspPrepareCallHierarchyResult, LspNamespaceError>)
    | undefined
  readonly incomingCalls?:
    | ((
        cwd: string,
        input: {
          readonly item?: LspCallHierarchyItem | undefined
          readonly filePath?: string | undefined
          readonly line?: number | undefined
          readonly character?: number | undefined
          readonly symbol?: string | undefined
        }
      ) => Effect.Effect<LspIncomingCallsResult, LspNamespaceError>)
    | undefined
  readonly outgoingCalls?:
    | ((
        cwd: string,
        input: {
          readonly item?: LspCallHierarchyItem | undefined
          readonly filePath?: string | undefined
          readonly line?: number | undefined
          readonly character?: number | undefined
          readonly symbol?: string | undefined
        }
      ) => Effect.Effect<LspOutgoingCallsResult, LspNamespaceError>)
    | undefined
  readonly dispose: () => void
}

const DEFAULT_LSP_TIMEOUT_MS = 15_000
const DEFAULT_DIAGNOSTICS_WAIT_MS = 150
const MAX_LSP_STDERR_CHARS = 4_096
const DEFAULT_CONTENT_MODIFIED_RETRY_DELAYS_MS = [100, 250, 250] as const

export const LSP_ERROR_CONTENT_MODIFIED = -32801 as const

export class LspJsonRpcError extends Error {
  readonly code: number
  readonly data?: unknown

  constructor(code: number, message: string, data?: unknown) {
    super(message)
    this.name = "LspJsonRpcError"
    this.code = code
    if (data !== undefined) {
      this.data = data
    }
  }
}

const EXTENSION_LANGUAGE_IDS: Readonly<Record<string, string>> = {
  ".rs": "rust",
  ".py": "python",
  ".pyi": "python",
  ".go": "go",
  ".c": "c",
  ".h": "c",
  ".cc": "cpp",
  ".cpp": "cpp",
  ".cxx": "cpp",
  ".hpp": "cpp",
  ".hh": "cpp",
  ".ts": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".tsx": "typescriptreact",
  ".js": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".jsx": "javascriptreact",
  ".java": "java",
  ".kt": "kotlin",
  ".swift": "swift",
  ".rb": "ruby",
  ".zig": "zig",
  ".lua": "lua",
  ".sh": "shellscript",
  ".json": "json",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".toml": "toml",
  ".coax": "coax"
}

const SYMBOL_KIND_NAMES: Readonly<Record<number, string>> = {
  1: "file",
  2: "module",
  3: "namespace",
  4: "package",
  5: "class",
  6: "method",
  7: "property",
  8: "field",
  9: "constructor",
  10: "enum",
  11: "interface",
  12: "function",
  13: "variable",
  14: "constant",
  15: "string",
  16: "number",
  17: "boolean",
  18: "array",
  19: "object",
  20: "key",
  21: "null",
  22: "enumMember",
  23: "struct",
  24: "event",
  25: "operator",
  26: "typeParameter"
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function inferLspLanguageId(
  filePath: string,
  overrides?: Readonly<Record<string, string>>
): string {
  const ext = path.extname(filePath).toLowerCase()
  if (overrides && overrides[ext]) return overrides[ext]!
  return EXTENSION_LANGUAGE_IDS[ext] ?? "plaintext"
}

/**
 * Encode a JSON-RPC 2.0 message using LSP `Content-Length` byte framing.
 */
export function encodeLspFrame(payload: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(payload), "utf8")
  const header = Buffer.from(`Content-Length: ${body.byteLength}\r\n\r\n`, "ascii")
  return Buffer.concat([header, body])
}

/**
 * Streaming byte-accurate `Content-Length` LSP frame decoder handling
 * partial chunks, coalesced frames, and multi-byte UTF-8 payloads.
 */
export class LspFrameDecoder {
  private buffer: Buffer = Buffer.alloc(0)

  push(chunk: Buffer | Uint8Array): ReadonlyArray<unknown> {
    const incoming = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    this.buffer = this.buffer.byteLength === 0 ? incoming : Buffer.concat([this.buffer, incoming])
    const messages: Array<unknown> = []

    while (this.buffer.byteLength > 0) {
      let sepIdx = this.buffer.indexOf("\r\n\r\n")
      let sepLen = 4
      if (sepIdx === -1) {
        const lfIdx = this.buffer.indexOf("\n\n")
        if (lfIdx === -1) break
        sepIdx = lfIdx
        sepLen = 2
      }

      const headerText = this.buffer.subarray(0, sepIdx).toString("ascii")
      let contentLength: number | undefined
      for (const line of headerText.split(/\r?\n/)) {
        const match = /^content-length:\s*(\d+)\s*$/i.exec(line.trim())
        if (match) {
          contentLength = Number.parseInt(match[1]!, 10)
          break
        }
      }

      const bodyStart = sepIdx + sepLen
      if (contentLength === undefined || !Number.isFinite(contentLength) || contentLength < 0) {
        this.buffer = this.buffer.subarray(bodyStart)
        continue
      }

      const bodyEnd = bodyStart + contentLength
      if (this.buffer.byteLength < bodyEnd) {
        break
      }

      const bodyText = this.buffer.subarray(bodyStart, bodyEnd).toString("utf8")
      this.buffer = this.buffer.subarray(bodyEnd)
      try {
        messages.push(JSON.parse(bodyText))
      } catch {
        // Skip malformed JSON frame
      }
    }

    return messages
  }

  reset(): void {
    this.buffer = Buffer.alloc(0)
  }
}

export interface LspStdioClientOptions {
  readonly id: string
  readonly command: string
  readonly args?: ReadonlyArray<string> | undefined
  readonly cwd: string
  readonly env?: Readonly<Record<string, string>> | undefined
  readonly baseEnv?: Readonly<Record<string, string | undefined>> | undefined
  readonly scrubEnv?: boolean | undefined
  readonly envAllowlist?: ReadonlyArray<string> | undefined
  readonly initializationOptions?: Readonly<Record<string, unknown>> | undefined
  readonly languageIds?: Readonly<Record<string, string>> | undefined
  readonly requestTimeoutMs?: number | undefined
  readonly diagnosticsWaitMs?: number | undefined
  readonly contentModifiedRetryDelaysMs?: ReadonlyArray<number> | undefined
}

interface OpenDocumentState {
  readonly uri: string
  readonly languageId: string
  version: number
  text: string
  readonly syncedAtMs: number
}

interface StoredDiagnosticsEntry {
  readonly diagnostics: ReadonlyArray<LspDiagnosticItem>
  readonly updatedAtMs: number
}

function parseRange(raw: unknown): LspRange | undefined {
  if (!isRecord(raw) || !isRecord(raw.start) || !isRecord(raw.end)) return undefined
  const startLine = typeof raw.start.line === "number" ? raw.start.line + 1 : undefined
  const startChar = typeof raw.start.character === "number" ? raw.start.character + 1 : undefined
  const endLine = typeof raw.end.line === "number" ? raw.end.line + 1 : undefined
  const endChar = typeof raw.end.character === "number" ? raw.end.character + 1 : undefined
  if (
    startLine === undefined ||
    startChar === undefined ||
    endLine === undefined ||
    endChar === undefined
  ) {
    return undefined
  }
  return {
    startLine,
    startCharacter: startChar,
    endLine,
    endCharacter: endChar
  }
}

function toZeroBasedRange(range: LspRange): Record<string, unknown> {
  return {
    start: {
      line: Math.max(0, range.startLine - 1),
      character: Math.max(0, range.startCharacter - 1)
    },
    end: {
      line: Math.max(0, range.endLine - 1),
      character: Math.max(0, range.endCharacter - 1)
    }
  }
}

function readSnippetAtLine(absPath: string, oneBasedLine: number): string {
  try {
    const stat = fs.statSync(absPath)
    if (stat.size > MAX_LSP_FILE_BYTES) return ""
    const lines = fs.readFileSync(absPath, "utf8").split(/\r?\n/)
    return (lines[oneBasedLine - 1] ?? "").trim()
  } catch {
    return ""
  }
}

function resolveZeroBasedPosition(
  absPath: string,
  oneBasedLine: number,
  oneBasedCharacter?: number,
  symbol?: string
): { readonly line: number; readonly character: number } {
  const lineIdx = Math.max(0, Math.floor(oneBasedLine) - 1)
  if (symbol && symbol.trim().length > 0) {
    try {
      const text = fs.readFileSync(absPath, "utf8")
      const lines = text.split(/\r?\n/)
      const lineText = lines[lineIdx] ?? ""
      const cleanSym = symbol.trim()
      const escaped = cleanSym.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      const wordMatch = new RegExp(`\\b${escaped}\\b`).exec(lineText)
      if (wordMatch && wordMatch.index !== undefined) {
        return { line: lineIdx, character: wordMatch.index }
      }
      const subIdx = lineText.indexOf(cleanSym)
      if (subIdx >= 0) {
        return { line: lineIdx, character: subIdx }
      }
    } catch {
      // Fall through to numeric character position
    }
  }
  const charIdx = Math.max(0, Math.floor(oneBasedCharacter ?? 1) - 1)
  return { line: lineIdx, character: charIdx }
}

function extractHoverText(contents: unknown): string {
  if (typeof contents === "string") return contents.trim()
  if (Array.isArray(contents)) {
    return contents
      .map((part) => extractHoverText(part))
      .filter((s) => s.length > 0)
      .join("\n\n")
  }
  if (isRecord(contents)) {
    if (typeof contents.value === "string") {
      if (typeof contents.language === "string" && contents.language.length > 0) {
        return `\`\`\`${contents.language}\n${contents.value.trim()}\n\`\`\``
      }
      return contents.value.trim()
    }
  }
  return ""
}

function uriToCanonicalAndRelative(
  rawUri: string,
  cwd: string
): { readonly absPath: CanonicalAbsPath; readonly relPath: string; readonly uri: FileUri } {
  let absPath: CanonicalAbsPath
  try {
    absPath = rawUri.startsWith("file://")
      ? normalizeToCanonicalAbsPath(fileURLToPath(rawUri), cwd)
      : normalizeToCanonicalAbsPath(rawUri, cwd)
  } catch {
    absPath = CanonicalAbsPath(path.resolve(cwd, rawUri))
  }
  const relPath = formatWorkspaceRelativePath(absPath, cwd)
  const uri = FileUri(rawUri.startsWith("file://") ? rawUri : pathToFileURL(absPath).href)
  return { absPath, relPath, uri }
}

function parseLocationLikeList(raw: unknown, cwd: string): ReadonlyArray<LspDefinitionItem> {
  const entries = Array.isArray(raw) ? raw : isRecord(raw) ? [raw] : []
  const out: Array<LspDefinitionItem> = []
  for (const entry of entries) {
    if (!isRecord(entry)) continue
    if (typeof entry.uri === "string" && isRecord(entry.range)) {
      const range = parseRange(entry.range)
      if (!range) continue
      const { absPath, relPath, uri } = uriToCanonicalAndRelative(entry.uri, cwd)
      out.push({
        filePath: relPath,
        uri,
        startLine: range.startLine,
        endLine: range.endLine,
        preview: readSnippetAtLine(absPath, range.startLine)
      })
      continue
    }
    if (typeof entry.targetUri === "string") {
      const range = parseRange(entry.targetSelectionRange ?? entry.targetRange)
      if (!range) continue
      const { absPath, relPath, uri } = uriToCanonicalAndRelative(entry.targetUri, cwd)
      out.push({
        filePath: relPath,
        uri,
        startLine: range.startLine,
        endLine: range.endLine,
        preview: readSnippetAtLine(absPath, range.startLine)
      })
    }
  }
  return out
}

function parseCallHierarchyItem(raw: unknown, cwd: string): LspCallHierarchyItem | undefined {
  if (!isRecord(raw)) return undefined
  if (typeof raw.name !== "string" || typeof raw.uri !== "string") return undefined
  const range = parseRange(raw.range)
  const selectionRange = parseRange(raw.selectionRange) ?? range
  if (!range || !selectionRange) return undefined
  const { relPath } = uriToCanonicalAndRelative(raw.uri, cwd)
  const kindNum = typeof raw.kind === "number" ? raw.kind : 12
  return {
    name: raw.name,
    kind: SYMBOL_KIND_NAMES[kindNum] ?? `kind(${kindNum})`,
    kindNumber: kindNum,
    ...(typeof raw.detail === "string" && raw.detail.length > 0 ? { detail: raw.detail } : {}),
    uri: raw.uri,
    filePath: relPath,
    range,
    selectionRange,
    ...(raw.data !== undefined ? { data: raw.data } : {})
  }
}

function toWireCallHierarchyItem(item: LspCallHierarchyItem): Record<string, unknown> {
  return {
    name: item.name,
    kind: item.kindNumber ?? 12,
    ...(item.detail !== undefined ? { detail: item.detail } : {}),
    uri: item.uri,
    range: toZeroBasedRange(item.range),
    selectionRange: toZeroBasedRange(item.selectionRange),
    ...(item.data !== undefined ? { data: item.data } : {})
  }
}

export class LspStdioClient {
  private readonly options: LspStdioClientOptions
  private readonly requestTimeoutMs: number
  private readonly diagnosticsWaitMs: number
  private child: ChildProcessWithoutNullStreams | null = null
  private readonly decoder = new LspFrameDecoder()
  private readonly pending = new Map<
    number,
    {
      readonly resolve: (value: unknown) => void
      readonly reject: (err: Error) => void
      readonly timer: ReturnType<typeof setTimeout>
    }
  >()
  private readonly openDocs = new Map<string, OpenDocumentState>()
  private readonly diagnosticsByPath = new Map<string, StoredDiagnosticsEntry>()
  private readonly diagnosticWaiters = new Map<string, Array<() => void>>()
  private nextId = 1
  private stderrTail = ""
  private initialized = false
  private startPromise: Promise<void> | null = null
  private closed = false

  constructor(options: LspStdioClientOptions) {
    this.options = options
    this.requestTimeoutMs = Math.max(200, options.requestTimeoutMs ?? DEFAULT_LSP_TIMEOUT_MS)
    this.diagnosticsWaitMs = Math.max(0, options.diagnosticsWaitMs ?? DEFAULT_DIAGNOSTICS_WAIT_MS)
  }

  getId(): string {
    return this.options.id
  }

  isRunning(): boolean {
    return this.child !== null && !this.closed
  }

  isInitialized(): boolean {
    return this.initialized
  }

  getStderrTail(): string {
    return this.stderrTail
  }

  async start(): Promise<void> {
    if (this.initialized && this.child && !this.closed) return
    if (this.startPromise) return this.startPromise

    this.startPromise = this.doStart().catch((err) => {
      this.startPromise = null
      throw err
    })
    return this.startPromise
  }

  private async doStart(): Promise<void> {
    this.closed = false
    this.decoder.reset()

    const childEnv: NodeJS.ProcessEnv = scrubSubprocessEnv(
      this.options.baseEnv ?? process.env,
      {
        scrubEnv: this.options.scrubEnv !== false,
        envAllowlist: this.options.envAllowlist,
        extraEnv: this.options.env
      }
    )

    const child = spawn(this.options.command, [...(this.options.args ?? [])], {
      cwd: this.options.cwd,
      env: childEnv,
      stdio: ["pipe", "pipe", "pipe"]
    })
    this.child = child

    child.stdout.on("data", (chunk: Buffer) => {
      const frames = this.decoder.push(chunk)
      for (const frame of frames) {
        this.handleIncomingMessage(frame)
      }
    })

    child.stderr.setEncoding("utf8")
    child.stderr.on("data", (chunk: string) => {
      const combined = this.stderrTail + chunk
      this.stderrTail =
        combined.length > MAX_LSP_STDERR_CHARS
          ? combined.slice(combined.length - MAX_LSP_STDERR_CHARS)
          : combined
    })

    child.on("error", (err) => {
      this.failAll(new Error(`LSP server '${this.options.id}' failed to spawn: ${err.message}`))
    })
    child.on("exit", (code) => {
      const tail = this.stderrTail.trim()
      const suffix = tail.length > 0 ? ` — stderr: ${tail.slice(-240)}` : ""
      this.failAll(
        new Error(`LSP server '${this.options.id}' exited (code ${code ?? "null"})${suffix}`)
      )
    })

    const canonicalCwd = normalizeToCanonicalAbsPath(".", this.options.cwd)
    const rootUri = pathToFileURL(canonicalCwd).href

    await this.sendRawRequest("initialize", {
      processId: process.pid,
      clientInfo: { name: "psionic-code" },
      rootPath: canonicalCwd,
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: path.basename(canonicalCwd) || "workspace" }],
      ...(this.options.initializationOptions !== undefined
        ? { initializationOptions: this.options.initializationOptions }
        : {}),
      capabilities: {
        workspace: {
          configuration: true,
          workspaceFolders: true,
          symbol: { dynamicRegistration: false }
        },
        textDocument: {
          synchronization: {
            dynamicRegistration: false,
            didSave: true
          },
          hover: { contentFormat: ["markdown", "plaintext"] },
          definition: { linkSupport: true },
          implementation: { linkSupport: true },
          references: {},
          documentSymbol: { hierarchicalDocumentSymbolSupport: true },
          callHierarchy: { dynamicRegistration: false },
          publishDiagnostics: { relatedInformation: true }
        }
      }
    })

    this.sendRawNotification("initialized", {})
    this.initialized = true
  }

  private writeFrame(payload: unknown): void {
    if (!this.child || this.closed) return
    try {
      this.child.stdin.write(encodeLspFrame(payload))
    } catch {
      // Ignore write-after-close
    }
  }

  private sendRawRequest(
    method: string,
    params?: unknown,
    timeoutMs: number = this.requestTimeoutMs
  ): Promise<unknown> {
    if (!this.child || this.closed) {
      return Promise.reject(new Error(`LSP server '${this.options.id}' is not running`))
    }
    const id = this.nextId
    this.nextId += 1
    const payload =
      params !== undefined
        ? { jsonrpc: "2.0", id, method, params }
        : { jsonrpc: "2.0", id, method }

    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(
          new Error(
            `LSP request '${method}' on '${this.options.id}' timed out after ${timeoutMs}ms`
          )
        )
      }, timeoutMs)
      timer.unref?.()
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.child!.stdin.write(encodeLspFrame(payload))
      } catch (err) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  private sendRawNotification(method: string, params?: unknown): void {
    const payload =
      params !== undefined ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", method }
    this.writeFrame(payload)
  }

  private handleIncomingMessage(msg: unknown): void {
    if (!isRecord(msg)) return

    if (typeof msg.method === "string" && msg.id !== undefined) {
      this.handleServerRequest(msg.id, msg.method, msg.params)
      return
    }

    if (typeof msg.method === "string") {
      if (msg.method === "textDocument/publishDiagnostics") {
        this.handlePublishDiagnostics(msg.params)
      }
      return
    }

    if (typeof msg.id === "number" || typeof msg.id === "string") {
      const numericId = typeof msg.id === "number" ? msg.id : Number.parseInt(msg.id, 10)
      const waiter = Number.isInteger(numericId) ? this.pending.get(numericId) : undefined
      if (!waiter) return
      clearTimeout(waiter.timer)
      this.pending.delete(numericId)
      if (isRecord(msg.error)) {
        const code = typeof msg.error.code === "number" ? msg.error.code : -1
        const message =
          typeof msg.error.message === "string"
            ? msg.error.message
            : `LSP error ${String(code)}`
        waiter.reject(new LspJsonRpcError(code, message, msg.error.data))
      } else {
        waiter.resolve(msg.result)
      }
    }
  }

  private handleServerRequest(id: unknown, method: string, params: unknown): void {
    if (method === "workspace/configuration") {
      const result =
        isRecord(params) && Array.isArray(params.items)
          ? params.items.map(() => null)
          : [null]
      this.writeFrame({ jsonrpc: "2.0", id, result })
      return
    }
    if (
      method === "client/registerCapability" ||
      method === "client/unregisterCapability" ||
      method === "window/workDoneProgress/create" ||
      method === "workspace/diagnostic/refresh" ||
      method === "workspace/Diagnostic/refresh"
    ) {
      this.writeFrame({ jsonrpc: "2.0", id, result: null })
      return
    }
    if (method === "workspace/applyEdit") {
      this.writeFrame({ jsonrpc: "2.0", id, result: { applied: false } })
      return
    }
    this.writeFrame({ jsonrpc: "2.0", id, result: null })
  }

  private handlePublishDiagnostics(params: unknown): void {
    if (!isRecord(params) || typeof params.uri !== "string") return
    const { absPath, relPath } = uriToCanonicalAndRelative(params.uri, this.options.cwd)
    const rawList = Array.isArray(params.diagnostics) ? params.diagnostics : []
    const items: Array<LspDiagnosticItem> = []
    for (const rawDiag of rawList) {
      if (!isRecord(rawDiag)) continue
      const range = parseRange(rawDiag.range)
      const sevNum = typeof rawDiag.severity === "number" ? rawDiag.severity : 1
      if (sevNum !== 1 && sevNum !== 2) continue
      const severity: "error" | "warning" = sevNum === 1 ? "error" : "warning"
      const code =
        rawDiag.code !== undefined && rawDiag.code !== null
          ? String(rawDiag.code)
          : typeof rawDiag.source === "string"
            ? rawDiag.source
            : "LSP"
      const message = typeof rawDiag.message === "string" ? rawDiag.message : ""
      items.push({
        file: relPath,
        line: range?.startLine ?? 1,
        col: range?.startCharacter ?? 1,
        severity,
        code,
        message
      })
    }
    this.diagnosticsByPath.set(absPath, {
      diagnostics: items,
      updatedAtMs: Date.now()
    })
    const waiters = this.diagnosticWaiters.get(absPath)
    if (waiters && waiters.length > 0) {
      this.diagnosticWaiters.delete(absPath)
      for (const wake of waiters) wake()
    }
  }

  private failAll(err: Error): void {
    this.closed = true
    this.initialized = false
    this.startPromise = null
    for (const [id, waiter] of this.pending) {
      clearTimeout(waiter.timer)
      waiter.reject(err)
      this.pending.delete(id)
    }
    for (const [key, waiters] of this.diagnosticWaiters) {
      for (const wake of waiters) wake()
      this.diagnosticWaiters.delete(key)
    }
  }

  private async sleepBackoff(delayMs: number): Promise<void> {
    if (delayMs <= 0) return
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, delayMs)
      timer.unref?.()
    })
  }

  async request(method: string, params?: unknown, timeoutMs?: number): Promise<unknown> {
    await this.start()
    const retryDelays =
      this.options.contentModifiedRetryDelaysMs ?? DEFAULT_CONTENT_MODIFIED_RETRY_DELAYS_MS

    let attempt = 0
    while (true) {
      try {
        return await this.sendRawRequest(method, params, timeoutMs)
      } catch (err) {
        const isContentModified =
          err instanceof LspJsonRpcError && err.code === LSP_ERROR_CONTENT_MODIFIED
        if (!isContentModified || attempt >= retryDelays.length || !this.isRunning()) {
          throw err
        }
        const delayMs = retryDelays[attempt] ?? 100
        attempt += 1
        await this.sleepBackoff(delayMs)
        if (!this.isRunning()) {
          throw err
        }
        for (const docPath of [...this.openDocs.keys()]) {
          if (fs.existsSync(docPath)) {
            try {
              await this.ensureDocumentSynced(docPath)
            } catch {
              // Ignore transient sync error during retry
            }
          }
        }
      }
    }
  }

  async ensureDocumentSynced(absPath: string): Promise<{
    readonly uri: string
    readonly changed: boolean
  }> {
    await this.start()
    const canonical = normalizeToCanonicalAbsPath(absPath, this.options.cwd)
    const uri = pathToFileURL(canonical).href
    const stat = fs.statSync(canonical)
    if (stat.size > MAX_LSP_FILE_BYTES) {
      throw new Error(`File '${canonical}' exceeds MAX_LSP_FILE_BYTES (${MAX_LSP_FILE_BYTES}).`)
    }
    const text = fs.readFileSync(canonical, "utf8")
    const existing = this.openDocs.get(canonical)
    if (!existing) {
      const languageId = inferLspLanguageId(canonical, this.options.languageIds)
      this.openDocs.set(canonical, {
        uri,
        languageId,
        version: 1,
        text,
        syncedAtMs: Date.now()
      })
      this.sendRawNotification("textDocument/didOpen", {
        textDocument: { uri, languageId, version: 1, text }
      })
      return { uri, changed: true }
    }
    if (existing.text !== text) {
      existing.version += 1
      existing.text = text
      this.sendRawNotification("textDocument/didChange", {
        textDocument: { uri, version: existing.version },
        contentChanges: [{ text }]
      })
      return { uri, changed: true }
    }
    return { uri, changed: false }
  }

  private waitForDiagnosticsPublish(absPath: string, sinceMs: number): Promise<void> {
    const existing = this.diagnosticsByPath.get(absPath)
    if (existing && existing.updatedAtMs >= sinceMs) {
      return Promise.resolve()
    }
    if (this.diagnosticsWaitMs <= 0) return Promise.resolve()
    return new Promise<void>((resolve) => {
      let settled = false
      const done = (): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(done, this.diagnosticsWaitMs)
      timer.unref?.()
      const list = this.diagnosticWaiters.get(absPath) ?? []
      list.push(done)
      this.diagnosticWaiters.set(absPath, list)
    })
  }

  async diagnostics(input: {
    readonly paths?: ReadonlyArray<string> | undefined
    readonly severity?: "error" | "warning" | undefined
  }): Promise<LspDiagnosticsResult> {
    await this.start()
    const targetPaths: Array<string> = []
    for (const raw of input.paths ?? []) {
      const canonical = normalizeToCanonicalAbsPath(raw, this.options.cwd)
      if (!fs.existsSync(canonical)) continue
      const stat = fs.statSync(canonical)
      if (stat.isFile()) {
        const beforeSync = Date.now()
        const { changed } = await this.ensureDocumentSynced(canonical)
        targetPaths.push(canonical)
        if (changed || !this.diagnosticsByPath.has(canonical)) {
          await this.waitForDiagnosticsPublish(canonical, beforeSync)
        }
      }
    }

    const collected: Array<LspDiagnosticItem> = []
    if (targetPaths.length > 0) {
      for (const p of targetPaths) {
        const entry = this.diagnosticsByPath.get(p)
        if (entry) collected.push(...entry.diagnostics)
      }
    } else {
      for (const entry of this.diagnosticsByPath.values()) {
        collected.push(...entry.diagnostics)
      }
    }

    const filtered =
      input.severity !== undefined
        ? collected.filter((d) => d.severity === input.severity)
        : collected
    return {
      diagnostics: filtered,
      totalCount: filtered.length,
      truncated: false
    }
  }

  async definition(input: {
    readonly filePath: string
    readonly line: number
    readonly character?: number | undefined
    readonly symbol?: string | undefined
  }): Promise<LspDefinitionResult> {
    const canonical = normalizeToCanonicalAbsPath(input.filePath, this.options.cwd)
    const { uri } = await this.ensureDocumentSynced(canonical)
    const position = resolveZeroBasedPosition(canonical, input.line, input.character, input.symbol)
    const raw = await this.request("textDocument/definition", {
      textDocument: { uri },
      position
    })
    return {
      definitions: parseLocationLikeList(raw, this.options.cwd)
    }
  }

  async references(input: {
    readonly filePath: string
    readonly line: number
    readonly character?: number | undefined
    readonly symbol?: string | undefined
    readonly includeDeclaration?: boolean | undefined
    readonly maxResults?: number | undefined
  }): Promise<LspReferencesResult> {
    const canonical = normalizeToCanonicalAbsPath(input.filePath, this.options.cwd)
    const { uri } = await this.ensureDocumentSynced(canonical)
    const position = resolveZeroBasedPosition(canonical, input.line, input.character, input.symbol)
    const raw = await this.request("textDocument/references", {
      textDocument: { uri },
      position,
      context: { includeDeclaration: input.includeDeclaration !== false }
    })
    const locations = Array.isArray(raw) ? raw : []
    const all: Array<LspReferenceItem> = []
    for (const loc of locations) {
      if (!isRecord(loc) || typeof loc.uri !== "string" || !isRecord(loc.range)) continue
      const range = parseRange(loc.range)
      if (!range) continue
      const { absPath, relPath } = uriToCanonicalAndRelative(loc.uri, this.options.cwd)
      all.push({
        filePath: relPath,
        line: range.startLine,
        character: range.startCharacter,
        isDefinition: false,
        preview: readSnippetAtLine(absPath, range.startLine)
      })
    }
    const cap = Math.max(
      1,
      Math.min(MAX_LSP_REFERENCES_DEFAULT, input.maxResults ?? MAX_LSP_REFERENCES_DEFAULT)
    )
    return {
      references: all.slice(0, cap),
      totalCount: all.length,
      truncated: all.length > cap
    }
  }

  async symbols(input: {
    readonly query?: string | undefined
    readonly filePath?: string | undefined
  }): Promise<LspSymbolsResult> {
    const queryLower = input.query?.trim().toLowerCase() ?? ""
    if (input.filePath && input.filePath.trim().length > 0) {
      const canonical = normalizeToCanonicalAbsPath(input.filePath, this.options.cwd)
      const { uri } = await this.ensureDocumentSynced(canonical)
      const relPath = formatWorkspaceRelativePath(canonical, this.options.cwd)
      const raw = await this.request("textDocument/documentSymbol", {
        textDocument: { uri }
      })
      const items = Array.isArray(raw) ? raw : []
      const out: Array<LspSymbolItem> = []
      const visitDocumentSymbol = (node: unknown): void => {
        if (!isRecord(node) || typeof node.name !== "string") return
        const kindNum = typeof node.kind === "number" ? node.kind : 12
        const kind = SYMBOL_KIND_NAMES[kindNum] ?? `kind(${kindNum})`
        if (isRecord(node.range)) {
          const range = parseRange(node.range)
          if (range) {
            if (!queryLower || node.name.toLowerCase().includes(queryLower)) {
              out.push({
                name: node.name,
                kind,
                filePath: relPath,
                startLine: range.startLine,
                endLine: range.endLine
              })
            }
          }
          if (Array.isArray(node.children)) {
            for (const child of node.children) {
              visitDocumentSymbol(child)
            }
          }
          return
        }
        if (isRecord(node.location) && isRecord(node.location.range)) {
          const range = parseRange(node.location.range)
          if (range && (!queryLower || node.name.toLowerCase().includes(queryLower))) {
            out.push({
              name: node.name,
              kind,
              filePath: relPath,
              startLine: range.startLine,
              endLine: range.endLine
            })
          }
        }
      }
      for (const item of items) visitDocumentSymbol(item)
      return { symbols: out }
    }

    const raw = await this.request("workspace/symbol", { query: input.query ?? "" })
    const items = Array.isArray(raw) ? raw : []
    const out: Array<LspSymbolItem> = []
    for (const item of items) {
      if (!isRecord(item) || typeof item.name !== "string") continue
      const kindNum = typeof item.kind === "number" ? item.kind : 12
      const kind = SYMBOL_KIND_NAMES[kindNum] ?? `kind(${kindNum})`
      if (isRecord(item.location) && typeof item.location.uri === "string") {
        const range = parseRange(item.location.range)
        const { relPath } = uriToCanonicalAndRelative(item.location.uri, this.options.cwd)
        out.push({
          name: item.name,
          kind,
          filePath: relPath,
          startLine: range?.startLine ?? 1,
          endLine: range?.endLine ?? range?.startLine ?? 1
        })
      }
    }
    return { symbols: out }
  }

  async hover(input: {
    readonly filePath: string
    readonly line: number
    readonly character?: number | undefined
    readonly symbol?: string | undefined
  }): Promise<LspHoverResult> {
    const canonical = normalizeToCanonicalAbsPath(input.filePath, this.options.cwd)
    const { uri } = await this.ensureDocumentSynced(canonical)
    const position = resolveZeroBasedPosition(canonical, input.line, input.character, input.symbol)
    const raw = await this.request("textDocument/hover", {
      textDocument: { uri },
      position
    })
    if (!isRecord(raw) || raw.contents === undefined) {
      return { found: false, contents: "" }
    }
    const contents = extractHoverText(raw.contents)
    const range = parseRange(raw.range)
    return {
      found: contents.length > 0,
      contents,
      ...(range !== undefined ? { range } : {})
    }
  }

  async goToImplementation(input: {
    readonly filePath: string
    readonly line: number
    readonly character?: number | undefined
    readonly symbol?: string | undefined
  }): Promise<LspImplementationResult> {
    const canonical = normalizeToCanonicalAbsPath(input.filePath, this.options.cwd)
    const { uri } = await this.ensureDocumentSynced(canonical)
    const position = resolveZeroBasedPosition(canonical, input.line, input.character, input.symbol)
    const raw = await this.request("textDocument/implementation", {
      textDocument: { uri },
      position
    })
    return {
      implementations: parseLocationLikeList(raw, this.options.cwd)
    }
  }

  async prepareCallHierarchy(input: {
    readonly filePath: string
    readonly line: number
    readonly character?: number | undefined
    readonly symbol?: string | undefined
  }): Promise<LspPrepareCallHierarchyResult> {
    const canonical = normalizeToCanonicalAbsPath(input.filePath, this.options.cwd)
    const { uri } = await this.ensureDocumentSynced(canonical)
    const position = resolveZeroBasedPosition(canonical, input.line, input.character, input.symbol)
    const raw = await this.request("textDocument/prepareCallHierarchy", {
      textDocument: { uri },
      position
    })
    const entries = Array.isArray(raw) ? raw : isRecord(raw) ? [raw] : []
    const items: Array<LspCallHierarchyItem> = []
    for (const entry of entries) {
      const parsed = parseCallHierarchyItem(entry, this.options.cwd)
      if (parsed) items.push(parsed)
    }
    return { items }
  }

  async incomingCalls(input: {
    readonly item?: LspCallHierarchyItem | undefined
    readonly filePath?: string | undefined
    readonly line?: number | undefined
    readonly character?: number | undefined
    readonly symbol?: string | undefined
  }): Promise<LspIncomingCallsResult> {
    let targetItem = input.item
    if (!targetItem) {
      if (!input.filePath || input.line === undefined) {
        throw new Error(
          "`incomingCalls` requires either a CallHierarchy `item` or `{ filePath, line }`."
        )
      }
      const prepared = await this.prepareCallHierarchy({
        filePath: input.filePath,
        line: input.line,
        character: input.character,
        symbol: input.symbol
      })
      targetItem = prepared.items[0]
      if (!targetItem) {
        return { calls: [] }
      }
    }

    const raw = await this.request("callHierarchy/incomingCalls", {
      item: toWireCallHierarchyItem(targetItem)
    })
    const entries = Array.isArray(raw) ? raw : []
    const calls: Array<LspCallHierarchyIncomingCall> = []
    for (const entry of entries) {
      if (!isRecord(entry)) continue
      const from = parseCallHierarchyItem(entry.from, this.options.cwd)
      if (!from) continue
      const fromRanges: Array<LspRange> = []
      if (Array.isArray(entry.fromRanges)) {
        for (const r of entry.fromRanges) {
          const parsedRange = parseRange(r)
          if (parsedRange) fromRanges.push(parsedRange)
        }
      }
      calls.push({ from, fromRanges })
    }
    return { calls }
  }

  async outgoingCalls(input: {
    readonly item?: LspCallHierarchyItem | undefined
    readonly filePath?: string | undefined
    readonly line?: number | undefined
    readonly character?: number | undefined
    readonly symbol?: string | undefined
  }): Promise<LspOutgoingCallsResult> {
    let targetItem = input.item
    if (!targetItem) {
      if (!input.filePath || input.line === undefined) {
        throw new Error(
          "`outgoingCalls` requires either a CallHierarchy `item` or `{ filePath, line }`."
        )
      }
      const prepared = await this.prepareCallHierarchy({
        filePath: input.filePath,
        line: input.line,
        character: input.character,
        symbol: input.symbol
      })
      targetItem = prepared.items[0]
      if (!targetItem) {
        return { calls: [] }
      }
    }

    const raw = await this.request("callHierarchy/outgoingCalls", {
      item: toWireCallHierarchyItem(targetItem)
    })
    const entries = Array.isArray(raw) ? raw : []
    const calls: Array<LspCallHierarchyOutgoingCall> = []
    for (const entry of entries) {
      if (!isRecord(entry)) continue
      const to = parseCallHierarchyItem(entry.to, this.options.cwd)
      if (!to) continue
      const fromRanges: Array<LspRange> = []
      if (Array.isArray(entry.fromRanges)) {
        for (const r of entry.fromRanges) {
          const parsedRange = parseRange(r)
          if (parsedRange) fromRanges.push(parsedRange)
        }
      }
      calls.push({ to, fromRanges })
    }
    return { calls }
  }

  dispose(): void {
    const child = this.child
    if (child && !this.closed) {
      try {
        this.sendRawNotification("shutdown", null)
        this.sendRawNotification("exit", null)
      } catch {
        // Ignore shutdown write errors
      }
    }
    this.failAll(new Error(`LSP server '${this.options.id}' disposed`))
    this.openDocs.clear()
    this.diagnosticsByPath.clear()
    this.child = null
    if (child) {
      try {
        child.stdin.end()
      } catch {
        // Ignore
      }
      try {
        child.kill("SIGTERM")
        const killTimer = setTimeout(() => {
          try {
            if (!child.killed && child.exitCode === null) {
              child.kill("SIGKILL")
            }
          } catch {
            // Already exited
          }
        }, 500)
        killTimer.unref?.()
        child.unref()
      } catch {
        // Already exited
      }
    }
  }
}

export interface StdioLspServerConfig {
  readonly id: string
  readonly command: string
  readonly args?: ReadonlyArray<string> | undefined
  readonly extensions: ReadonlyArray<string>
  readonly env?: Readonly<Record<string, string>> | undefined
  readonly initializationOptions?: Readonly<Record<string, unknown>> | undefined
  readonly languageIds?: Readonly<Record<string, string>> | undefined
  readonly requestTimeoutMs?: number | undefined
  readonly diagnosticsWaitMs?: number | undefined
  readonly scrubEnv?: boolean | undefined
  readonly envAllowlist?: ReadonlyArray<string> | undefined
}

function normalizeExtensions(extensions: ReadonlyArray<string>): ReadonlyArray<string> {
  const out: Array<string> = []
  const seen = new Set<string>()
  for (const raw of extensions) {
    const trimmed = raw.trim().toLowerCase()
    if (trimmed.length === 0) continue
    const ext = trimmed.startsWith(".") ? trimmed : `.${trimmed}`
    if (!seen.has(ext)) {
      seen.add(ext)
      out.push(ext)
    }
  }
  return out
}

function wrapLspPromise<T>(fn: () => Promise<T>): Effect.Effect<T, LspNamespaceError> {
  return Effect.tryPromise({
    try: fn,
    catch: (cause) =>
      cause instanceof LspNamespaceError
        ? cause
        : new LspNamespaceError({
            message: cause instanceof Error ? cause.message : String(cause),
            cause
          })
  })
}

export function createStdioLspBackend(config: StdioLspServerConfig): ExternalLspBackend {
  const extensions = normalizeExtensions(config.extensions)
  const extSet = new Set(extensions)
  const clientsByCwd = new Map<string, LspStdioClient>()

  const getClient = (cwd: string): LspStdioClient => {
    const canonicalCwd = normalizeToCanonicalAbsPath(".", cwd)
    let client = clientsByCwd.get(canonicalCwd)
    if (!client) {
      client = new LspStdioClient({
        id: config.id,
        command: config.command,
        args: config.args,
        cwd: canonicalCwd,
        env: config.env,
        initializationOptions: config.initializationOptions,
        languageIds: config.languageIds,
        requestTimeoutMs: config.requestTimeoutMs,
        diagnosticsWaitMs: config.diagnosticsWaitMs,
        scrubEnv: config.scrubEnv,
        envAllowlist: config.envAllowlist
      })
      clientsByCwd.set(canonicalCwd, client)
    }
    return client
  }

  return {
    id: config.id,
    extensions,
    command: [config.command, ...(config.args ?? [])],
    supportsFile: (filePath: string) => {
      const ext = path.extname(filePath.trim()).toLowerCase()
      return ext.length > 0 && extSet.has(ext)
    },
    diagnostics: (cwd, input) => wrapLspPromise(() => getClient(cwd).diagnostics(input)),
    definition: (cwd, input) => wrapLspPromise(() => getClient(cwd).definition(input)),
    references: (cwd, input) => wrapLspPromise(() => getClient(cwd).references(input)),
    symbols: (cwd, input) => wrapLspPromise(() => getClient(cwd).symbols(input)),
    hover: (cwd, input) => wrapLspPromise(() => getClient(cwd).hover(input)),
    goToImplementation: (cwd, input) =>
      wrapLspPromise(() => getClient(cwd).goToImplementation(input)),
    prepareCallHierarchy: (cwd, input) =>
      wrapLspPromise(() => getClient(cwd).prepareCallHierarchy(input)),
    incomingCalls: (cwd, input) => wrapLspPromise(() => getClient(cwd).incomingCalls(input)),
    outgoingCalls: (cwd, input) => wrapLspPromise(() => getClient(cwd).outgoingCalls(input)),
    dispose: () => {
      for (const client of clientsByCwd.values()) {
        client.dispose()
      }
      clientsByCwd.clear()
    }
  }
}
