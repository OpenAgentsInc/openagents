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
import type { WorkspaceToolParameters } from "../tools/workspaceTools.ts"

export const MOBILE_CLIENT_MCP_TOOL_NAMES = [
  "mobile.capture_photo",
  "mobile.open_url",
  "mobile.share_file"
] as const

export const MOBILE_OPT_IN_CAPABILITY_TOOL_NAMES = [
  "mobile.calendar",
  "mobile.reminders",
  "mobile.contacts",
  "mobile.location",
  "mobile.timers"
] as const

export const ALL_MOBILE_CLIENT_MCP_TOOL_NAMES = [
  ...MOBILE_CLIENT_MCP_TOOL_NAMES,
  ...MOBILE_OPT_IN_CAPABILITY_TOOL_NAMES
] as const

export type MobileBaseClientMcpToolName = (typeof MOBILE_CLIENT_MCP_TOOL_NAMES)[number]
export type MobileOptInCapabilityToolName = (typeof MOBILE_OPT_IN_CAPABILITY_TOOL_NAMES)[number]
export type MobileClientMcpToolName = (typeof ALL_MOBILE_CLIENT_MCP_TOOL_NAMES)[number]

/**
 * Default session permission posture remains `"bypassPermissions"` (`Allow all`) everywhere,
 * while personal mobile OS capabilities still require explicit on-device user consent.
 */
export const DEFAULT_MOBILE_SESSION_PERMISSION_MODE = "bypassPermissions" as const

export interface MobileCapabilityGrant {
  readonly via: ReadonlyArray<string>
  readonly capabilities: ReadonlyArray<string>
}

export const MOBILE_TOOL_REQUIRED_CAPABILITY: Readonly<
  Record<MobileOptInCapabilityToolName, string>
> = {
  "mobile.calendar": "calendar",
  "mobile.reminders": "reminders",
  "mobile.contacts": "contacts",
  "mobile.location": "location",
  "mobile.timers": "timers"
}

export const DEFAULT_SESSION_HOST_MOBILE_CAPABILITY_GRANTS: ReadonlyArray<MobileCapabilityGrant> = [
  {
    via: ["session/mcp"],
    capabilities: ["calendar", "reminders", "contacts", "location", "timers"]
  }
]

/**
 * Parses `OA_MOBILE_CLIENT_MCP_GRANTS` (`<via0>/<via1>:capA,capB;...` or JSON array)
 * when explicitly configured; defaults to `DEFAULT_SESSION_HOST_MOBILE_CAPABILITY_GRANTS`
 * so root `SessionHost` sessions authorize `["session/mcp"]` opt-in capabilities
 * (which still require explicit on-device user consent on every invocation).
 */
export function resolveSessionHostMobileCapabilityGrants(
  rawEnvValue?: string | undefined
): ReadonlyArray<MobileCapabilityGrant> {
  if (rawEnvValue === undefined) {
    return DEFAULT_SESSION_HOST_MOBILE_CAPABILITY_GRANTS
  }
  const trimmed = rawEnvValue.trim()
  if (!trimmed || trimmed === "none" || trimmed === "0") {
    return []
  }
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown
      if (Array.isArray(parsed)) {
        return parsed
          .filter(
            (g): g is { readonly via: ReadonlyArray<unknown>; readonly capabilities: ReadonlyArray<unknown> } =>
              typeof g === "object" &&
              g !== null &&
              Array.isArray((g as Record<string, unknown>)["via"]) &&
              Array.isArray((g as Record<string, unknown>)["capabilities"])
          )
          .map((g) => ({
            via: g.via.filter((v): v is string => typeof v === "string" && v.trim().length > 0),
            capabilities: g.capabilities.filter(
              (c): c is string => typeof c === "string" && c.trim().length > 0
            )
          }))
          .filter((g) => g.via.length > 0 && g.capabilities.length > 0)
      }
    } catch {
      return []
    }
  }
  const grants: Array<MobileCapabilityGrant> = []
  for (const entry of trimmed.split(";")) {
    const clean = entry.trim()
    if (!clean) continue
    const colonIdx = clean.indexOf(":")
    if (colonIdx <= 0) continue
    const via = clean
      .slice(0, colonIdx)
      .split("/")
      .map((s) => s.trim())
      .filter(Boolean)
    const capabilities = clean
      .slice(colonIdx + 1)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
    if (via.length > 0 && capabilities.length > 0) {
      grants.push({ via, capabilities })
    }
  }
  return grants
}

export type MobileClientMcpLlmToolName =
  | "mobile_capture_photo"
  | "mobile_open_url"
  | "mobile_share_file"
  | "mobile_calendar"
  | "mobile_reminders"
  | "mobile_contacts"
  | "mobile_location"
  | "mobile_timers"

export interface MobileClientMcpLlmToolSpec {
  readonly llmToolName: MobileClientMcpLlmToolName
  readonly canonicalToolName: MobileClientMcpToolName
  readonly optInCapability?: string | undefined
  readonly description: string
  readonly parameters: WorkspaceToolParameters
  readonly defaultSummary: string
}

export const MOBILE_CLIENT_MCP_LLM_TOOL_SPECS: ReadonlyArray<MobileClientMcpLlmToolSpec> = [
  {
    llmToolName: "mobile_capture_photo",
    canonicalToolName: "mobile.capture_photo",
    description:
      "Request explicit on-device user consent on a paired Psionic Code Mobile device to capture or attach a photo.",
    parameters: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description: "Optional capture guidance displayed on the consent sheet."
        },
        preferCamera: {
          type: "boolean",
          description: "Prefer camera over photo library (default: true)."
        }
      }
    },
    defaultSummary: "Capture photo on paired mobile device"
  },
  {
    llmToolName: "mobile_open_url",
    canonicalToolName: "mobile.open_url",
    description:
      "Request explicit on-device user consent on a paired Psionic Code Mobile device to open an http(s) URL.",
    parameters: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "HTTPS or HTTP URL to open on the paired mobile device."
        }
      },
      required: ["url"]
    },
    defaultSummary: "Open URL on paired mobile device"
  },
  {
    llmToolName: "mobile_share_file",
    canonicalToolName: "mobile.share_file",
    description:
      "Request explicit on-device user consent on a paired Psionic Code Mobile device to open the native share sheet.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Optional share title." },
        text: { type: "string", description: "Optional text payload (<= 64 KiB)." },
        url: { type: "string", description: "Optional URL to share." },
        filePath: { type: "string", description: "Optional workspace file path reference." }
      }
    },
    defaultSummary: "Share content on paired mobile device"
  },
  {
    llmToolName: "mobile_calendar",
    canonicalToolName: "mobile.calendar",
    optInCapability: "calendar",
    description:
      "Request explicit on-device user consent (with root Grant { via }) on a paired mobile device to list or create calendar events.",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list", "create"],
          description: "Calendar action ('list' or 'create')."
        },
        title: {
          type: "string",
          description: "Event title when action is 'create' (<= 240 chars)."
        },
        startIso: {
          type: "string",
          description: "Optional ISO-8601 event start timestamp."
        },
        endIso: {
          type: "string",
          description: "Optional ISO-8601 event end timestamp."
        }
      }
    },
    defaultSummary: "Access calendar on paired mobile device"
  },
  {
    llmToolName: "mobile_reminders",
    canonicalToolName: "mobile.reminders",
    optInCapability: "reminders",
    description:
      "Request explicit on-device user consent (with root Grant { via }) on a paired mobile device to list, create, or complete reminders.",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list", "create", "complete"],
          description: "Reminders action ('list', 'create', or 'complete')."
        },
        title: {
          type: "string",
          description: "Reminder title when action is 'create' (<= 240 chars)."
        },
        reminderId: {
          type: "string",
          description: "Reminder ID when action is 'complete'."
        }
      }
    },
    defaultSummary: "Access reminders on paired mobile device"
  },
  {
    llmToolName: "mobile_contacts",
    canonicalToolName: "mobile.contacts",
    optInCapability: "contacts",
    description:
      "Request explicit on-device user consent (with root Grant { via }) on a paired mobile device to search contacts.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Non-empty contact search query (<= 160 chars)."
        },
        limit: {
          type: "number",
          description: "Maximum contacts to return (1..25, default: 10)."
        }
      },
      required: ["query"]
    },
    defaultSummary: "Search contacts on paired mobile device"
  },
  {
    llmToolName: "mobile_location",
    canonicalToolName: "mobile.location",
    optInCapability: "location",
    description:
      "Request explicit on-device user consent (with root Grant { via }) on a paired mobile device to read coarse or precise location.",
    parameters: {
      type: "object",
      properties: {
        accuracy: {
          type: "string",
          enum: ["coarse", "precise"],
          description: "Requested location accuracy ('coarse' or 'precise')."
        },
        reason: {
          type: "string",
          description: "Optional concise reason displayed on the consent prompt."
        }
      }
    },
    defaultSummary: "Read location on paired mobile device"
  },
  {
    llmToolName: "mobile_timers",
    canonicalToolName: "mobile.timers",
    optInCapability: "timers",
    description:
      "Request explicit on-device user consent (with root Grant { via }) on a paired mobile device to set, list, or cancel timers.",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["set", "list", "cancel"],
          description: "Timers action ('set', 'list', or 'cancel')."
        },
        durationSec: {
          type: "number",
          description: "Timer duration in seconds (1..86400) when action is 'set'."
        },
        label: {
          type: "string",
          description: "Optional timer label (<= 120 chars)."
        },
        timerId: {
          type: "string",
          description: "Timer ID when action is 'cancel'."
        }
      }
    },
    defaultSummary: "Manage timers on paired mobile device"
  }
]

export const MOBILE_OPT_IN_LLM_TOOL_SPECS: ReadonlyArray<MobileClientMcpLlmToolSpec> =
  MOBILE_CLIENT_MCP_LLM_TOOL_SPECS.filter((spec) => spec.optInCapability !== undefined)

export function verifyMobileCapabilityGrantChain(
  grants: ReadonlyArray<MobileCapabilityGrant>,
  requestVia: ReadonlyArray<string>,
  capability: string
): boolean {
  if (requestVia.length === 0 || capability.trim().length === 0) return false
  for (const grant of grants) {
    if (grant.via.length !== requestVia.length) continue
    let chainMatch = true
    for (let i = 0; i < grant.via.length; i++) {
      if (grant.via[i] !== requestVia[i]) {
        chainMatch = false
        break
      }
    }
    if (chainMatch && grant.capabilities.includes(capability)) {
      return true
    }
  }
  return false
}

export const DEFAULT_CLIENT_MCP_TIMEOUT_MS = 60_000
export const MIN_CLIENT_MCP_TIMEOUT_MS = 100
export const MAX_CLIENT_MCP_TIMEOUT_MS = 180_000
export const CLIENT_MCP_SETTLED_RETENTION_TTL_MS = 24 * 60 * 60 * 1_000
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
  readonly capabilityUngranted?: boolean | undefined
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

export function isOptInCapabilityMobileToolName(
  value: unknown
): value is MobileOptInCapabilityToolName {
  return (
    value === "mobile.calendar" ||
    value === "mobile.reminders" ||
    value === "mobile.contacts" ||
    value === "mobile.location" ||
    value === "mobile.timers"
  )
}

export function isMobileClientMcpToolName(value: unknown): value is MobileClientMcpToolName {
  return (
    value === "mobile.capture_photo" ||
    value === "mobile.open_url" ||
    value === "mobile.share_file" ||
    isOptInCapabilityMobileToolName(value)
  )
}

export function validateMobileClientMcpInvocation(
  rawToolName: unknown,
  rawArgs: unknown
): MobileClientMcpValidationResult {
  if (!isMobileClientMcpToolName(rawToolName)) {
    return {
      ok: false,
      message: `Unsupported client MCP tool '${String(rawToolName)}'; expected ${ALL_MOBILE_CLIENT_MCP_TOOL_NAMES.join(", ")}`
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

  if (rawToolName === "mobile.calendar") {
    const action = typeof args["action"] === "string" ? args["action"].trim() : "list"
    if (action !== "list" && action !== "create") {
      return {
        ok: false,
        message: "mobile.calendar action must be 'list' or 'create'"
      }
    }
    const title = typeof args["title"] === "string" ? args["title"].trim() : ""
    if (action === "create" && (!title || title.length > 240)) {
      return {
        ok: false,
        message: "mobile.calendar create requires a non-empty title (<= 240 chars)"
      }
    }
    return {
      ok: true,
      toolName: rawToolName,
      args: {
        ...args,
        action,
        ...(title ? { title } : {})
      }
    }
  }

  if (rawToolName === "mobile.reminders") {
    const action = typeof args["action"] === "string" ? args["action"].trim() : "list"
    if (action !== "list" && action !== "create" && action !== "complete") {
      return {
        ok: false,
        message: "mobile.reminders action must be 'list', 'create', or 'complete'"
      }
    }
    const title = typeof args["title"] === "string" ? args["title"].trim() : ""
    if (action === "create" && (!title || title.length > 240)) {
      return {
        ok: false,
        message: "mobile.reminders create requires a non-empty title (<= 240 chars)"
      }
    }
    return {
      ok: true,
      toolName: rawToolName,
      args: {
        ...args,
        action,
        ...(title ? { title } : {})
      }
    }
  }

  if (rawToolName === "mobile.contacts") {
    const query = typeof args["query"] === "string" ? args["query"].trim() : ""
    if (!query || query.length > 160) {
      return {
        ok: false,
        message: "mobile.contacts requires a non-empty search query (<= 160 chars)"
      }
    }
    const limitRaw = typeof args["limit"] === "number" ? Math.trunc(args["limit"]) : 10
    const limit = Math.max(1, Math.min(25, Number.isFinite(limitRaw) ? limitRaw : 10))
    return {
      ok: true,
      toolName: rawToolName,
      args: {
        query,
        limit
      }
    }
  }

  if (rawToolName === "mobile.location") {
    const accuracy = typeof args["accuracy"] === "string" ? args["accuracy"].trim() : "coarse"
    if (accuracy !== "coarse" && accuracy !== "precise") {
      return {
        ok: false,
        message: "mobile.location accuracy must be 'coarse' or 'precise'"
      }
    }
    const reason = typeof args["reason"] === "string" ? args["reason"].trim().slice(0, 240) : undefined
    return {
      ok: true,
      toolName: rawToolName,
      args: {
        accuracy,
        ...(reason ? { reason } : {})
      }
    }
  }

  if (rawToolName === "mobile.timers") {
    const action = typeof args["action"] === "string" ? args["action"].trim() : "set"
    if (action !== "set" && action !== "list" && action !== "cancel") {
      return {
        ok: false,
        message: "mobile.timers action must be 'set', 'list', or 'cancel'"
      }
    }
    const durationSec = typeof args["durationSec"] === "number" ? Math.trunc(args["durationSec"]) : 0
    if (action === "set" && (!Number.isFinite(durationSec) || durationSec < 1 || durationSec > 86_400)) {
      return {
        ok: false,
        message: "mobile.timers set requires durationSec between 1 and 86400"
      }
    }
    const label = typeof args["label"] === "string" ? args["label"].trim().slice(0, 120) : undefined
    return {
      ok: true,
      toolName: rawToolName,
      args: {
        ...args,
        action,
        ...(action === "set" ? { durationSec } : {}),
        ...(label ? { label } : {})
      }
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
  readonly defaultPermissionMode: typeof DEFAULT_MOBILE_SESSION_PERMISSION_MODE
  readonly requestToolEffect: (input: {
    readonly sessionID: string
    readonly toolName: MobileClientMcpToolName
    readonly args?: Readonly<Record<string, unknown>> | undefined
    readonly timeoutMs?: number | undefined
    readonly via?: ReadonlyArray<string> | undefined
    readonly grants?: ReadonlyArray<MobileCapabilityGrant> | undefined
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
  readonly pruneSettled: (nowMs?: number) => number
  readonly getSettled: (callId: string, nowMs?: number) => MobileClientMcpResolution | undefined
  readonly settledCount: (nowMs?: number) => number
}

export function createMobileClientMcpBroker(options: {
  readonly feed: EventFeedShape
  readonly defaultTimeoutMs?: number | undefined
  readonly grants?: ReadonlyArray<MobileCapabilityGrant> | undefined
  readonly defaultVia?: ReadonlyArray<string> | undefined
  readonly settledRetentionTtlMs?: number | undefined
}): MobileClientMcpBroker {
  const defaultTimeoutMs = Math.max(
    MIN_CLIENT_MCP_TIMEOUT_MS,
    Math.min(MAX_CLIENT_MCP_TIMEOUT_MS, options.defaultTimeoutMs ?? DEFAULT_CLIENT_MCP_TIMEOUT_MS)
  )
  const settledRetentionTtlMs = Math.max(
    1_000,
    options.settledRetentionTtlMs ?? CLIENT_MCP_SETTLED_RETENTION_TTL_MS
  )
  const rootGrants = options.grants ?? []
  const defaultVia = options.defaultVia ?? ["session/mcp"]
  const pending = new Map<string, PendingClientMcpSlot>()
  const settledHistory = new Map<string, MobileClientMcpResolution>()
  let callCounter = 0

  const pruneSettled = (nowMs = Date.now()): number => {
    let pruned = 0
    for (const [id, entry] of [...settledHistory.entries()]) {
      if (nowMs - entry.settledAtMs >= settledRetentionTtlMs) {
        settledHistory.delete(id)
        pruned += 1
      }
    }
    return pruned
  }

  const recordSettled = (res: MobileClientMcpResolution, nowMs = res.settledAtMs): void => {
    pruneSettled(nowMs)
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
    readonly via?: ReadonlyArray<string> | undefined
    readonly grants?: ReadonlyArray<MobileCapabilityGrant> | undefined
  }) {
    const validated = validateMobileClientMcpInvocation(input.toolName, input.args ?? {})
    const nowMs = yield* Clock.currentTimeMillis
    pruneSettled(nowMs)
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

    if (isOptInCapabilityMobileToolName(validated.toolName)) {
      const requiredCap = MOBILE_TOOL_REQUIRED_CAPABILITY[validated.toolName]
      const activeGrants = input.grants ?? rootGrants
      const effectiveVia = input.via ?? defaultVia
      if (!verifyMobileCapabilityGrantChain(activeGrants, effectiveVia, requiredCap)) {
        return {
          callId,
          sessionID: input.sessionID,
          toolName: validated.toolName,
          approved: false,
          capabilityUngranted: true,
          error: `E0618: Capability '${requiredCap}' is not granted via [${effectiveVia.join(" -> ")}]`,
          settledAtMs: nowMs
        } satisfies MobileClientMcpResolution
      }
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
    pruneSettled(nowMs)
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
    pruneSettled(nowMs)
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
    defaultPermissionMode: DEFAULT_MOBILE_SESSION_PERMISSION_MODE,
    requestToolEffect,
    settleReply,
    listPending,
    cancelSessionPending,
    pruneSettled,
    getSettled: (callId, nowMs = Date.now()) => {
      pruneSettled(nowMs)
      return settledHistory.get(callId)
    },
    settledCount: (nowMs = Date.now()) => {
      pruneSettled(nowMs)
      return settledHistory.size
    }
  }
}
