import { Schema } from "effect"
import {
  parseAndValidateAtif,
  redactAtifContentWithCount,
  scanAtifForSecrets,
  type ParsedAtifTrace
} from "./atif-traces.ts"
import type { AtifAction, AtifRecord, AtifStep, AtifStepRecord } from "./atif-v2-types.ts"
import { sha256Hex } from "./sha256.ts"

export const SHARED_SESSION_ENCRYPTION_ALGO = "AES-256-GCM" as const
export const SHARED_SESSION_AAD_TEXT = "oa-session-share-v1" as const
export const MAX_SHARED_SESSION_BYTES = 8 * 1024 * 1024 // 8 MiB
export const INLINE_SHARED_SESSION_MAX_BYTES = 256 * 1024 // 256 KiB inline in Convex doc
export const MIN_SHARE_TTL_SECONDS = 60 // 1 minute
export const MAX_SHARE_TTL_SECONDS = 365 * 24 * 60 * 60 // 365 days

const SHARE_ID_RE = /^shr_[A-Za-z0-9_-]{16,48}$/

export const isValidShareId = (raw: string): boolean => SHARE_ID_RE.test(raw.trim())

/**
 * Extracts a bare `shr_...` share ID from either a raw ID or a full `/s/<id>#<key>` URL,
 * stripping any URL fragment (`#<key>`) before returning so fragment keys never enter
 * revocation or lookup requests.
 */
export const extractShareIdFromSelector = (raw: string): string | null => {
  const withoutFragment = (raw.split("#")[0] ?? "").trim()
  if (withoutFragment.length === 0) return null
  const withoutQuery = (withoutFragment.split("?")[0] ?? "").trim().replace(/\/+$/, "")
  if (isValidShareId(withoutQuery)) return withoutQuery
  const slashIdx = withoutQuery.lastIndexOf("/s/")
  if (slashIdx >= 0) {
    const seg = withoutQuery.slice(slashIdx + 3).trim()
    if (isValidShareId(seg)) return seg
  }
  return null
}

export type ParseShareTtlResult =
  | { readonly ok: true; readonly ttlSeconds: number }
  | { readonly ok: false; readonly message: string }

export const parseShareTtlSeconds = (raw: string): ParseShareTtlResult => {
  const trimmed = raw.trim().toLowerCase()
  const match = /^(\d+(?:\.\d+)?)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|wk|wks|week|weeks)?$/.exec(
    trimmed
  )
  if (!match || !match[1]) {
    return {
      ok: false,
      message: `Invalid --ttl duration "${raw}". Expected e.g. 30m, 24h, 7d, or 30d.`
    }
  }
  const value = Number.parseFloat(match[1])
  if (!Number.isFinite(value) || value <= 0) {
    return { ok: false, message: `Invalid --ttl duration "${raw}": must be positive.` }
  }
  const unit = match[2] ?? "s"
  const multiplier = unit.startsWith("w")
    ? 7 * 86_400
    : unit.startsWith("d")
      ? 86_400
      : unit.startsWith("h")
        ? 3_600
        : unit.startsWith("m")
          ? 60
          : 1
  const seconds = Math.round(value * multiplier)
  if (seconds < MIN_SHARE_TTL_SECONDS || seconds > MAX_SHARE_TTL_SECONDS) {
    return {
      ok: false,
      message: `--ttl must be between 60s and 365d (got ${seconds}s).`
    }
  }
  return { ok: true, ttlSeconds: seconds }
}

// ---------------------------------------------------------------------------
// Wire & Snapshot Schemas
// ---------------------------------------------------------------------------

export const SharedSessionVisibility = Schema.Literals(["e2ee", "public"])
export type SharedSessionVisibility = typeof SharedSessionVisibility.Type

export interface SharedSessionDiffBlock {
  readonly filePath: string
  readonly patch: string
  readonly additions: number
  readonly deletions: number
}

export const SharedSessionDiffBlock: Schema.Codec<SharedSessionDiffBlock> = Schema.Struct({
  filePath: Schema.String,
  patch: Schema.String,
  additions: Schema.Number,
  deletions: Schema.Number
})

export interface SharedSessionToolBlock {
  readonly callId: string
  readonly toolName: string
  readonly summaryLabel?: string | undefined
  readonly argumentsJson: string
  readonly outputText?: string | undefined
  readonly isError: boolean
  readonly diff?: SharedSessionDiffBlock | undefined
}

export const SharedSessionToolBlock = Schema.Struct({
  callId: Schema.String,
  toolName: Schema.String,
  summaryLabel: Schema.optional(Schema.String),
  argumentsJson: Schema.String,
  outputText: Schema.optional(Schema.String),
  isError: Schema.Boolean,
  diff: Schema.optional(SharedSessionDiffBlock)
})

export interface SharedSessionStepView {
  readonly stepId: number
  readonly source: "system" | "user" | "agent"
  readonly timestamp?: string | undefined
  readonly modelName?: string | undefined
  readonly message: string
  readonly reasoning?: string | undefined
  readonly toolBlocks: ReadonlyArray<SharedSessionToolBlock>
  readonly costUsdMicros?: number | undefined
}

export const SharedSessionStepView = Schema.Struct({
  stepId: Schema.Number,
  source: Schema.Literals(["system", "user", "agent"]),
  timestamp: Schema.optional(Schema.String),
  modelName: Schema.optional(Schema.String),
  message: Schema.String,
  reasoning: Schema.optional(Schema.String),
  toolBlocks: Schema.Array(SharedSessionToolBlock),
  costUsdMicros: Schema.optional(Schema.Number)
})

export interface SharedSessionSnapshotV1 {
  readonly version: 1
  readonly schemaVersion: string
  readonly title: string
  readonly project: string
  readonly gitBranch?: string | undefined
  readonly modelNames: ReadonlyArray<string>
  readonly stepCount: number
  readonly turnCount: number
  readonly toolCallCount: number
  readonly promptTokens: number
  readonly completionTokens: number
  readonly costUsdMicros: number
  readonly startedAt?: string | undefined
  readonly endedAt?: string | undefined
  readonly steps: ReadonlyArray<SharedSessionStepView>
  readonly canonicalAtifJsonl: string
}

export const SharedSessionSnapshotV1 = Schema.Struct({
  version: Schema.Literal(1),
  schemaVersion: Schema.String,
  title: Schema.String,
  project: Schema.String,
  gitBranch: Schema.optional(Schema.String),
  modelNames: Schema.Array(Schema.String),
  stepCount: Schema.Number,
  turnCount: Schema.Number,
  toolCallCount: Schema.Number,
  promptTokens: Schema.Number,
  completionTokens: Schema.Number,
  costUsdMicros: Schema.Number,
  startedAt: Schema.optional(Schema.String),
  endedAt: Schema.optional(Schema.String),
  steps: Schema.Array(SharedSessionStepView),
  canonicalAtifJsonl: Schema.String
})

export interface SharedSessionPublicMeta {
  readonly title: string
  readonly project: string
  readonly stepCount: number
  readonly turnCount: number
  readonly modelNames: ReadonlyArray<string>
}

export const SharedSessionPublicMeta = Schema.Struct({
  title: Schema.String,
  project: Schema.String,
  stepCount: Schema.Number,
  turnCount: Schema.Number,
  modelNames: Schema.Array(Schema.String)
})

export interface CreateSharedSessionRequest {
  readonly visibility: SharedSessionVisibility
  readonly encryptionAlg?: string | undefined
  readonly ivBase64Url?: string | undefined
  readonly ciphertext?: string | undefined
  readonly plaintextSnapshot?: string | undefined
  readonly publicMeta?: SharedSessionPublicMeta | undefined
  readonly byteLength: number
  readonly ttlSeconds?: number | undefined
}

export const CreateSharedSessionRequest = Schema.Struct({
  visibility: SharedSessionVisibility,
  encryptionAlg: Schema.optional(Schema.String),
  ivBase64Url: Schema.optional(Schema.String),
  ciphertext: Schema.optional(Schema.String),
  plaintextSnapshot: Schema.optional(Schema.String),
  publicMeta: Schema.optional(SharedSessionPublicMeta),
  byteLength: Schema.Number,
  ttlSeconds: Schema.optional(Schema.Number)
})

export interface CreateSharedSessionResponse {
  readonly ok: true
  readonly shareId: string
  readonly revokeToken: string
  readonly visibility: SharedSessionVisibility
  readonly createdAtMs: number
  readonly expiresAtMs?: number | undefined
}

export const CreateSharedSessionResponse = Schema.Struct({
  ok: Schema.Literal(true),
  shareId: Schema.String,
  revokeToken: Schema.String,
  visibility: SharedSessionVisibility,
  createdAtMs: Schema.Number,
  expiresAtMs: Schema.optional(Schema.Number)
})

export interface GetSharedSessionResponse {
  readonly shareId: string
  readonly visibility: SharedSessionVisibility
  readonly encryptionAlg?: string | undefined
  readonly ivBase64Url?: string | undefined
  readonly ciphertext?: string | undefined
  readonly plaintextSnapshot?: string | undefined
  readonly publicMeta?: SharedSessionPublicMeta | undefined
  readonly byteLength: number
  readonly createdAtMs: number
  readonly expiresAtMs?: number | undefined
}

export const GetSharedSessionResponse = Schema.Struct({
  shareId: Schema.String,
  visibility: SharedSessionVisibility,
  encryptionAlg: Schema.optional(Schema.String),
  ivBase64Url: Schema.optional(Schema.String),
  ciphertext: Schema.optional(Schema.String),
  plaintextSnapshot: Schema.optional(Schema.String),
  publicMeta: Schema.optional(SharedSessionPublicMeta),
  byteLength: Schema.Number,
  createdAtMs: Schema.Number,
  expiresAtMs: Schema.optional(Schema.Number)
})

export interface RevokeSharedSessionResponse {
  readonly ok: true
  readonly shareId: string
  readonly revoked: true
}

export const RevokeSharedSessionResponse = Schema.Struct({
  ok: Schema.Literal(true),
  shareId: Schema.String,
  revoked: Schema.Literal(true)
})

// ---------------------------------------------------------------------------
// Portable Base64URL + WebCrypto AES-256-GCM Fragment-Key E2EE
// ---------------------------------------------------------------------------

const BASE64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"

const BASE64URL_LOOKUP: Uint8Array = (() => {
  const table = new Uint8Array(128).fill(255)
  for (let i = 0; i < BASE64URL_ALPHABET.length; i += 1) {
    table[BASE64URL_ALPHABET.charCodeAt(i)] = i
  }
  table["+".charCodeAt(0)] = 62
  table["/".charCodeAt(0)] = 63
  return table
})()

export const encodeBase64Url = (bytes: Uint8Array): string => {
  let out = ""
  let i = 0
  const len = bytes.length
  while (i + 2 < len) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!
    out +=
      BASE64URL_ALPHABET[(n >>> 18) & 63]! +
      BASE64URL_ALPHABET[(n >>> 12) & 63]! +
      BASE64URL_ALPHABET[(n >>> 6) & 63]! +
      BASE64URL_ALPHABET[n & 63]!
    i += 3
  }
  const rem = len - i
  if (rem === 1) {
    const n = bytes[i]! << 16
    out += BASE64URL_ALPHABET[(n >>> 18) & 63]! + BASE64URL_ALPHABET[(n >>> 12) & 63]!
  } else if (rem === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8)
    out +=
      BASE64URL_ALPHABET[(n >>> 18) & 63]! +
      BASE64URL_ALPHABET[(n >>> 12) & 63]! +
      BASE64URL_ALPHABET[(n >>> 6) & 63]!
  }
  return out
}

export const decodeBase64Url = (input: string): Uint8Array => {
  const clean = input.trim().replace(/=+$/, "")
  if (clean.length === 0) return new Uint8Array(0)
  if (clean.length % 4 === 1) {
    throw new Error("Invalid base64url length.")
  }
  const outLen = Math.floor((clean.length * 3) / 4)
  const out = new Uint8Array(outLen)
  let outIdx = 0
  let buffer = 0
  let bits = 0
  for (let i = 0; i < clean.length; i += 1) {
    const code = clean.charCodeAt(i)
    const val = code < 128 ? BASE64URL_LOOKUP[code]! : 255
    if (val === 255) {
      throw new Error("Invalid base64url character.")
    }
    buffer = (buffer << 6) | val
    bits += 6
    if (bits >= 8) {
      bits -= 8
      if (outIdx < outLen) {
        out[outIdx++] = (buffer >>> bits) & 0xff
      }
    }
  }
  return out
}

const utf8Encoder = new TextEncoder()
const utf8Decoder = new TextDecoder("utf-8", { fatal: true })

const toArrayBufferView = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy
}

export const generateShareFragmentKey = (): {
  readonly keyBytes: Uint8Array
  readonly fragmentKey: string
} => {
  const keyBytes = new Uint8Array(32)
  globalThis.crypto.getRandomValues(keyBytes)
  return {
    keyBytes,
    fragmentKey: encodeBase64Url(keyBytes)
  }
}

export const encryptSharedSessionSnapshot = async (
  snapshot: SharedSessionSnapshotV1,
  explicitKeyBytes?: Uint8Array | undefined
): Promise<{
  readonly fragmentKey: string
  readonly ivBase64Url: string
  readonly ciphertextBase64Url: string
  readonly byteLength: number
  readonly payloadSha256: string
}> => {
  const keyBytes = explicitKeyBytes ?? generateShareFragmentKey().keyBytes
  if (keyBytes.byteLength !== 32) {
    throw new Error("AES-256-GCM share key must be exactly 32 bytes.")
  }
  const iv = new Uint8Array(12)
  globalThis.crypto.getRandomValues(iv)

  const plaintextBytes = utf8Encoder.encode(JSON.stringify(snapshot))
  const aadBytes = utf8Encoder.encode(SHARED_SESSION_AAD_TEXT)
  const cryptoKey = await globalThis.crypto.subtle.importKey(
    "raw",
    toArrayBufferView(keyBytes),
    { name: "AES-GCM" },
    false,
    ["encrypt"]
  )
  const encryptedBuf = await globalThis.crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: toArrayBufferView(iv),
      additionalData: toArrayBufferView(aadBytes),
      tagLength: 128
    },
    cryptoKey,
    toArrayBufferView(plaintextBytes)
  )
  const ciphertextBytes = new Uint8Array(encryptedBuf)
  const ciphertextBase64Url = encodeBase64Url(ciphertextBytes)
  return {
    fragmentKey: encodeBase64Url(keyBytes),
    ivBase64Url: encodeBase64Url(iv),
    ciphertextBase64Url,
    byteLength: ciphertextBytes.byteLength,
    payloadSha256: sha256Hex(ciphertextBase64Url)
  }
}

export const decryptSharedSessionSnapshot = async (params: {
  readonly ciphertextBase64Url: string
  readonly ivBase64Url: string
  readonly fragmentKey: string
}): Promise<SharedSessionSnapshotV1> => {
  const keyBytes = decodeBase64Url(params.fragmentKey)
  if (keyBytes.byteLength !== 32) {
    throw new Error("Invalid decryption key length.")
  }
  const ivBytes = decodeBase64Url(params.ivBase64Url)
  if (ivBytes.byteLength !== 12) {
    throw new Error("Invalid initialization vector length.")
  }
  const cipherBytes = decodeBase64Url(params.ciphertextBase64Url)
  if (cipherBytes.byteLength < 17) {
    throw new Error("Invalid ciphertext payload.")
  }
  const aadBytes = utf8Encoder.encode(SHARED_SESSION_AAD_TEXT)
  const cryptoKey = await globalThis.crypto.subtle.importKey(
    "raw",
    toArrayBufferView(keyBytes),
    { name: "AES-GCM" },
    false,
    ["decrypt"]
  )
  const plainBuf = await globalThis.crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: toArrayBufferView(ivBytes),
      additionalData: toArrayBufferView(aadBytes),
      tagLength: 128
    },
    cryptoKey,
    toArrayBufferView(cipherBytes)
  )
  const jsonText = utf8Decoder.decode(new Uint8Array(plainBuf))
  return Schema.decodeUnknownSync(SharedSessionSnapshotV1)(JSON.parse(jsonText))
}

// ---------------------------------------------------------------------------
// Diff & Tool Extraction from Validated Scrubbed ATIF-v2.0
// ---------------------------------------------------------------------------

const buildSyntheticUnifiedPatch = (
  filePath: string,
  oldText: string,
  newText: string
): SharedSessionDiffBlock | undefined => {
  if (oldText === newText) return undefined
  const oldLines = oldText.length === 0 ? [] : oldText.replace(/\r\n/g, "\n").split("\n")
  const newLines = newText.length === 0 ? [] : newText.replace(/\r\n/g, "\n").split("\n")
  if (oldLines.length + newLines.length > 600) return undefined
  const header = [
    `--- a/${filePath}`,
    `+++ b/${filePath}`,
    `@@ -${oldLines.length > 0 ? 1 : 0},${oldLines.length} +${newLines.length > 0 ? 1 : 0},${newLines.length} @@`
  ]
  const body = [...oldLines.map((l) => `-${l}`), ...newLines.map((l) => `+${l}`)]
  return {
    filePath,
    patch: [...header, ...body].join("\n"),
    additions: newLines.length,
    deletions: oldLines.length
  }
}

const parseRawUnifiedDiff = (
  rawText: string,
  fallbackPath?: string | undefined
): SharedSessionDiffBlock | undefined => {
  if (!rawText.includes("@@ -")) return undefined
  const lines = rawText.replace(/\r\n/g, "\n").split("\n")
  let filePath = fallbackPath ?? ""
  let additions = 0
  let deletions = 0
  for (const line of lines) {
    if (line.startsWith("+++ b/")) {
      filePath = line.slice(6).trim()
    } else if (line.startsWith("+++ ") && !filePath) {
      filePath = line.slice(4).trim()
    } else if (line.startsWith("+") && !line.startsWith("+++")) {
      additions += 1
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      deletions += 1
    }
  }
  if (!filePath) filePath = "patch"
  return {
    filePath,
    patch: rawText,
    additions,
    deletions
  }
}

const extractDiffFromAction = (
  action: AtifAction,
  outputText: string | undefined
): SharedSessionDiffBlock | undefined => {
  const args =
    typeof action.arguments === "object" &&
    action.arguments !== null &&
    !Array.isArray(action.arguments)
      ? (action.arguments as Record<string, unknown>)
      : undefined
  const rawPath =
    (typeof args?.["file_path"] === "string" && args["file_path"]) ||
    (typeof args?.["filePath"] === "string" && args["filePath"]) ||
    (typeof args?.["path"] === "string" && args["path"]) ||
    (typeof args?.["Path"] === "string" && args["Path"]) ||
    undefined
  const cleanPath = rawPath ? rawPath.trim() : undefined

  if (args) {
    const oldStr =
      typeof args["old_string"] === "string"
        ? args["old_string"]
        : typeof args["oldString"] === "string"
          ? args["oldString"]
          : typeof args["Target"] === "string"
            ? args["Target"]
            : undefined
    const newStr =
      typeof args["new_string"] === "string"
        ? args["new_string"]
        : typeof args["newString"] === "string"
          ? args["newString"]
          : typeof args["Replacement"] === "string"
            ? args["Replacement"]
            : undefined
    if (cleanPath && oldStr !== undefined && newStr !== undefined) {
      const built = buildSyntheticUnifiedPatch(cleanPath, oldStr, newStr)
      if (built) return built
    }
    const patchArg =
      typeof args["patch"] === "string"
        ? args["patch"]
        : typeof args["diff"] === "string"
          ? args["diff"]
          : undefined
    if (patchArg) {
      const parsed = parseRawUnifiedDiff(patchArg, cleanPath)
      if (parsed) return parsed
    }
  }

  if (outputText) {
    const parsed = parseRawUnifiedDiff(outputText, cleanPath)
    if (parsed) return parsed
  }
  return undefined
}

const summarizeToolArguments = (action: AtifAction): string | undefined => {
  const args =
    typeof action.arguments === "object" &&
    action.arguments !== null &&
    !Array.isArray(action.arguments)
      ? (action.arguments as Record<string, unknown>)
      : undefined
  if (!args) return undefined
  const candidate =
    args["file_path"] ??
    args["filePath"] ??
    args["path"] ??
    args["Path"] ??
    args["command"] ??
    args["CommandLine"] ??
    args["pattern"] ??
    args["query"] ??
    args["url"]
  if (typeof candidate !== "string") return undefined
  const oneLine = candidate.replace(/\s+/g, " ").trim()
  if (oneLine.length === 0) return undefined
  return oneLine.length > 56 ? `${oneLine.slice(0, 55)}…` : oneLine
}

const convertAtifStepToView = (step: AtifStep, fallbackStepId: number): SharedSessionStepView => {
  const stepId =
    typeof step.step_id === "number" && Number.isFinite(step.step_id)
      ? Math.floor(step.step_id)
      : fallbackStepId
  const textParts: Array<string> = []
  const reasoningParts: Array<string> = []

  for (const part of step.content ?? []) {
    if (part.type === "text" || (part.type === undefined && typeof part.text === "string")) {
      if (typeof part.text === "string" && part.text.length > 0) textParts.push(part.text)
    } else if (part.type === "reasoning" || part.reasoning !== undefined) {
      if (typeof part.reasoning?.text === "string" && part.reasoning.text.length > 0) {
        reasoningParts.push(part.reasoning.text)
      }
    } else if (part.type === "data" && part.data !== undefined) {
      textParts.push(JSON.stringify(part.data, null, 2))
    }
  }
  if (textParts.length === 0 && step.compaction?.summary) {
    textParts.push(step.compaction.summary)
  }

  const toolBlocks: Array<SharedSessionToolBlock> = []
  for (const act of step.actions ?? []) {
    if (act.type === "internal") continue
    const toolName = (act.name ?? "tool").trim() || "tool"
    const callId = (act.action_id ?? `call_${stepId}_${toolBlocks.length + 1}`).trim()
    const argumentsJson =
      act.arguments === undefined ? "{}" : JSON.stringify(act.arguments, null, 2)
    const isError = act.errored === true || act.error !== undefined
    const outLines = (act.output ?? [])
      .map((o) => (o.type === "text" || o.text !== undefined ? (o.text ?? "") : JSON.stringify(o)))
      .filter((s) => s.length > 0)
    const outputText =
      outLines.length > 0
        ? outLines.join("\n")
        : act.error?.message
          ? act.error.message
          : undefined
    const diff = extractDiffFromAction(act, outputText)
    const summaryLabel = summarizeToolArguments(act)
    toolBlocks.push({
      callId,
      toolName,
      ...(summaryLabel !== undefined ? { summaryLabel } : {}),
      argumentsJson,
      ...(outputText !== undefined ? { outputText } : {}),
      isError,
      ...(diff !== undefined ? { diff } : {})
    })
  }

  const timestamp = step.start_time ?? step.end_time
  const modelName = step.model?.name?.trim() || undefined
  const costUsdMicros =
    typeof step.metrics?.cost_usd === "number" && Number.isFinite(step.metrics.cost_usd)
      ? Math.round(step.metrics.cost_usd * 1_000_000)
      : undefined

  return {
    stepId,
    source: step.source,
    ...(timestamp ? { timestamp } : {}),
    ...(modelName ? { modelName } : {}),
    message: textParts.join("\n"),
    ...(reasoningParts.length > 0 ? { reasoning: reasoningParts.join("\n") } : {}),
    toolBlocks,
    ...(costUsdMicros !== undefined ? { costUsdMicros } : {})
  }
}

export const buildSharedSessionSnapshotFromParsedAtif = (
  parsed: ParsedAtifTrace
): SharedSessionSnapshotV1 => {
  const rootStepRecords = parsed.records.filter(
    (rec: AtifRecord): rec is AtifStepRecord =>
      rec.type === "step" && rec.trajectory_id === parsed.trajectoryId
  )
  const chosenRecords =
    rootStepRecords.length > 0
      ? rootStepRecords
      : parsed.records.filter((rec: AtifRecord): rec is AtifStepRecord => rec.type === "step")

  const steps: ReadonlyArray<SharedSessionStepView> =
    chosenRecords.length > 0
      ? chosenRecords.map((rec, idx) => convertAtifStepToView(rec.step, idx + 1))
      : parsed.steps.map((s) => ({
          stepId: s.stepId,
          source: s.source,
          ...(s.timestamp ? { timestamp: s.timestamp } : {}),
          ...(s.modelName ? { modelName: s.modelName } : {}),
          message: s.message,
          ...(s.reasoningPreview ? { reasoning: s.reasoningPreview } : {}),
          toolBlocks: s.toolCalls.map((tc) => {
            const obs = s.observations.find((o) => o.sourceCallId === tc.toolCallId)
            return {
              callId: tc.toolCallId,
              toolName: tc.functionName,
              argumentsJson: tc.argumentsPreview,
              ...(obs?.contentPreview ? { outputText: obs.contentPreview } : {}),
              isError: obs?.isError === true
            }
          }),
          ...(s.costUsdMicros !== undefined ? { costUsdMicros: s.costUsdMicros } : {})
        }))

  return {
    version: 1,
    schemaVersion: parsed.schemaVersion,
    title: parsed.title,
    project: parsed.project,
    ...(parsed.gitBranch ? { gitBranch: parsed.gitBranch } : {}),
    modelNames: [...parsed.modelNames],
    stepCount: parsed.stepCount,
    turnCount: parsed.turnCount,
    toolCallCount: parsed.toolCallCount,
    promptTokens: parsed.promptTokens,
    completionTokens: parsed.completionTokens,
    costUsdMicros: parsed.costUsdMicros,
    ...(parsed.startedAt ? { startedAt: parsed.startedAt } : {}),
    ...(parsed.endedAt ? { endedAt: parsed.endedAt } : {}),
    steps,
    canonicalAtifJsonl: parsed.canonicalAtifJsonl
  }
}

export type PrepareScrubbedSessionShareResult =
  | {
      readonly ok: true
      readonly snapshot: SharedSessionSnapshotV1
      readonly redactionCount: number
    }
  | {
      readonly ok: false
      readonly code: "secrets_detected" | "unredactable_secret" | "invalid_atif" | "payload_too_large"
      readonly redactionCount: number
      readonly rule?: string | undefined
      readonly line?: number | undefined
      readonly message: string
    }

/**
 * Mandatory fail-closed pre-upload secret scrubbing & validation pipeline:
 *  1. Runs `redactAtifContentWithCount` + `scanAtifForSecrets` on raw ATIF input.
 *  2. Refuses upload if any secret matched and `allowRedacted !== true`.
 *  3. Runs `scanAtifForSecrets` again after redaction, refusing upload unconditionally
 *     if any unredactable credential pattern remains.
 *  4. Validates canonical `ATIF-v2.0` and re-verifies the assembled `SharedSessionSnapshotV1`.
 */
export const prepareScrubbedSessionShareFromAtif = (params: {
  readonly rawAtifJsonl: string
  readonly allowRedacted?: boolean | undefined
  readonly preRedactionCount?: number | undefined
  readonly title?: string | undefined
  readonly project?: string | undefined
}): PrepareScrubbedSessionShareResult => {
  const rawScan = scanAtifForSecrets(params.rawAtifJsonl)
  const redacted = redactAtifContentWithCount(params.rawAtifJsonl)
  const totalRedactions = (params.preRedactionCount ?? 0) + redacted.count
  const hadSecretMatch = totalRedactions > 0 || !rawScan.ok

  if (hadSecretMatch && params.allowRedacted !== true) {
    const ruleDetail = !rawScan.ok ? ` (${rawScan.rule} on line ${rawScan.line})` : ""
    return {
      ok: false,
      code: "secrets_detected",
      redactionCount: Math.max(1, totalRedactions),
      ...(!rawScan.ok ? { rule: rawScan.rule, line: rawScan.line } : {}),
      message: `Refusing to share session: detected ${Math.max(1, totalRedactions)} secret(s)${ruleDetail}. Re-run with --allow-redacted to upload a scrubbed trace.`
    }
  }

  const postScan = scanAtifForSecrets(redacted.text)
  if (!postScan.ok) {
    return {
      ok: false,
      code: "unredactable_secret",
      redactionCount: totalRedactions,
      rule: postScan.rule,
      line: postScan.line,
      message: `Refusing to share session: unredacted credential (${postScan.rule}) remained on line ${postScan.line} after scrubbing.`
    }
  }

  const validated = parseAndValidateAtif(redacted.text, {
    source: "openagents",
    title: params.title,
    project: params.project,
    skipSecretScan: false,
    maxBytes: MAX_SHARED_SESSION_BYTES
  })
  if (!validated.ok) {
    return {
      ok: false,
      code: validated.status === 413 ? "payload_too_large" : "invalid_atif",
      redactionCount: totalRedactions,
      ...(validated.rule ? { rule: validated.rule } : {}),
      message: validated.message
    }
  }

  const snapshot = buildSharedSessionSnapshotFromParsedAtif(validated.parsed)
  const snapshotJson = JSON.stringify(snapshot)
  if (utf8Encoder.encode(snapshotJson).byteLength > MAX_SHARED_SESSION_BYTES) {
    return {
      ok: false,
      code: "payload_too_large",
      redactionCount: totalRedactions,
      message: `Shared session snapshot exceeds maximum ${MAX_SHARED_SESSION_BYTES} byte limit.`
    }
  }
  const finalScan = scanAtifForSecrets(snapshotJson)
  if (!finalScan.ok) {
    return {
      ok: false,
      code: "unredactable_secret",
      redactionCount: totalRedactions,
      rule: finalScan.rule,
      line: finalScan.line,
      message: `Refusing to share session: unredacted credential (${finalScan.rule}) detected in assembled snapshot.`
    }
  }

  return {
    ok: true,
    snapshot,
    redactionCount: totalRedactions
  }
}
