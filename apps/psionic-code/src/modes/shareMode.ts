/**
 * Layer 8 — `psi share` secret-scrubbed URL-fragment `AES-256-GCM` E2EE session permalinks (`#15050`).
 *
 * Subcommands / flags:
 *   psi share [<sessionId>] [--ttl <dur>] [--public] [--allow-redacted] [--json]
 *   psi share --revoke <shareId-or-url> [--json]
 *
 * Security invariants:
 *   1. Converts session trajectory to canonical `ATIF-v2.0` and runs `redactAtifContentWithCount` +
 *      fail-closed `scanAtifForSecrets` before any network request.
 *   2. Refuses upload if any secret is detected unless `--allow-redacted` is passed AND post-scrub
 *      `scanAtifForSecrets` passes 100% clean.
 *   3. Encrypts client-side by default with a fresh 256-bit `AES-256-GCM` key placed exclusively
 *      in `#<base64urlKey>` URL fragment (`https://openagents.com/s/<shareId>#<key>`), never sent
 *      to the server.
 *   4. Stores `{ shareId, revokeToken, url }` locally at `~/.openagents/psionic-code/shares.json`
 *      with `0600` permissions for `psi share --revoke <shareId>`.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  redactAtifContentWithCount,
  scanAtifForSecrets
} from "@openagentsinc/shared/atif-traces.ts"
import {
  CreateSharedSessionResponse,
  encryptSharedSessionSnapshot,
  extractShareIdFromSelector,
  parseShareTtlSeconds,
  prepareScrubbedSessionShareFromAtif,
  RevokeSharedSessionResponse,
  SHARED_SESSION_ENCRYPTION_ALGO,
  type CreateSharedSessionRequest,
  type SharedSessionVisibility
} from "@openagentsinc/shared/session-shares.ts"
import {
  loadValidOpenAgentsAuth,
  resolveOpenAgentsOrigin
} from "../auth/openagentsAuth.ts"
import { buildAtifDocument } from "../chat/atif.ts"
import { loadSavedSession } from "../chat/transcript.ts"
import { resolveNetworkFetch } from "../runtime/network.ts"

const SHARE_HTTP_TIMEOUT_MS = 30_000

export interface StoredShareReceipt {
  readonly shareId: string
  readonly revokeToken: string
  readonly origin: string
  readonly url: string
  readonly sessionId?: string | undefined
  readonly visibility: SharedSessionVisibility
  readonly createdAt: string
  readonly expiresAt?: string | undefined
}

const StoredShareReceiptSchema = Schema.Struct({
  shareId: Schema.String,
  revokeToken: Schema.String,
  origin: Schema.String,
  url: Schema.String,
  sessionId: Schema.optional(Schema.String),
  visibility: Schema.Literals(["e2ee", "public"]),
  createdAt: Schema.String,
  expiresAt: Schema.optional(Schema.String)
})

const StoredSharesFileSchema = Schema.Struct({
  version: Schema.Literal(1),
  shares: Schema.Record(Schema.String, StoredShareReceiptSchema)
})

const StoredSharesJsonSchema = Schema.fromJsonString(StoredSharesFileSchema)
const ErrorBodyJsonSchema = Schema.fromJsonString(
  Schema.Struct({
    error: Schema.optional(Schema.String),
    message: Schema.optional(Schema.String),
    detail: Schema.optional(Schema.String)
  })
)
const CreateShareResponseJsonSchema = Schema.fromJsonString(CreateSharedSessionResponse)
const RevokeShareResponseJsonSchema = Schema.fromJsonString(RevokeSharedSessionResponse)

async function loadOptionalShareAuth(options: {
  readonly env: Readonly<Record<string, string | undefined>>
  readonly homeDir: string
  readonly fetchImpl: typeof fetch
}) {
  try {
    return await loadValidOpenAgentsAuth(options)
  } catch (err) {
    recordNonFatalError("shareMode.loadOptionalShareAuth", err)
    return undefined
  }
}

export function resolveSharesReceiptFilePath(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".openagents", "psionic-code", "shares.json")
}

export function readStoredShareReceipts(
  homeDir: string = os.homedir()
): Readonly<Record<string, StoredShareReceipt>> {
  const filePath = resolveSharesReceiptFilePath(homeDir)
  if (!fs.existsSync(filePath)) return {}
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    const decoded = Schema.decodeUnknownOption(StoredSharesJsonSchema)(raw)
    if (Option.isSome(decoded)) return decoded.value.shares
  } catch (err) {
    recordNonFatalError("shareMode.readStoredShareReceipts", err)
    return {}
  }
  return {}
}

export function writeStoredShareReceipts(
  shares: Readonly<Record<string, StoredShareReceipt>>,
  homeDir: string = os.homedir()
): void {
  const filePath = resolveSharesReceiptFilePath(homeDir)
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`
  const payload = `${JSON.stringify({ version: 1, shares }, null, 2)}\n`
  fs.writeFileSync(tmpPath, payload, { encoding: "utf8", mode: 0o600 })
  if (process.platform !== "win32") {
    fs.chmodSync(tmpPath, 0o600)
  }
  fs.renameSync(tmpPath, filePath)
}

function anonymizeHomePath(rawPath: string, homeDir: string): string {
  const cleanHome = homeDir.trim().replace(/\/+$/, "")
  if (!cleanHome) return rawPath
  if (rawPath === cleanHome) return "~"
  if (rawPath.startsWith(`${cleanHome}/`)) {
    return `~/${rawPath.slice(cleanHome.length + 1)}`
  }
  return rawPath
}

function readJsonErrorMessage(rawText: string, fallback: string): string {
  const decoded = Schema.decodeUnknownOption(ErrorBodyJsonSchema)(rawText)
  if (Option.isSome(decoded)) {
    const msg = decoded.value.error ?? decoded.value.message ?? decoded.value.detail
    if (typeof msg === "string" && msg.trim().length > 0) return msg.trim()
  }
  return fallback
}

export interface RunShareCliOptions {
  readonly selector?: string | undefined
  readonly revoke?: string | undefined
  readonly ttl?: string | undefined
  readonly publicShare?: boolean | undefined
  readonly allowRedacted?: boolean | undefined
  readonly json?: boolean | undefined
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly stdout?: ((text: string) => void) | undefined
  readonly stderr?: ((text: string) => void) | undefined
}

export async function runShareCli(options: RunShareCliOptions = {}): Promise<number> {
  const out = options.stdout ?? ((text: string) => process.stdout.write(text))
  const err = options.stderr ?? ((text: string) => process.stderr.write(text))
  const cwd = options.cwd ?? process.cwd()
  const homeDir = options.homeDir ?? os.homedir()
  const env = options.env ?? process.env
  const fetchImpl = options.fetchImpl ?? resolveNetworkFetch(env)

  const emitFailure = (code: string, message: string, exitCode = 1): number => {
    if (options.json) {
      out(`${JSON.stringify({ ok: false, error: { code, message } })}\n`)
    } else {
      err(`${message}\n`)
    }
    return exitCode
  }

  // 1. Handle `psi share --revoke <shareId-or-url>`
  if (options.revoke !== undefined && options.revoke.trim().length > 0) {
    const shareId = extractShareIdFromSelector(options.revoke)
    if (!shareId) {
      return emitFailure(
        "invalid_share_id",
        `Invalid share identifier "${options.revoke}". Expected shr_<id> or https://openagents.com/s/<id>.`,
        2
      )
    }
    const stored = readStoredShareReceipts(homeDir)
    const entry = stored[shareId]
    const configuredOrigin = resolveOpenAgentsOrigin(env).replace(/\/+$/, "")
    const effectiveOrigin = (entry?.origin ?? configuredOrigin).replace(/\/+$/, "")
    const explicitRevokeToken = env["OPENAGENTS_SHARE_REVOKE_TOKEN"]?.trim()
    const revokeToken = explicitRevokeToken || entry?.revokeToken

    const auth = await loadOptionalShareAuth({ env, homeDir, fetchImpl })
    if (!revokeToken && !auth) {
      return emitFailure(
        "missing_revoke_credentials",
        `No local revocation receipt found for ${shareId} in ${resolveSharesReceiptFilePath(homeDir)}, and not logged in to OpenAgents Cloud.`
      )
    }

    const headers: Record<string, string> = {
      accept: "application/json"
    }
    if (revokeToken) {
      headers["x-openagents-revoke-token"] = revokeToken
    }
    if (auth?.accessToken) {
      headers["authorization"] = `Bearer ${auth.accessToken}`
    }

    let response: Response
    try {
      response = await fetchImpl(`${effectiveOrigin}/api/v1/shares/${encodeURIComponent(shareId)}`, {
        method: "DELETE",
        headers,
        signal: AbortSignal.timeout(SHARE_HTTP_TIMEOUT_MS)
      })
    } catch (fetchErr) {
      const msg = fetchErr instanceof Error ? fetchErr.message : String(fetchErr)
      return emitFailure("network_error", `Failed to reach ${effectiveOrigin}: ${msg}`)
    }

    const bodyText = await response.text()
    if (!response.ok) {
      return emitFailure(
        response.status === 404 ? "not_found" : "revoke_failed",
        readJsonErrorMessage(
          bodyText,
          `Revoke failed (HTTP ${response.status}) for ${effectiveOrigin}/s/${shareId}.`
        )
      )
    }

    const decoded =
      bodyText.trim().length > 0
        ? Schema.decodeUnknownOption(RevokeShareResponseJsonSchema)(bodyText)
        : Option.some({ ok: true as const, shareId, revoked: true as const })
    const nextStored = { ...stored }
    delete nextStored[shareId]
    writeStoredShareReceipts(nextStored, homeDir)

    if (options.json) {
      out(
        `${JSON.stringify(
          Option.isSome(decoded) ? decoded.value : { ok: true, shareId, revoked: true }
        )}\n`
      )
    } else {
      out(`Revoked ${effectiveOrigin}/s/${shareId}\n`)
    }
    return 0
  }

  // 2. Validate optional `--ttl` duration before loading/uploading
  let ttlSeconds: number | undefined
  if (options.ttl !== undefined && options.ttl.trim().length > 0) {
    const parsedTtl = parseShareTtlSeconds(options.ttl)
    if (!parsedTtl.ok) {
      return emitFailure("invalid_ttl", parsedTtl.message, 2)
    }
    ttlSeconds = parsedTtl.ttlSeconds
  }

  // 3. Load trajectory from explicit ATIF file path or saved workspace session
  let rawAtifJsonl: string
  let preRedactedAtifJsonl: string | undefined
  let preRedactionCount = 0
  let sessionIdForReceipt: string | undefined

  const trimmedSelector = options.selector?.trim()
  const candidateFile =
    trimmedSelector &&
    (trimmedSelector.endsWith(".jsonl") ||
      trimmedSelector.endsWith(".json") ||
      trimmedSelector.includes(path.sep))
      ? path.resolve(cwd, trimmedSelector)
      : undefined

  if (candidateFile && fs.existsSync(candidateFile) && fs.statSync(candidateFile).isFile()) {
    rawAtifJsonl = fs.readFileSync(candidateFile, "utf8")
  } else {
    const loaded = loadSavedSession(trimmedSelector, { cwd, homeDir })
    if (!loaded) {
      return emitFailure(
        "session_not_found",
        `No saved Psionic Code session matched '${trimmedSelector ?? "latest"}' for ${cwd}.`
      )
    }
    if (!loaded.history.some((m) => m.role !== "system")) {
      return emitFailure("empty_session", "This session has no messages to share yet.")
    }
    sessionIdForReceipt = loaded.summary.sessionId
    const sanitizedCwd = anonymizeHomePath(loaded.summary.cwd || cwd, homeDir)

    const unredactedBundle = buildAtifDocument({
      sessionId: loaded.summary.sessionId,
      cwd: sanitizedCwd,
      model: loaded.summary.model,
      provider: loaded.summary.provider,
      history: loaded.history,
      totalInputTokens: loaded.totalInputTokens,
      totalOutputTokens: loaded.totalOutputTokens,
      startedAt: loaded.summary.startedAt,
      redact: false
    })
    rawAtifJsonl = unredactedBundle.canonical_jsonl

    const rawScan = scanAtifForSecrets(rawAtifJsonl)
    const rawRedactCheck = redactAtifContentWithCount(rawAtifJsonl)
    if ((rawRedactCheck.count > 0 || !rawScan.ok) && options.allowRedacted === true) {
      const redactedBundle = buildAtifDocument({
        sessionId: loaded.summary.sessionId,
        cwd: sanitizedCwd,
        model: loaded.summary.model,
        provider: loaded.summary.provider,
        history: loaded.history,
        totalInputTokens: loaded.totalInputTokens,
        totalOutputTokens: loaded.totalOutputTokens,
        startedAt: loaded.summary.startedAt,
        redact: true
      })
      preRedactedAtifJsonl = redactedBundle.canonical_jsonl
      const recordedCount =
        redactedBundle.trajectory.modified_fields?.["trajectory"]?.redactions?.[0]?.count ?? 0
      preRedactionCount = Math.max(1, recordedCount, rawRedactCheck.count)
    }
  }

  // 4. Fail-closed secret redaction & ATIF-v2.0 validation
  const prepared = prepareScrubbedSessionShareFromAtif({
    rawAtifJsonl: preRedactedAtifJsonl ?? rawAtifJsonl,
    allowRedacted: options.allowRedacted === true,
    preRedactionCount
  })
  if (!prepared.ok) {
    return emitFailure(prepared.code, prepared.message, 1)
  }

  // 5. Client-side AES-256-GCM fragment-key encryption (default) or explicit `--public`
  const visibility: SharedSessionVisibility = options.publicShare === true ? "public" : "e2ee"
  let requestPayload: CreateSharedSessionRequest
  let fragmentKey: string | undefined

  if (visibility === "e2ee") {
    const encrypted = await encryptSharedSessionSnapshot(prepared.snapshot)
    fragmentKey = encrypted.fragmentKey
    requestPayload = {
      visibility: "e2ee",
      encryptionAlg: SHARED_SESSION_ENCRYPTION_ALGO,
      ivBase64Url: encrypted.ivBase64Url,
      ciphertext: encrypted.ciphertextBase64Url,
      byteLength: encrypted.byteLength,
      ...(ttlSeconds !== undefined ? { ttlSeconds } : {})
    }
  } else {
    const plaintextSnapshot = JSON.stringify(prepared.snapshot)
    const byteLength = Buffer.byteLength(plaintextSnapshot, "utf8")
    requestPayload = {
      visibility: "public",
      plaintextSnapshot,
      publicMeta: {
        title: prepared.snapshot.title,
        project: prepared.snapshot.project,
        stepCount: prepared.snapshot.stepCount,
        turnCount: prepared.snapshot.turnCount,
        modelNames: prepared.snapshot.modelNames
      },
      byteLength,
      ...(ttlSeconds !== undefined ? { ttlSeconds } : {})
    }
  }

  // 6. Upload ciphertext/snapshot to OpenAgents Cloud (`POST /api/v1/shares`)
  const auth = await loadOptionalShareAuth({ env, homeDir, fetchImpl })
  const origin = (auth?.origin ?? resolveOpenAgentsOrigin(env)).replace(/\/+$/, "")
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json"
  }
  if (auth?.accessToken) {
    headers["authorization"] = `Bearer ${auth.accessToken}`
  }

  let response: Response
  try {
    response = await fetchImpl(`${origin}/api/v1/shares`, {
      method: "POST",
      headers,
      body: JSON.stringify(requestPayload),
      signal: AbortSignal.timeout(SHARE_HTTP_TIMEOUT_MS)
    })
  } catch (fetchErr) {
    const msg = fetchErr instanceof Error ? fetchErr.message : String(fetchErr)
    return emitFailure("network_error", `Failed to upload share to ${origin}: ${msg}`)
  }

  const responseText = await response.text()
  if (!response.ok) {
    return emitFailure(
      "upload_failed",
      readJsonErrorMessage(responseText, `Share upload failed (HTTP ${response.status}).`)
    )
  }

  const createdOpt = Schema.decodeUnknownOption(CreateShareResponseJsonSchema)(responseText)
  if (Option.isNone(createdOpt)) {
    return emitFailure("invalid_response", "Server returned unexpected share response shape.")
  }
  const created = createdOpt.value

  const shareBaseUrl = `${origin}/s/${created.shareId}`
  const shareUrl = fragmentKey ? `${shareBaseUrl}#${fragmentKey}` : shareBaseUrl
  const createdAtIso = new Date(created.createdAtMs).toISOString()
  const expiresAtIso =
    created.expiresAtMs !== undefined ? new Date(created.expiresAtMs).toISOString() : undefined

  // 7. Persist 0600 local revocation receipt (`~/.openagents/psionic-code/shares.json`)
  const existingShares = readStoredShareReceipts(homeDir)
  writeStoredShareReceipts(
    {
      ...existingShares,
      [created.shareId]: {
        shareId: created.shareId,
        revokeToken: created.revokeToken,
        origin,
        url: shareUrl,
        ...(sessionIdForReceipt ? { sessionId: sessionIdForReceipt } : {}),
        visibility: created.visibility,
        createdAt: createdAtIso,
        ...(expiresAtIso ? { expiresAt: expiresAtIso } : {})
      }
    },
    homeDir
  )

  if (options.json) {
    out(
      `${JSON.stringify({
        ok: true,
        shareId: created.shareId,
        url: shareUrl,
        visibility: created.visibility,
        redactedSecrets: prepared.redactionCount,
        createdAt: createdAtIso,
        ...(expiresAtIso ? { expiresAt: expiresAtIso } : {})
      })}\n`
    )
  } else {
    out(`${shareUrl}\n`)
  }
  return 0
}
