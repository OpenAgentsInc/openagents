import { Schema } from "effect"

/**
 * Exact 34-field `EXPORTED_FIELDS` telemetry allowlist (1:1 with `@openagentsinc/effuse/server`
 * `telemetry.ts` — pure client-safe module with `0` `node:*` and `0` Coalesce imports).
 */
export const EXPORTED_FIELDS_34 = [
  "action",
  "asset",
  "attachments",
  "attempt",
  "batch",
  "callback",
  "channel",
  "channels",
  "dialect",
  "duration_ms",
  "error",
  "event",
  "exit_code",
  "id",
  "job",
  "key",
  "location",
  "mailable",
  "mailer",
  "method",
  "path",
  "program",
  "queue",
  "reason",
  "route",
  "sender",
  "socket",
  "socket_id",
  "spans",
  "sql",
  "stack",
  "status",
  "step",
  "store"
] as const

const ALLOWED_SET: ReadonlySet<string> = new Set<string>(EXPORTED_FIELDS_34)

export const AiSafetyScenarioSchema = Schema.Literals([
  "finish_length",
  "approval_reauth",
  "echoing_422"
])
export type AiSafetyScenario = typeof AiSafetyScenarioSchema.Type

export const ActorRoleStateSchema = Schema.Literals(["owner_valid", "revoked_mid_wait"])
export type ActorRoleState = typeof ActorRoleStateSchema.Type

export interface PlantedCanary15Spec {
  readonly index: number
  readonly id: string
  readonly vector: string
  readonly rawMarker: string
  readonly attrKey: string
  readonly sampleValue: string
}

/**
 * Exact 15 planted PII/secret canaries from `packages/effuse/docs/tracing.md`.
 */
export const PLANTED_CANARIES_15: ReadonlyArray<PlantedCanary15Spec> = [
  {
    index: 1,
    id: "c01",
    vector: "HTTP Authorization",
    rawMarker: "oat_canary_01_secret_pat",
    attrKey: "authorization",
    sampleValue: "Bearer oat_canary_01_secret_pat"
  },
  {
    index: 2,
    id: "c02",
    vector: "Session Cookie",
    rawMarker: "canary_02_session_cookie",
    attrKey: "cookie",
    sampleValue: "effuse_session=canary_02_session_cookie"
  },
  {
    index: 3,
    id: "c03",
    vector: "Request JSON body",
    rawMarker: "canary03@example.com",
    attrKey: "email",
    sampleValue: "canary03@example.com"
  },
  {
    index: 4,
    id: "c04",
    vector: "URL query signature",
    rawMarker: "canary_04_sig",
    attrKey: "path",
    sampleValue: "/invoices/download?signature=canary_04_sig"
  },
  {
    index: 5,
    id: "c05",
    vector: "Bound SQL params",
    rawMarker: "canary05@example.com",
    attrKey: "sql_bindings",
    sampleValue: "canary05@example.com"
  },
  {
    index: 6,
    id: "c06",
    vector: "Redis payload",
    rawMarker: "canary_06_redis_payload",
    attrKey: "redis_args",
    sampleValue: "SET session:1 canary_06_redis_payload"
  },
  {
    index: 7,
    id: "c07",
    vector: "Mail recipient & body",
    rawMarker: "canary07@example.com",
    attrKey: "mail_to",
    sampleValue: "canary07@example.com"
  },
  {
    index: 8,
    id: "c08",
    vector: "Notification OTP",
    rawMarker: "canary_08_otp",
    attrKey: "notification_payload",
    sampleValue: "canary_08_otp"
  },
  {
    index: 9,
    id: "c09",
    vector: "Queue job payload",
    rawMarker: "canary09@example.com",
    attrKey: "job_payload",
    sampleValue: "canary09@example.com"
  },
  {
    index: 10,
    id: "c10",
    vector: "Workflow token note",
    rawMarker: "canary_10_approval_note",
    attrKey: "workflow_token_payload",
    sampleValue: "canary_10_approval_note"
  },
  {
    index: 11,
    id: "c11",
    vector: "Broadcast channel_data",
    rawMarker: "canary_11_presence_spoof",
    attrKey: "channel_data",
    sampleValue: "canary_11_presence_spoof"
  },
  {
    index: 12,
    id: "c12",
    vector: "Agent prompt SSN",
    rawMarker: "canary-12-000-11-2222",
    attrKey: "prompt",
    sampleValue: "Summarize SSN canary-12-000-11-2222"
  },
  {
    index: 13,
    id: "c13",
    vector: "Upstream 422 echo",
    rawMarker: "canary_13_echoed_prompt",
    attrKey: "error",
    sampleValue: 'Upstream HTTP 422: {"provider":"echoingProvider","error":"Invalid input: canary_13_echoed_prompt"}'
  },
  {
    index: 14,
    id: "c14",
    vector: "Presigned S3 URL",
    rawMarker: "canary_14_s3_sig",
    attrKey: "location",
    sampleValue: "https://storage.effuse.local/exports/inv.pdf?X-Amz-Signature=canary_14_s3_sig"
  },
  {
    index: 15,
    id: "c15",
    vector: "Exception frame email",
    rawMarker: "canary15@example.com",
    attrKey: "stack",
    sampleValue: "Error: Auth failed for canary15@example.com at verifySession"
  }
]

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
const PHONE_RE = /(?:\+|00)[1-9][0-9 ()-]{6,20}[0-9]/g
const BEARER_RE = /\bBearer\s+[^\s"',;)}\]]+/gi
const TOKEN_PREFIX_RE =
  /\b(?:pat|oat|pss1|whsec|ghp|gho|ghu|ghs|ghr|github_pat|oa_live|oa_staging|sk)[._-][A-Za-z0-9._~+/=-]{6,}/g
const UPSTREAM_ERROR_BODY_RE =
  /\b(Upstream(?:\s+HTTP)?\s+\d{3}|HTTP\s+\d{3}|status[=:\s]+\d{3})\s*[:\-–]\s*[\s\S]*$/i

function scrubFreeform(raw: string): string {
  const upstreamMatch = UPSTREAM_ERROR_BODY_RE.exec(raw)
  if (upstreamMatch !== null && upstreamMatch[1] !== undefined) {
    return `${upstreamMatch[1]}: [REDACTED_UPSTREAM_BODY]`
  }
  return raw
    .replace(BEARER_RE, "Bearer [REDACTED]")
    .replace(TOKEN_PREFIX_RE, "[REDACTED_TOKEN]")
    .replace(EMAIL_RE, "[REDACTED_EMAIL]")
    .replace(PHONE_RE, "[REDACTED_PHONE]")
}

function scrubSql(raw: string): string {
  return scrubFreeform(
    raw
      .trim()
      .replace(/'(?:''|\\'|[^'])*'/g, "?")
      .replace(/([=<>!]+|\bLIMIT|\bOFFSET|\(|,)\s*-?\d+(?:\.\d+)?\b/gi, "$1 ?")
  )
    .replace(/\s+/g, " ")
    .trim()
}

function scrubPathOrLocation(raw: string): string {
  const qIdx = raw.indexOf("?")
  const cut = qIdx >= 0 ? raw.slice(0, qIdx) : raw
  return scrubFreeform(cut || "/")
}

function scrubKey(raw: string): string {
  const parts = raw.split(":")
  if (parts.length <= 1) return "[REDACTED]"
  return `${parts[0]}:[REDACTED]`
}

export interface AiTelemetryInspection {
  readonly scenario: AiSafetyScenario
  readonly actorRole: ActorRoleState
  readonly providerGateway: string
  readonly agentHeadline: string
  readonly agentVerdict: string
  readonly agentVerdictTone: "ok" | "warn" | "alert"
  readonly toolsExecuted: number
  readonly orphanedToolCallIds: number
  readonly injectedCanaryCount: number
  readonly droppedFieldCount: number
  readonly droppedFieldSample: ReadonlyArray<string>
  readonly exportedSpanJson: string
  readonly leakedCanaries: ReadonlyArray<string>
}

export function evaluateEffuseAiAndTelemetry(params: {
  readonly scenario: AiSafetyScenario
  readonly actorRole: ActorRoleState
  readonly injectAll15Canaries: boolean
}): AiTelemetryInspection {
  const gateway = "https://openagents.com/api/v1 (EffuseAiProvider)"

  let agentHeadline = ""
  let agentVerdict = ""
  let agentVerdictTone: "ok" | "warn" | "alert" = "ok"
  let toolsExecuted = 0
  const orphanedToolCallIds = 0

  if (params.scenario === "finish_length") {
    agentHeadline = 'FinishReason::Length -> partial {"invoiceId":"inv_09" dropped'
    agentVerdict =
      'Dropped cut-off tool call (ToolInputError: "truncated_by_length") · 0 tools run · 0 orphaned tool_call_id'
    agentVerdictTone = "ok"
    toolsExecuted = 0
  } else if (params.scenario === "approval_reauth") {
    if (params.actorRole === "owner_valid") {
      agentHeadline = "Approval != Authorization -> Policy.authorize passed twice"
      agentVerdict =
        "Authorized before minting wftok_tool_01 (0 idle fibers) and re-authorized live actor on resume -> refunded $20.00"
      agentVerdictTone = "ok"
      toolsExecuted = 1
    } else {
      agentHeadline = "Approval != Authorization -> revoked role blocked on resume"
      agentVerdict =
        "Human clicked Approve, but live Policy.authorize rejected revoked role (403 Forbidden) -> 0 tools executed"
      agentVerdictTone = "warn"
      toolsExecuted = 0
    }
  } else {
    agentHeadline = "Upstream echoingProvider HTTP 422 -> echoed prompt scrubbed"
    agentVerdict =
      "Provider echoed rejected prompt inside 422 JSON; Telemetry scrubbed body before OTel export"
    agentVerdictTone = "ok"
    toolsExecuted = 0
  }

  const activeCanaries = params.injectAll15Canaries
    ? PLANTED_CANARIES_15
    : PLANTED_CANARIES_15.filter((c) => [1, 3, 4, 5, 12, 13, 15].includes(c.index))

  const rawAttributes: Record<string, string | number | boolean> = {
    program: "effuse-site",
    method: "POST",
    route: "/api/support/refund",
    path: "/invoices/download?signature=canary_04_sig",
    location: "https://storage.effuse.local/exports/inv.pdf?X-Amz-Signature=canary_14_s3_sig",
    status:
      params.scenario === "echoing_422"
        ? 422
        : params.scenario === "approval_reauth" && params.actorRole === "revoked_mid_wait"
          ? 403
          : 200,
    dialect: "postgres",
    sql: "SELECT id, status FROM credit_invoices WHERE owner_email = 'canary05@example.com' AND cents >= 2000",
    key: "rate:refund:canary03@example.com",
    step: params.scenario,
    reason:
      params.scenario === "finish_length"
        ? "truncated_by_length"
        : params.scenario === "approval_reauth"
          ? params.actorRole === "owner_valid"
            ? "reauthorized_on_resume"
            : "denied_revoked_actor"
          : "upstream_422",
    duration_ms: params.scenario === "approval_reauth" ? 11 : 18
  }

  for (const canary of activeCanaries) {
    if (canary.attrKey === "path" || canary.attrKey === "location") {
      rawAttributes[canary.attrKey] = canary.sampleValue
    } else if (canary.attrKey === "error") {
      if (params.scenario === "echoing_422" || params.injectAll15Canaries) {
        rawAttributes["error"] = canary.sampleValue
      }
    } else if (canary.attrKey === "stack") {
      rawAttributes["stack"] = canary.sampleValue
    } else {
      rawAttributes[canary.attrKey] = canary.sampleValue
    }
  }

  const droppedFields: Array<string> = []
  const sanitizedAttrs: Record<string, string | number | boolean> = {}

  for (const [k, v] of Object.entries(rawAttributes)) {
    if (!ALLOWED_SET.has(k)) {
      droppedFields.push(k)
      continue
    }
    if (typeof v === "number" || typeof v === "boolean") {
      sanitizedAttrs[k] = v
      continue
    }
    if (k === "sql") sanitizedAttrs[k] = scrubSql(v)
    else if (k === "path" || k === "route" || k === "location") {
      sanitizedAttrs[k] = scrubPathOrLocation(v)
    } else if (k === "key") sanitizedAttrs[k] = scrubKey(v)
    else sanitizedAttrs[k] = scrubFreeform(v)
  }

  const spanPayload = {
    name: "effuse.ai.agent_step",
    allowlistFields: EXPORTED_FIELDS_34.length,
    attributes: sanitizedAttrs
  }
  const exportedSpanJson = JSON.stringify(spanPayload, null, 2)

  const leakedCanaries: Array<string> = []
  for (const canary of PLANTED_CANARIES_15) {
    if (exportedSpanJson.includes(canary.rawMarker)) {
      leakedCanaries.push(canary.rawMarker)
    }
  }

  return {
    scenario: params.scenario,
    actorRole: params.actorRole,
    providerGateway: gateway,
    agentHeadline,
    agentVerdict,
    agentVerdictTone,
    toolsExecuted,
    orphanedToolCallIds,
    injectedCanaryCount: activeCanaries.length,
    droppedFieldCount: droppedFields.length,
    droppedFieldSample: droppedFields.slice(0, 6),
    exportedSpanJson,
    leakedCanaries
  }
}
