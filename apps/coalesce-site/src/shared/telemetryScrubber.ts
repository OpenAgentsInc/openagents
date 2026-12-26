import {
  admitMobileModelLoad,
  MHP_MIB,
  OPENAGENTS_CLOUD_API_V1_BASE,
  runDeterministicAndBioRedact,
  type PsionicExecutionTier
} from "@openagentsinc/coalesce"
import { Schema } from "effect"

/**
 * Exact 34-field `EXPORTED_FIELDS` telemetry allowlist (1:1 with `@openagentsinc/coalesce/server`
 * `telemetry.ts` — pure client-safe module with `0` `node:*` imports).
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

export const CanaryIdSchema = Schema.Literals([
  "email",
  "phone",
  "secret",
  "sqlBound",
  "echoing422"
])
export type CanaryId = typeof CanaryIdSchema.Type

export interface PlantedCanarySpec {
  readonly id: CanaryId
  readonly label: string
  readonly rawMarker: string
  readonly vector: string
}

export const PLANTED_CANARIES: ReadonlyArray<PlantedCanarySpec> = [
  {
    id: "email",
    label: "Email PII",
    rawMarker: "planted-address@example.test",
    vector: "Request body & prompt"
  },
  {
    id: "phone",
    label: "Phone PII",
    rawMarker: "+15555550142",
    vector: "SMS sender & key"
  },
  {
    id: "secret",
    label: "API key",
    rawMarker: "sk-live-canary99secretkey00000000",
    vector: "Authorization & prompt"
  },
  {
    id: "sqlBound",
    label: "SQL literal",
    rawMarker: "PlantedSqlBound",
    vector: "SQL query & bindings"
  },
  {
    id: "echoing422",
    label: "422 echoingProvider",
    rawMarker: "canary_echoed_422_prompt_secret",
    vector: "Upstream 422 JSON body"
  }
]

export const HardwareProfileSchema = Schema.Literals([
  "device_nominal",
  "thermal_throttled",
  "cloud_gateway"
])
export type HardwareProfile = typeof HardwareProfileSchema.Type

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
const PHONE_RE = /(?:\+|00)[1-9][0-9 ()-]{6,20}[0-9]/g
const BEARER_RE = /\bBearer\s+[^\s"',;)}\]]+/gi
const TOKEN_PREFIX_RE =
  /\b(?:pat|oat|pss1|whsec|ghp|gho|ghu|ghs|ghr|github_pat|oa_live|oa_staging|sk)[._-][A-Za-z0-9._~+/=-]{6,}/g
const UPSTREAM_ERROR_BODY_RE =
  /\b(Upstream(?:\s+HTTP)?\s+\d{3}|HTTP\s+\d{3}|status[=:\s]+\d{3})\s*[:\-–]\s*[\s\S]*$/i

function scrubFreeformClient(raw: string): string {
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

function scrubSqlClient(raw: string): string {
  return scrubFreeformClient(
    raw
      .trim()
      .replace(/'(?:''|\\'|[^'])*'/g, "?")
      .replace(/([=<>!]+|\bLIMIT|\bOFFSET|\(|,)\s*-?\d+(?:\.\d+)?\b/gi, "$1 ?")
  )
    .replace(/\s+/g, " ")
    .trim()
}

function scrubPathClient(raw: string): string {
  const qIdx = raw.indexOf("?")
  const cut = qIdx >= 0 ? raw.slice(0, qIdx) : raw
  return scrubFreeformClient(cut || "/")
}

function scrubKeyClient(raw: string): string {
  const parts = raw.split(":")
  if (parts.length <= 1) return "[REDACTED]"
  return `${parts[0]}:[REDACTED]`
}

export interface PsionicCanaryInspection {
  readonly profile: HardwareProfile
  readonly activeTier: PsionicExecutionTier
  readonly tierEndpoint: string
  readonly admissionVerdict: string
  readonly zealotRedactions: number
  readonly scrubbedPromptPreview: string
  readonly droppedFieldNames: ReadonlyArray<string>
  readonly exportedSpanJson: string
  readonly leakedCanaries: ReadonlyArray<string>
  readonly activeCanaries: ReadonlyArray<CanaryId>
}

export function evaluatePsionicAndCanaryInspection(params: {
  readonly profile: HardwareProfile
  readonly activeCanaries: ReadonlyArray<CanaryId>
}): PsionicCanaryInspection {
  const activeSet = new Set<CanaryId>(params.activeCanaries)

  const hw =
    params.profile === "device_nominal"
      ? {
          availableJetsamBytes: 2_048 * MHP_MIB,
          workingSetBytes: 1_536 * MHP_MIB,
          thermalState: 0,
          pairedHostReachable: true
        }
      : params.profile === "thermal_throttled"
        ? {
            availableJetsamBytes: 2_048 * MHP_MIB,
            workingSetBytes: 1_536 * MHP_MIB,
            thermalState: 2,
            pairedHostReachable: true
          }
        : {
            availableJetsamBytes: 256 * MHP_MIB,
            workingSetBytes: 256 * MHP_MIB,
            thermalState: 2,
            pairedHostReachable: false
          }

  const adm = admitMobileModelLoad({
    availableJetsamBytes: hw.availableJetsamBytes,
    workingSetBytes: hw.workingSetBytes,
    baseDirtyBytes: 32 * MHP_MIB,
    kvBytesPerToken: 16_384,
    requestedCtxTokens: 2_048,
    thermalState: hw.thermalState
  })

  const activeTier: PsionicExecutionTier =
    adm.verdict === "admitted"
      ? "LocalOnDevice"
      : hw.pairedHostReachable
        ? "PairedHost"
        : "OpenAgentsCloud"

  const tierEndpoint =
    activeTier === "LocalOnDevice"
      ? "FeZealotQ8 · on-device Metal/SIMD"
      : activeTier === "PairedHost"
        ? "wss://studio-mac.local:4301 (OA3E v3)"
        : OPENAGENTS_CLOUD_API_V1_BASE

  const promptParts: Array<string> = ["Triage invoice #1042 ($10.00 USD)"]
  if (activeSet.has("email")) promptParts.push("for planted-address@example.test")
  if (activeSet.has("phone")) promptParts.push("phone +15555550142")
  if (activeSet.has("secret")) promptParts.push("key sk-live-canary99secretkey00000000")
  const rawPrompt = promptParts.join(" ")

  const localRedact = runDeterministicAndBioRedact(rawPrompt)
  const fullScrubbedPrompt = scrubFreeformClient(localRedact.scrubbedText)

  const rawAttributes: Record<string, unknown> = {
    program: "coalesce-site",
    method: "POST",
    route: "/api/support/triage",
    path: activeSet.has("secret")
      ? "/api/support/triage?token=sk-live-canary99secretkey00000000"
      : "/api/support/triage",
    status: activeSet.has("echoing422") ? 422 : 200,
    dialect: "postgres",
    sql: activeSet.has("sqlBound")
      ? "SELECT id, credit_cents FROM accounts WHERE note = 'PlantedSqlBound' AND credit_cents >= 1000"
      : "SELECT id, credit_cents FROM accounts WHERE id = $1",
    key: activeSet.has("phone") ? "sms:+15555550142" : "rate:triage:guest",
    duration_ms: activeTier === "LocalOnDevice" ? 2 : activeTier === "PairedHost" ? 14 : 68,
    ...(activeSet.has("echoing422")
      ? {
          error:
            'Upstream HTTP 422: {"provider":"echoingProvider","echo":"canary_echoed_422_prompt_secret planted-address@example.test"}'
        }
      : {}),
    // Unallowed attributes that MUST be dropped unconditionally by the 34-field allowlist:
    prompt: rawPrompt,
    ...(activeSet.has("email") ? { user_email: "planted-address@example.test" } : {}),
    ...(activeSet.has("phone") ? { phone: "+15555550142" } : {}),
    ...(activeSet.has("secret")
      ? { authorization: "Bearer sk-live-canary99secretkey00000000" }
      : {}),
    ...(activeSet.has("sqlBound") ? { sql_bindings: ["PlantedSqlBound"] } : {})
  }

  const droppedFieldNames: Array<string> = []
  const sanitizedAttrs: Record<string, string | number | boolean> = {}

  for (const [k, v] of Object.entries(rawAttributes)) {
    if (!ALLOWED_SET.has(k)) {
      droppedFieldNames.push(k)
      continue
    }
    if (typeof v === "number" || typeof v === "boolean") {
      sanitizedAttrs[k] = v
      continue
    }
    if (typeof v === "string") {
      if (k === "sql") sanitizedAttrs[k] = scrubSqlClient(v)
      else if (k === "path" || k === "route") sanitizedAttrs[k] = scrubPathClient(v)
      else if (k === "key") sanitizedAttrs[k] = scrubKeyClient(v)
      else sanitizedAttrs[k] = scrubFreeformClient(v)
    }
  }

  const exportedSpan = {
    name: "psionic.triage",
    tier: undefined,
    status: activeSet.has("echoing422") ? "error" : "ok",
    attributes: sanitizedAttrs
  }
  // Remove undefined helper keys before serializing
  const cleanSpan = {
    name: exportedSpan.name,
    status: exportedSpan.status,
    attributes: exportedSpan.attributes
  }
  const exportedSpanJson = JSON.stringify(cleanSpan, null, 2)

  const leakedCanaries: Array<string> = []
  for (const spec of PLANTED_CANARIES) {
    if (exportedSpanJson.includes(spec.rawMarker)) {
      leakedCanaries.push(spec.rawMarker)
    }
  }

  return {
    profile: params.profile,
    activeTier,
    tierEndpoint,
    admissionVerdict: adm.verdict,
    zealotRedactions: localRedact.redactionCount,
    scrubbedPromptPreview: fullScrubbedPrompt,
    droppedFieldNames,
    exportedSpanJson,
    leakedCanaries,
    activeCanaries: params.activeCanaries
  }
}
