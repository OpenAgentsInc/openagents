// Firm reason: 1 (Focused VaultCryptoV2 Cloud KMS / Team CMEK envelope encryption and team ACL helpers for TraceArchiveStore #14512, #14513).
import { Data, Effect } from "effect"
import {
  computeSha256Hex,
  MAX_ATIF_CHUNK_BYTES,
  MAX_ATIF_CHUNKS,
  MAX_ATIF_TRACE_BYTES,
  parseAndValidateAtif,
  type AtifTraceSource,
  type AtifTraceStepSummary,
  type AtifTraceSummary
} from "@openagentsinc/shared/atif-traces.ts"
import {
  canListConversationInScope,
  conversationPermission,
  normalizeConversationMembers,
  type ConversationAccess,
  type ConversationTeamRole
} from "@openagentsinc/shared/conversation-access.ts"
import type { ConvexAdminError } from "./ConvexAdminClient.ts"
import type { EncryptionKeyServiceApi } from "./crypto/EncryptionKeyService.ts"
import { isVaultCryptoV2Envelope, type VaultCryptoError } from "./crypto/VaultCryptoV2.ts"

export class TraceArchiveStoreError extends Data.TaggedError("TraceArchiveStoreError")<{
  readonly status: number
  readonly code: string
  readonly message: string
  readonly rule?: string | undefined
  readonly cause?: unknown
}> {
  constructor(
    message: string,
    status = 500,
    code = "trace_archive_error",
    opts?: { readonly rule?: string | undefined; readonly cause?: unknown }
  ) {
    super({
      message,
      status,
      code,
      ...(opts?.rule !== undefined ? { rule: opts.rule } : {}),
      ...(opts?.cause !== undefined ? { cause: opts.cause } : {})
    })
  }
}

export interface TraceArchiveStoreOptions {
  readonly encryptionService?: EncryptionKeyServiceApi | null | undefined
  readonly encryptAtRest?: boolean | undefined
  readonly resolveTeamRole?:
    | ((accountId: string, teamId: string) => ConversationTeamRole | null)
    | undefined
}

export const mapTraceCryptoError = (err: VaultCryptoError): TraceArchiveStoreError =>
  new TraceArchiveStoreError(err.message, err.status, err.reason, { cause: err })

export const encryptTraceField = (
  encryptionService: EncryptionKeyServiceApi | null | undefined,
  encryptAtRest: boolean | undefined,
  accountId: string,
  traceId: string,
  subPurpose: "raw_atif" | "title" | "cwd",
  plaintext: string,
  teamId?: string | undefined
): Effect.Effect<{ readonly encrypted: boolean; readonly value: string }, TraceArchiveStoreError> => {
  if (!encryptionService || plaintext.length === 0 || isVaultCryptoV2Envelope(plaintext)) {
    return Effect.succeed({ encrypted: false, value: plaintext })
  }
  const cleanTeam = teamId?.trim() || undefined
  return encryptionService
    .encryptRecordString({
      tableName: "atifTraces",
      tenantScope: cleanTeam ? "team" : "account",
      tenantId: cleanTeam ?? accountId,
      recordId: traceId,
      plaintext,
      subPurpose,
      ...(cleanTeam ? { teamId: cleanTeam } : {}),
      ...(encryptAtRest !== undefined ? { forceEncrypt: encryptAtRest } : {})
    })
    .pipe(
      Effect.map((res) => ({ encrypted: res.encrypted, value: res.value })),
      Effect.mapError(mapTraceCryptoError)
    )
}

export const decryptTraceField = (
  encryptionService: EncryptionKeyServiceApi | null | undefined,
  accountId: string,
  traceId: string,
  subPurpose: "raw_atif" | "title" | "cwd",
  stored: string,
  teamId?: string | undefined
): Effect.Effect<string, TraceArchiveStoreError> => {
  if (!isVaultCryptoV2Envelope(stored)) {
    return Effect.succeed(stored)
  }
  if (!encryptionService) {
    return Effect.fail(
      new TraceArchiveStoreError(
        "Encrypted ATIF trace payload requires EncryptionKeyService.",
        503,
        "kms_unconfigured"
      )
    )
  }
  const cleanTeam = teamId?.trim() || undefined
  return encryptionService
    .decryptRecordString({
      tableName: "atifTraces",
      tenantScope: cleanTeam ? "team" : "account",
      tenantId: cleanTeam ?? accountId,
      recordId: traceId,
      stored,
      subPurpose,
      ...(cleanTeam ? { teamId: cleanTeam } : {})
    })
    .pipe(Effect.mapError(mapTraceCryptoError))
}

export const decryptTraceSummaryFields = (
  encryptionService: EncryptionKeyServiceApi | null | undefined,
  summary: AtifTraceSummary
): Effect.Effect<AtifTraceSummary, TraceArchiveStoreError> =>
  Effect.gen(function*() {
    if (!isVaultCryptoV2Envelope(summary.title) && !isVaultCryptoV2Envelope(summary.cwd)) {
      return summary
    }
    const title = yield* decryptTraceField(
      encryptionService,
      summary.accountId,
      summary.id,
      "title",
      summary.title,
      summary.teamId
    )
    const cwd =
      summary.cwd !== undefined
        ? yield* decryptTraceField(
            encryptionService,
            summary.accountId,
            summary.id,
            "cwd",
            summary.cwd,
            summary.teamId
          )
        : undefined
    return {
      ...summary,
      title,
      ...(cwd !== undefined ? { cwd } : {})
    }
  })

export const normalizeTraceAcl = (params: {
  readonly teamId?: string | undefined
  readonly access?: ConversationAccess | undefined
  readonly memberAccountIds?: ReadonlyArray<string> | undefined
  readonly ownerAccountId: string
}): {
  readonly access?: ConversationAccess | undefined
  readonly memberAccountIds?: ReadonlyArray<string> | undefined
} => {
  const cleanTeam = (params.teamId ?? "").trim()
  if (cleanTeam.length === 0) {
    return params.access !== undefined ? { access: "private" } : {}
  }
  const access: ConversationAccess = params.access ?? "team"
  return {
    access,
    memberAccountIds: normalizeConversationMembers(
      access,
      params.memberAccountIds,
      params.ownerAccountId
    )
  }
}

export const checkMemoryTracePermission = (
  summary: AtifTraceSummary,
  callerAccountId: string,
  requireWrite: boolean,
  options?: TraceArchiveStoreOptions | undefined
): boolean => {
  const cleanTeam = (summary.teamId ?? "").trim()
  const role: ConversationTeamRole | null =
    cleanTeam.length === 0
      ? null
      : options?.resolveTeamRole
        ? options.resolveTeamRole(callerAccountId, cleanTeam)
        : "member"
  const perm = conversationPermission(
    {
      accountId: summary.accountId,
      teamId: cleanTeam,
      access: summary.access,
      memberAccountIds: summary.memberAccountIds
    },
    callerAccountId,
    role
  )
  return requireWrite ? perm.canWrite : perm.canRead
}

export const canListMemoryTrace = (
  summary: AtifTraceSummary,
  callerAccountId: string,
  options?: TraceArchiveStoreOptions | undefined
): boolean => {
  const cleanTeam = (summary.teamId ?? "").trim()
  const role: ConversationTeamRole | null =
    cleanTeam.length === 0
      ? null
      : options?.resolveTeamRole
        ? options.resolveTeamRole(callerAccountId, cleanTeam)
        : "member"
  return canListConversationInScope(
    {
      accountId: summary.accountId,
      teamId: cleanTeam,
      access: summary.access,
      memberAccountIds: summary.memberAccountIds
    },
    callerAccountId,
    role
  )
}

export interface TraceListFilterShape {
  readonly source?: AtifTraceSource | undefined
  readonly project?: string | undefined
  readonly teamId?: string | undefined
  readonly model?: string | undefined
  readonly tool?: string | undefined
  readonly tag?: string | undefined
  readonly hasErrors?: boolean | undefined
  readonly sinceMs?: number | undefined
  readonly untilMs?: number | undefined
  readonly limit?: number | undefined
}

export const matchesTraceListFilter = (
  trace: AtifTraceSummary,
  filter?: TraceListFilterShape
): boolean => {
  if (!filter) return true
  if (filter.source && trace.sourceHarness !== filter.source) return false
  if (filter.teamId && filter.teamId.trim().length > 0 && trace.teamId !== filter.teamId.trim()) {
    return false
  }
  if (filter.project && filter.project.trim().length > 0) {
    const p = filter.project.trim().toLowerCase()
    if (!trace.project.toLowerCase().includes(p)) return false
  }
  if (filter.model && filter.model.trim().length > 0) {
    const m = filter.model.trim().toLowerCase()
    if (!trace.modelNames.some((x) => x.toLowerCase().includes(m))) return false
  }
  if (filter.tool && filter.tool.trim().length > 0) {
    const t = filter.tool.trim().toLowerCase()
    if (!trace.toolNames.some((x) => x.toLowerCase().includes(t))) return false
  }
  if (filter.tag && filter.tag.trim().length > 0) {
    const tg = filter.tag.trim().toLowerCase()
    if (!trace.tags.includes(tg)) return false
  }
  if (filter.hasErrors === true && trace.failedToolCallCount === 0) return false
  if (filter.hasErrors === false && trace.failedToolCallCount > 0) return false
  if (filter.sinceMs !== undefined && trace.uploadedMs < filter.sinceMs) return false
  if (filter.untilMs !== undefined && trace.uploadedMs > filter.untilMs) return false
  return true
}

export const mapTraceConvexError = (err: ConvexAdminError): TraceArchiveStoreError => {
  const data = err.errorData
  if (data !== null && typeof data === "object") {
    const rec = data as Record<string, unknown>
    const tag = typeof rec["_tag"] === "string" ? rec["_tag"] : ""
    if (tag === "TraceNotFoundError" || tag === "TraceUploadNotFoundError") {
      return new TraceArchiveStoreError(err.message, 404, "not_found")
    }
    if (tag === "InvalidTraceInputError") {
      const code = typeof rec["code"] === "string" ? rec["code"] : "invalid_input"
      const reason = typeof rec["reason"] === "string" ? rec["reason"] : err.message
      return new TraceArchiveStoreError(reason, 400, code)
    }
  }
  return new TraceArchiveStoreError(
    err.message,
    err.status >= 400 && err.status < 600 ? err.status : 500,
    "convex_error"
  )
}

export const validateStartChunkedTraceUpload = (input: {
  readonly totalChunks: number
  readonly totalBytes: number
  readonly sha256: string
}): TraceArchiveStoreError | null => {
  if (!Number.isInteger(input.totalChunks) || input.totalChunks < 1 || input.totalChunks > MAX_ATIF_CHUNKS) {
    return new TraceArchiveStoreError(
      `totalChunks must be an integer between 1 and ${MAX_ATIF_CHUNKS}.`,
      400,
      "invalid_total_chunks"
    )
  }
  if (!Number.isFinite(input.totalBytes) || input.totalBytes <= 0 || input.totalBytes > MAX_ATIF_TRACE_BYTES) {
    return new TraceArchiveStoreError(
      `totalBytes must be between 1 and ${MAX_ATIF_TRACE_BYTES}.`,
      input.totalBytes > MAX_ATIF_TRACE_BYTES ? 413 : 400,
      "invalid_total_bytes"
    )
  }
  const sha = input.sha256.trim().toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(sha)) {
    return new TraceArchiveStoreError(
      "sha256 must be a 64-character lowercase hex SHA-256 digest.",
      400,
      "invalid_sha256"
    )
  }
  return null
}

export const validatePutTraceChunk = (
  chunkIndex: number,
  data: string,
  expectedChunkSha256?: string | undefined
):
  | { readonly ok: true; readonly sha256: string; readonly byteLength: number }
  | { readonly ok: false; readonly err: TraceArchiveStoreError } => {
  if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= MAX_ATIF_CHUNKS) {
    return {
      ok: false,
      err: new TraceArchiveStoreError("chunkIndex out of range.", 400, "invalid_chunk_index")
    }
  }
  const byteLength = Buffer.byteLength(data, "utf8")
  if (byteLength === 0 || byteLength > MAX_ATIF_CHUNK_BYTES) {
    return {
      ok: false,
      err: new TraceArchiveStoreError(
        `Chunk size must be between 1 and ${MAX_ATIF_CHUNK_BYTES} bytes.`,
        byteLength > MAX_ATIF_CHUNK_BYTES ? 413 : 400,
        "invalid_chunk_size"
      )
    }
  }
  const sha256 = computeSha256Hex(data)
  if (expectedChunkSha256 && expectedChunkSha256.trim().toLowerCase() !== sha256) {
    return {
      ok: false,
      err: new TraceArchiveStoreError(
        "Chunk SHA-256 does not match x-chunk-sha256.",
        400,
        "chunk_digest_mismatch"
      )
    }
  }
  return { ok: true, sha256, byteLength }
}

export const parseRawAtifToSteps = (rawAtif: string): ReadonlyArray<AtifTraceStepSummary> => {
  const res = parseAndValidateAtif(rawAtif, { skipSecretScan: true })
  return res.ok ? res.parsed.steps : []
}
