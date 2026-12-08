// Firm reason: 6 (Effect v4 Schema.TaggedError IPC & service error contracts for Electron main #14507).
import { Schema } from "effect"

export class DesktopIpcError extends Schema.TaggedError<DesktopIpcError>()(
  "DesktopIpcError",
  {
    code: Schema.String,
    message: Schema.String,
    method: Schema.optional(Schema.String)
  }
) {}

export class DesktopServiceError extends Schema.TaggedError<DesktopServiceError>()(
  "DesktopServiceError",
  {
    service: Schema.String,
    message: Schema.String
  }
) {}

export interface SerializedDesktopIpcError {
  readonly ok: false
  readonly error: string
  readonly errorTag?: string
  readonly errorCode?: string
}

/**
 * Uniformly serializes tagged Effect errors (and unexpected JS errors) at the
 * Electron `ipcMain.handle(...)` boundary without leaking stack traces or
 * internal runtime objects across the structured-clone IPC bridge.
 */
export function serializeDesktopIpcError(err: unknown): SerializedDesktopIpcError {
  if (err instanceof DesktopIpcError) {
    return {
      ok: false,
      error: err.message,
      errorTag: err._tag,
      errorCode: err.code
    }
  }
  if (err instanceof DesktopServiceError) {
    return {
      ok: false,
      error: err.message,
      errorTag: err._tag,
      errorCode: err.service
    }
  }
  if (typeof err === "object" && err !== null && "_tag" in err && typeof err._tag === "string") {
    const record = err as Record<string, unknown>
    const message =
      typeof record["message"] === "string" && record["message"].length > 0
        ? record["message"]
        : String(err)
    const code = typeof record["code"] === "string" ? record["code"] : undefined
    return {
      ok: false,
      error: message,
      errorTag: err._tag,
      ...(code ? { errorCode: code } : {})
    }
  }
  return {
    ok: false,
    error: err instanceof Error ? err.message : String(err)
  }
}
