/**
 * Consent-Gated Reverse Mobile MCP Broker (`#15047`).
 *
 * Allows a paired `SessionHost` session to request optional phone-side capabilities
 * (`mobile.capture_photo`, `mobile.open_url`, `mobile.share_file`) over the
 * authenticated SSE stream (`client_mcp.request`) and settle them exclusively via
 * `POST /api/session/:id/client-mcp/reply` (`paired_remote` auth) after explicit
 * on-device user confirmation.
 *
 * Pure Effect implementation (`0` interior `Effect.run*` calls, `0` cloud URLs).
 */
import * as Clock from "effect/Clock"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import type { EventFeedShape } from "./eventFeed.ts"

export const MOBILE_CLIENT_MCP_TOOL_NAMES = [
  "mobile.capture_photo",
  "mobile.open_url",
  "mobile.share_file"
] as const

export type MobileClientMcpToolName = (typeof MOBILE_CLIENT_MCP_TOOL_NAMES)[number]

export const DEFAULT_CLIENT_MCP_TIMEOUT_MS = 60_000
export const MIN_CLIENT_MCP_TIMEOUT_MS = 100
export const MAX_CLIENT_MCP_TIMEOUT_MS = 180_000
const SETTLED_RETENTION_LIMIT = 256

export interface MobileClientMcpRequestSnapshot {
  readonly callId: string
  readonly sessionID: string
  readonly toolName: MobileClientMcpToolName
  readonly args: Readonly<Record<string, unknown>>
  readonly createdAtMs: number
  readonly expiresAtMs: number
}

export interface MobileClientMcpResolution {
  readonly callId: string
  readonly sessionID: string
  readonly toolName: MobileClientMcpToolName
  readonly approved: boolean
  readonly result?: unknown
  readonly error?: string | undefined
  readonly settledByDeviceId?: string | undefined
  readonly settledAtMs: number
  readonly timedOut?: boolean | undefined
}

export type MobileClientMcpValidationResult =
  | {
      readonly ok: true
      readonly toolName: MobileClientMcpToolName
      readonly args: Readonly<Record<string, unknown>>
    }
  | {
      readonly ok: false
      readonly message: string
    }

export function isMobileClientMcpToolName(value: unknown): value is MobileClientMcpToolName {
  return (
    value === "mobile.capture_photo" ||
    value === "mobile.open_url" ||
    value === "mobile.share_file"
  )
}

export function validateMobileClientMcpInvocation(
  rawToolName: unknown,
  rawArgs: unknown
): MobileClientMcpValidationResult {
  if (!isMobileClientMcpToolName(rawToolName)) {
    return {
      ok: false,
      message: `Unsupported client MCP tool '${String(rawToolName)}'; expected mobile.capture_photo, mobile.open_url, or mobile.share_file`
    }
  }
  if (rawArgs !== undefined && (typeof rawArgs !== "object" || rawArgs === null || Array.isArray(rawArgs))) {
    return {
      ok: false,
      message: "Client MCP args must be a JSON object"
    }
  }
  const args = (rawArgs ?? {}) as Record<string, unknown>

  if (rawToolName === "mobile.open_url") {
    const url = typeof args["url"] === "string" ? args["url"].trim() : ""
    if (!url || url.length > 2048) {
      return {
        ok: false,
        message: "mobile.open_url requires a non-empty http(s) URL (<= 2048 chars)"
      }
    }
    try {
      const parsed = new URL(url)
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return {
          ok: false,
          message: `mobile.open_url forbids scheme '${parsed.protocol}' (only http/https allowed)`
        }
      }
    } catch {
      return {
        ok: false,
        message: "mobile.open_url requires a valid URL"
      }
    }
    return {
      ok: true,
      toolName: rawToolName,
      args: {
        ...args,
        url
      }
    }
  }

  if (rawToolName === "mobile.share_file") {
    const title = typeof args["title"] === "string" ? args["title"].trim() : ""
    const text = typeof args["text"] === "string" ? args["text"] : ""
    const filePath = typeof args["filePath"] === "string" ? args["filePath"].trim() : ""
    const url = typeof args["url"] === "string" ? args["url"].trim() : ""
    if (!title && !text && !filePath && !url) {
      return {
        ok: false,
        message: "mobile.share_file requires at least one of title, text, filePath, or url"
      }
    }
    if (text.length > 65_536) {
      return {
        ok: false,
        message: "mobile.share_file text exceeds 64 KiB cap"
      }
    }
    return {
      ok: true,
      toolName: rawToolName,
      args
    }
  }

  // mobile.capture_photo
  const prompt = typeof args["prompt"] === "string" ? args["prompt"].slice(0, 240) : undefined
  const preferCamera = typeof args["preferCamera"] === "boolean" ? args["preferCamera"] : true
  return {
    ok: true,
    toolName: rawToolName,
    args: {
      ...(prompt ? { prompt } : {}),
      preferCamera
    }
  }
}

interface PendingClientMcpSlot {
  readonly snapshot: MobileClientMcpRequestSnapshot
  readonly deferred: Deferred.Deferred<MobileClientMcpResolution>
}

export type SettleClientMcpReplyOutcome =
  | {
      readonly ok: true
      readonly resolution: MobileClientMcpResolution
    }
  | {
      readonly ok: false
      readonly status: 400 | 404 | 409
      readonly tag: "InvalidRequestError" | "NotFoundError" | "ClientMcpAlreadySettledError"
      readonly message: string
    }

export interface MobileClientMcpBroker {
  readonly requestToolEffect: (input: {
    readonly sessionID: string
    readonly toolName: MobileClientMcpToolName
    readonly args?: Readonly<Record<string, unknown>> | undefined
    readonly timeoutMs?: number | undefined
  }) => Effect.Effect<MobileClientMcpResolution>
  readonly settleReply: (input: {
    readonly sessionID: string
    readonly callId: string
    readonly deviceId: string
    readonly approved: boolean
    readonly result?: unknown
    readonly error?: string | undefined
    readonly nowMs?: number | undefined
  }) => SettleClientMcpReplyOutcome
  readonly listPending: (
    sessionID?: string,
    nowMs?: number
  ) => ReadonlyArray<MobileClientMcpRequestSnapshot>
  readonly cancelSessionPending: (sessionID: string, nowMs?: number) => number
}

export function createMobileClientMcpBroker(options: {
  readonly feed: EventFeedShape
  readonly defaultTimeoutMs?: number | undefined
}): MobileClientMcpBroker {
  const defaultTimeoutMs = Math.max(
    MIN_CLIENT_MCP_TIMEOUT_MS,
    Math.min(MAX_CLIENT_MCP_TIMEOUT_MS, options.defaultTimeoutMs ?? DEFAULT_CLIENT_MCP_TIMEOUT_MS)
  )
  const pending = new Map<string, PendingClientMcpSlot>()
  const settledHistory = new Map<string, MobileClientMcpResolution>()
  let callCounter = 0

  const recordSettled = (res: MobileClientMcpResolution): void => {
    settledHistory.set(res.callId, res)
    if (settledHistory.size > SETTLED_RETENTION_LIMIT) {
      const oldestKey = settledHistory.keys().next().value
      if (oldestKey !== undefined) {
        settledHistory.delete(oldestKey)
      }
    }
  }

  const expireSlotIfOverdue = (slot: PendingClientMcpSlot, nowMs: number): boolean => {
    if (nowMs < slot.snapshot.expiresAtMs) return false
    if (!pending.delete(slot.snapshot.callId)) return true
    const timedOutRes: MobileClientMcpResolution = {
      callId: slot.snapshot.callId,
      sessionID: slot.snapshot.sessionID,
      toolName: slot.snapshot.toolName,
      approved: false,
      error: "Mobile client MCP consent timed out",
      settledAtMs: nowMs,
      timedOut: true
    }
    recordSettled(timedOutRes)
    Deferred.doneUnsafe(slot.deferred, Exit.succeed(timedOutRes))
    options.feed.publishSync(
      {
        type: "client_mcp.settled",
        sessionID: slot.snapshot.sessionID,
        data: {
          callId: timedOutRes.callId,
          sessionID: timedOutRes.sessionID,
          toolName: timedOutRes.toolName,
          approved: false,
          timedOut: true,
          settledAtMs: nowMs
        }
      },
      nowMs
    )
    return true
  }

  const requestToolEffect = Effect.fn("MobileClientMcpBroker.requestToolEffect")(function* (input: {
    readonly sessionID: string
    readonly toolName: MobileClientMcpToolName
    readonly args?: Readonly<Record<string, unknown>> | undefined
    readonly timeoutMs?: number | undefined
  }) {
    const validated = validateMobileClientMcpInvocation(input.toolName, input.args ?? {})
    const nowMs = yield* Clock.currentTimeMillis
    const callId = `cmcp_${nowMs}_${++callCounter}`
    if (!validated.ok) {
      return {
        callId,
        sessionID: input.sessionID,
        toolName: input.toolName,
        approved: false,
        error: validated.message,
        settledAtMs: nowMs
      } satisfies MobileClientMcpResolution
    }

    const effectiveTimeoutMs = Math.max(
      MIN_CLIENT_MCP_TIMEOUT_MS,
      Math.min(MAX_CLIENT_MCP_TIMEOUT_MS, input.timeoutMs ?? defaultTimeoutMs)
    )
    const snapshot: MobileClientMcpRequestSnapshot = {
      callId,
      sessionID: input.sessionID,
      toolName: validated.toolName,
      args: validated.args,
      createdAtMs: nowMs,
      expiresAtMs: nowMs + effectiveTimeoutMs
    }
    const deferred = Deferred.makeUnsafe<MobileClientMcpResolution>()
    pending.set(callId, { snapshot, deferred })

    yield* options.feed.publish({
      type: "client_mcp.request",
      sessionID: input.sessionID,
      data: {
        callId: snapshot.callId,
        sessionID: snapshot.sessionID,
        toolName: snapshot.toolName,
        args: snapshot.args,
        createdAtMs: snapshot.createdAtMs,
        expiresAtMs: snapshot.expiresAtMs
      }
    })

    const timeoutEffect = Effect.sleep(Duration.millis(effectiveTimeoutMs)).pipe(
      Effect.andThen(
        Effect.gen(function* () {
          const endMs = yield* Clock.currentTimeMillis
          const active = pending.get(callId)
          if (active) {
            pending.delete(callId)
            const timedOutRes: MobileClientMcpResolution = {
              callId,
              sessionID: snapshot.sessionID,
              toolName: snapshot.toolName,
              approved: false,
              error: "Mobile client MCP consent timed out",
              settledAtMs: endMs,
              timedOut: true
            }
            recordSettled(timedOutRes)
            Deferred.doneUnsafe(active.deferred, Exit.succeed(timedOutRes))
            yield* options.feed.publish({
              type: "client_mcp.settled",
              sessionID: snapshot.sessionID,
              data: {
                callId,
                sessionID: snapshot.sessionID,
                toolName: snapshot.toolName,
                approved: false,
                timedOut: true,
                settledAtMs: endMs
              }
            })
            return timedOutRes
          }
          return (
            settledHistory.get(callId) ?? {
              callId,
              sessionID: snapshot.sessionID,
              toolName: snapshot.toolName,
              approved: false,
              error: "Mobile client MCP consent timed out",
              settledAtMs: endMs,
              timedOut: true
            }
          )
        })
      )
    )

    return yield* Effect.raceFirst(Deferred.await(deferred), timeoutEffect).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          const leftover = pending.get(callId)
          if (leftover) {
            pending.delete(callId)
            const abortedRes: MobileClientMcpResolution = {
              callId,
              sessionID: snapshot.sessionID,
              toolName: snapshot.toolName,
              approved: false,
              error: "Mobile client MCP request interrupted",
              settledAtMs: Date.now()
            }
            recordSettled(abortedRes)
            Deferred.doneUnsafe(leftover.deferred, Exit.succeed(abortedRes))
          }
        })
      )
    )
  })

  const settleReply: MobileClientMcpBroker["settleReply"] = (input) => {
    const nowMs = input.nowMs ?? Date.now()
    const callId = input.callId.trim()
    if (!callId) {
      return {
        ok: false,
        status: 400,
        tag: "InvalidRequestError",
        message: "callId is required"
      }
    }

    const prior = settledHistory.get(callId)
    if (prior) {
      if (prior.sessionID !== input.sessionID) {
        return {
          ok: false,
          status: 400,
          tag: "InvalidRequestError",
          message: "callId belongs to a different session"
        }
      }
      return {
        ok: false,
        status: 409,
        tag: "ClientMcpAlreadySettledError",
        message: `Client MCP call '${callId}' was already settled`
      }
    }

    const slot = pending.get(callId)
    if (!slot) {
      return {
        ok: false,
        status: 404,
        tag: "NotFoundError",
        message: `Client MCP call '${callId}' not found`
      }
    }
    if (slot.snapshot.sessionID !== input.sessionID) {
      return {
        ok: false,
        status: 400,
        tag: "InvalidRequestError",
        message: "callId belongs to a different session"
      }
    }
    if (expireSlotIfOverdue(slot, nowMs)) {
      return {
        ok: false,
        status: 409,
        tag: "ClientMcpAlreadySettledError",
        message: `Client MCP call '${callId}' expired before reply`
      }
    }

    pending.delete(callId)
    const resolution: MobileClientMcpResolution = {
      callId,
      sessionID: slot.snapshot.sessionID,
      toolName: slot.snapshot.toolName,
      approved: input.approved,
      ...(input.result !== undefined ? { result: input.result } : {}),
      ...(typeof input.error === "string" && input.error.trim().length > 0
        ? { error: input.error.trim() }
        : !input.approved
          ? { error: "Denied on mobile device" }
          : {}),
      settledByDeviceId: input.deviceId,
      settledAtMs: nowMs
    }
    recordSettled(resolution)
    Deferred.doneUnsafe(slot.deferred, Exit.succeed(resolution))
    options.feed.publishSync(
      {
        type: "client_mcp.settled",
        sessionID: resolution.sessionID,
        data: {
          callId: resolution.callId,
          sessionID: resolution.sessionID,
          toolName: resolution.toolName,
          approved: resolution.approved,
          settledByDeviceId: resolution.settledByDeviceId,
          settledAtMs: resolution.settledAtMs
        }
      },
      nowMs
    )
    return {
      ok: true,
      resolution
    }
  }

  const listPending: MobileClientMcpBroker["listPending"] = (sessionID, nowMs = Date.now()) => {
    const out: Array<MobileClientMcpRequestSnapshot> = []
    for (const slot of [...pending.values()]) {
      if (expireSlotIfOverdue(slot, nowMs)) continue
      if (sessionID && slot.snapshot.sessionID !== sessionID) continue
      out.push(slot.snapshot)
    }
    return out
  }

  const cancelSessionPending: MobileClientMcpBroker["cancelSessionPending"] = (
    sessionID,
    nowMs = Date.now()
  ) => {
    let count = 0
    for (const [id, slot] of [...pending.entries()]) {
      if (slot.snapshot.sessionID !== sessionID) continue
      pending.delete(id)
      count += 1
      const cancelled: MobileClientMcpResolution = {
        callId: id,
        sessionID,
        toolName: slot.snapshot.toolName,
        approved: false,
        error: "Session closed before mobile MCP settlement",
        settledAtMs: nowMs
      }
      recordSettled(cancelled)
      Deferred.doneUnsafe(slot.deferred, Exit.succeed(cancelled))
    }
    return count
  }

  return {
    requestToolEffect,
    settleReply,
    listPending,
    cancelSessionPending
  }
}
