// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — shared LSP 3.17 JSON-RPC 2.0 wire types, error tags, language IDs, and Content-Length frame codec)
import path from "node:path"
import * as Data from "effect/Data"
import type * as Effect from "effect/Effect"
import type {
  LspDefinitionItem,
  LspDiagnosticItem,
  LspNamespaceError,
  LspReferenceItem,
  LspSymbolItem
} from "../lspNamespace.ts"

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

export const LSP_ERROR_CONTENT_MODIFIED = -32801 as const

const LspJsonRpcErrorBase = Data.TaggedError("LspJsonRpcError")

export class LspJsonRpcError extends LspJsonRpcErrorBase<{
  readonly code: number
  readonly message: string
  readonly data?: unknown
}> {
  constructor(
    codeOrProps:
      | number
      | {
          readonly code: number
          readonly message: string
          readonly data?: unknown
        },
    message?: string,
    data?: unknown
  ) {
    if (typeof codeOrProps === "number") {
      super({
        code: codeOrProps,
        message: message ?? `LSP error ${String(codeOrProps)}`,
        ...(data !== undefined ? { data } : {})
      })
    } else {
      super(codeOrProps)
    }
  }
}

export const EXTENSION_LANGUAGE_IDS: Readonly<Record<string, string>> = {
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

export const SYMBOL_KIND_NAMES: Readonly<Record<number, string>> = {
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
      } catch (parseErr) {
        void parseErr
      }
    }

    return messages
  }

  reset(): void {
    this.buffer = Buffer.alloc(0)
  }
}
