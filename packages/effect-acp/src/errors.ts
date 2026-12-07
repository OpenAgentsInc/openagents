/**
 * Typed Effect v4 ACP error hierarchy and JSON-RPC 2.0 / ACP error code helpers.
 */
import * as Data from "effect/Data"
import * as Schema from "effect/Schema"

// ---- Standard JSON-RPC 2.0 & ACP Error Codes ----

export const JSONRPC_PARSE_ERROR = -32700 as const
export const JSONRPC_INVALID_REQUEST = -32600 as const
export const JSONRPC_METHOD_NOT_FOUND = -32601 as const
export const JSONRPC_INVALID_PARAMS = -32602 as const
export const JSONRPC_INTERNAL_ERROR = -32603 as const

export const ACP_AUTH_REQUIRED = -32000 as const
export const ACP_RESOURCE_NOT_FOUND = -32002 as const
export const ACP_UNSUPPORTED_PROTOCOL_VERSION = -32022 as const
export const MCP_UNSUPPORTED_PROTOCOL_VERSION = -32022 as const
export const ACP_REQUEST_CANCELLED = -32800 as const
export const ACP_MCP_RESOURCE_LIMIT_EXCEEDED = -33000 as const
export const ACP_MCP_SERVER_UNAVAILABLE = -33001 as const
export const ACP_MCP_BACKEND_FAILED = -33002 as const

export const ACP_ERROR_CODES = {
  PARSE_ERROR: JSONRPC_PARSE_ERROR,
  INVALID_REQUEST: JSONRPC_INVALID_REQUEST,
  METHOD_NOT_FOUND: JSONRPC_METHOD_NOT_FOUND,
  INVALID_PARAMS: JSONRPC_INVALID_PARAMS,
  INTERNAL_ERROR: JSONRPC_INTERNAL_ERROR,
  AUTH_REQUIRED: ACP_AUTH_REQUIRED,
  RESOURCE_NOT_FOUND: ACP_RESOURCE_NOT_FOUND,
  UNSUPPORTED_PROTOCOL_VERSION: ACP_UNSUPPORTED_PROTOCOL_VERSION,
  REQUEST_CANCELLED: ACP_REQUEST_CANCELLED,
  MCP_RESOURCE_LIMIT_EXCEEDED: ACP_MCP_RESOURCE_LIMIT_EXCEEDED,
  MCP_SERVER_UNAVAILABLE: ACP_MCP_SERVER_UNAVAILABLE,
  MCP_BACKEND_FAILED: ACP_MCP_BACKEND_FAILED
} as const

export type AcpKnownErrorCode = (typeof ACP_ERROR_CODES)[keyof typeof ACP_ERROR_CODES]

export const AcpRequestIdSchema = Schema.Union([Schema.String, Schema.Number])
export type AcpRequestId = typeof AcpRequestIdSchema.Type

export const JsonRpcErrorObjectSchema = Schema.Struct({
  code: Schema.Int,
  message: Schema.String,
  data: Schema.optionalKey(Schema.Unknown)
})
export type JsonRpcErrorObject = typeof JsonRpcErrorObjectSchema.Type

// ---- Typed Effect Errors ----

export class AcpTransportError extends Data.TaggedError("AcpTransportError")<{
  readonly transport?: "stdio" | "http" | "ws" | "memory" | undefined
  readonly operation?: string | undefined
  readonly detail: string
  readonly statusCode?: number | undefined
  readonly exitCode?: number | null | undefined
  readonly signal?: string | null | undefined
  readonly stderr?: string | undefined
  readonly cause?: unknown
}> {
  override get message(): string {
    const prefix = this.transport ? `[acp:${this.transport}]` : "[acp:transport]"
    const op = this.operation ? ` ${this.operation}:` : ""
    const status = this.statusCode !== undefined ? ` (HTTP ${this.statusCode})` : ""
    const exit =
      this.signal != null
        ? ` (signal ${this.signal})`
        : this.exitCode != null
          ? ` (exit ${this.exitCode})`
          : ""
    const stderrSuffix =
      this.stderr && this.stderr.trim().length > 0 ? `\n${this.stderr.trim()}` : ""
    return `${prefix}${op} ${this.detail}${status}${exit}${stderrSuffix}`
  }
}

export class AcpProtocolError extends Data.TaggedError("AcpProtocolError")<{
  readonly code: number
  readonly errorMessage: string
  readonly data?: unknown
  readonly method?: string | undefined
  readonly requestId?: AcpRequestId | undefined
  readonly cause?: unknown
}> {
  override get message(): string {
    const methodPart = this.method ? ` (${this.method})` : ""
    return `ACP protocol error ${this.code}${methodPart}: ${this.errorMessage}`
  }

  toJsonRpcError(): JsonRpcErrorObject {
    return this.data !== undefined
      ? { code: this.code, message: this.errorMessage, data: this.data }
      : { code: this.code, message: this.errorMessage }
  }

  static parseError(message = "Parse error", data?: unknown): AcpProtocolError {
    return new AcpProtocolError({ code: JSONRPC_PARSE_ERROR, errorMessage: message, data })
  }

  static invalidRequest(message = "Invalid request", data?: unknown): AcpProtocolError {
    return new AcpProtocolError({ code: JSONRPC_INVALID_REQUEST, errorMessage: message, data })
  }

  static methodNotFound(method: string): AcpProtocolError {
    return new AcpProtocolError({
      code: JSONRPC_METHOD_NOT_FOUND,
      errorMessage: `Method not found: ${method}`,
      method
    })
  }

  static invalidParams(message = "Invalid params", data?: unknown): AcpProtocolError {
    return new AcpProtocolError({ code: JSONRPC_INVALID_PARAMS, errorMessage: message, data })
  }

  static internalError(message = "Internal error", data?: unknown): AcpProtocolError {
    return new AcpProtocolError({ code: JSONRPC_INTERNAL_ERROR, errorMessage: message, data })
  }

  static resourceNotFound(message = "Resource not found", data?: unknown): AcpProtocolError {
    return new AcpProtocolError({ code: ACP_RESOURCE_NOT_FOUND, errorMessage: message, data })
  }

  static unsupportedProtocolVersion(
    requested: number,
    supported: ReadonlyArray<number>,
    message = `Unsupported protocol version: ${requested}`
  ): AcpProtocolError {
    return new AcpProtocolError({
      code: ACP_UNSUPPORTED_PROTOCOL_VERSION,
      errorMessage: message,
      data: { requested, supported }
    })
  }

  static resourceLimitExceeded(
    message = "Binding resource limit exceeded",
    data?: unknown
  ): AcpProtocolError {
    return new AcpProtocolError({
      code: ACP_MCP_RESOURCE_LIMIT_EXCEEDED,
      errorMessage: message,
      data
    })
  }

  static serverUnavailable(
    message = "Server registration unavailable",
    data?: unknown
  ): AcpProtocolError {
    return new AcpProtocolError({
      code: ACP_MCP_SERVER_UNAVAILABLE,
      errorMessage: message,
      data
    })
  }

  static backendFailed(
    message = "Backend or transport failed without a valid MCP outcome",
    data?: unknown
  ): AcpProtocolError {
    return new AcpProtocolError({
      code: ACP_MCP_BACKEND_FAILED,
      errorMessage: message,
      data
    })
  }
}

export class AcpAuthRequiredError extends Data.TaggedError("AcpAuthRequiredError")<{
  readonly errorMessage: string
  readonly data?: unknown
  readonly method?: string | undefined
  readonly requestId?: AcpRequestId | undefined
  readonly cause?: unknown
}> {
  readonly code = ACP_AUTH_REQUIRED

  override get message(): string {
    const methodPart = this.method ? ` (${this.method})` : ""
    return `ACP authentication required${methodPart}: ${this.errorMessage}`
  }

  toJsonRpcError(): JsonRpcErrorObject {
    return this.data !== undefined
      ? { code: ACP_AUTH_REQUIRED, message: this.errorMessage, data: this.data }
      : { code: ACP_AUTH_REQUIRED, message: this.errorMessage }
  }
}

export class AcpCancelledError extends Data.TaggedError("AcpCancelledError")<{
  readonly errorMessage: string
  readonly method?: string | undefined
  readonly requestId?: AcpRequestId | undefined
  readonly data?: unknown
  readonly cause?: unknown
}> {
  readonly code = ACP_REQUEST_CANCELLED

  override get message(): string {
    const methodPart = this.method ? ` (${this.method})` : ""
    return `ACP request cancelled${methodPart}: ${this.errorMessage}`
  }

  toJsonRpcError(): JsonRpcErrorObject {
    return this.data !== undefined
      ? { code: ACP_REQUEST_CANCELLED, message: this.errorMessage, data: this.data }
      : { code: ACP_REQUEST_CANCELLED, message: this.errorMessage }
  }
}

export class AcpTimeoutError extends Data.TaggedError("AcpTimeoutError")<{
  readonly method?: string | undefined
  readonly requestId?: AcpRequestId | undefined
  readonly timeoutMs: number
  readonly detail?: string | undefined
}> {
  override get message(): string {
    const target = this.method ? ` for '${this.method}'` : ""
    const extra = this.detail ? `: ${this.detail}` : ""
    return `ACP operation${target} timed out after ${this.timeoutMs}ms${extra}`
  }
}

export class AcpAgentExitedBeforeInitError extends Data.TaggedError("AcpAgentExitedBeforeInitError")<{
  readonly detail: string
  readonly exitCode?: number | null | undefined
  readonly signal?: string | null | undefined
  readonly stderr?: string | undefined
  readonly cause?: unknown
}> {
  readonly code = "agent_exited_before_init" as const

  override get message(): string {
    const exit =
      this.signal != null
        ? ` (signal ${this.signal})`
        : this.exitCode != null
          ? ` (exit ${this.exitCode})`
          : ""
    const stderrSuffix =
      this.stderr && this.stderr.trim().length > 0 ? `\n${this.stderr.trim()}` : ""
    return `[acp:init] ${this.detail}${exit}${stderrSuffix}`
  }
}

export type AcpError =
  | AcpTransportError
  | AcpProtocolError
  | AcpAuthRequiredError
  | AcpCancelledError
  | AcpTimeoutError
  | AcpAgentExitedBeforeInitError

export const isAcpError = (value: unknown): value is AcpError =>
  value instanceof AcpTransportError ||
  value instanceof AcpProtocolError ||
  value instanceof AcpAuthRequiredError ||
  value instanceof AcpCancelledError ||
  value instanceof AcpTimeoutError ||
  value instanceof AcpAgentExitedBeforeInitError

export const fromJsonRpcError = (
  error: JsonRpcErrorObject,
  context?: {
    readonly method?: string | undefined
    readonly requestId?: AcpRequestId | undefined
    readonly cause?: unknown
  }
): AcpProtocolError | AcpAuthRequiredError | AcpCancelledError => {
  if (error.code === ACP_AUTH_REQUIRED) {
    return new AcpAuthRequiredError({
      errorMessage: error.message,
      data: error.data,
      method: context?.method,
      requestId: context?.requestId,
      cause: context?.cause
    })
  }
  if (error.code === ACP_REQUEST_CANCELLED) {
    return new AcpCancelledError({
      errorMessage: error.message,
      data: error.data,
      method: context?.method,
      requestId: context?.requestId,
      cause: context?.cause
    })
  }
  return new AcpProtocolError({
    code: error.code,
    errorMessage: error.message,
    data: error.data,
    method: context?.method,
    requestId: context?.requestId,
    cause: context?.cause
  })
}

export const toJsonRpcErrorObject = (error: unknown): JsonRpcErrorObject => {
  if (
    error instanceof AcpProtocolError ||
    error instanceof AcpAuthRequiredError ||
    error instanceof AcpCancelledError
  ) {
    return error.toJsonRpcError()
  }
  if (error instanceof AcpTimeoutError) {
    return { code: JSONRPC_INTERNAL_ERROR, message: error.message }
  }
  if (error instanceof AcpTransportError || error instanceof AcpAgentExitedBeforeInitError) {
    return { code: JSONRPC_INTERNAL_ERROR, message: error.message }
  }
  if (error instanceof Error) {
    return { code: JSONRPC_INTERNAL_ERROR, message: error.message }
  }
  return { code: JSONRPC_INTERNAL_ERROR, message: String(error) }
}
