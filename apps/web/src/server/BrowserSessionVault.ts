import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto"
import { Data, Context, Effect, Layer, Option } from "effect"
import { isProductionEnvironment } from "./Auth.ts"
import {
  classifyBrowserActionRisk,
  displayHostForBrowserOrigin,
  isBrowserOriginAllowedByManagedPolicy,
  isCookieDomainAllowedForOrigins,
  normalizeExternalBrowserOrigin,
  validateExternalBrowserUrl,
  type BrowserActionDescriptor,
  type BrowserActionRiskClassification,
  type BrowserHostKind,
  type BrowserSessionCookie,
  type BrowserSessionRecord,
  type BrowserSessionStatus,
  type BrowserSessionStorageSnapshot,
  type BrowserStorageMode,
  type ExternalBrowserPolicyOptions
} from "@openagentsinc/shared/browser-policy.ts"
import type { BrowserApprovalCardMetadata } from "@openagentsinc/shared/browser-policy-schema.ts"
import { UNMANAGED_POLICY_SUMMARY } from "@openagentsinc/shared/managed-policy.ts"
import { sanitizeProviderShortText } from "@openagentsinc/shared/provider-security.ts"
import { Db, type DbError } from "@openagentsinc/server-core/server"
import {
  type BrowserSessionRowDoc,
  makeBrowserSessionsRepo
} from "./domains/d7-d8-agents-vaults-ops/d7VaultsAndWebhooksRepo.ts"
import {
  createLazyMemoryEffuseDeps,
  type EffuseDomainDeps,
  type LegacyRpcClientLike,
  type LegacyRpcConfigLike,
  type LegacyRpcErrorLike,
  makeStructuralHttpRpcClient,
  resolveEffuseDbFromEnvOrContext
} from "./domains/d7-d8-agents-vaults-ops/dbRuntime.ts"
import { ManagedPolicy, type ManagedPolicyApi } from "./ManagedPolicy.ts"
import { workspaceBrowserCdpEnvConfig } from "./ServerEnvConfig.ts"
import {
  buildProviderVaultKeyRingFromEnv,
  makeProviderVaultKeyRing,
  type ProviderVaultKeyRing
} from "./ProviderVaultCrypto.ts"

/**
 * Encrypted Authenticated Browser Session Vault (#50 / ADE-2).
 *
 * Security invariants:
 *  - Reuses `ProviderVaultCrypto.ts` key-ring primitives with AES-256-GCM encryption
 *    and AAD bound strictly to `oa-browser-session:v1:${accountId}:${sessionId}:${origin}`.
 *  - Cross-account, cross-session, or cross-origin decryption ALWAYS fails authentication.
 *  - Zero password capture: raw passwords are NEVER requested, persisted, or logged.
 *  - Every state-changing browser action MUST pause with `status: "approval_required"` and
 *    an `ApprovalCard` payload until a single-use approval token is minted for that exact
 *    `(accountId, sessionId, origin, actionKind)`.
 *  - `revokeSession` permanently wipes ciphertext & keyVersion and invalidates pending approvals.
 */

export type BrowserSessionVaultErrorCode =
  | "invalid_input"
  | "invalid_url"
  | "not_found"
  | "forbidden"
  | "policy_blocked"
  | "ssrf_blocked"
  | "scheme_blocked"
  | "credentials_blocked"
  | "port_blocked"
  | "origin_not_granted"
  | "session_revoked"
  | "session_expired"
  | "session_not_active"
  | "approval_invalid"
  | "encrypt_failed"
  | "decrypt_failed"
  | "persistence_error"

export class BrowserSessionVaultError extends Data.TaggedError("BrowserSessionVaultError")<{
  readonly status: number
  readonly code: BrowserSessionVaultErrorCode
  readonly message: string
}> {
  constructor(message: string, status = 500, code: BrowserSessionVaultErrorCode = "persistence_error") {
    super({ message, status, code })
  }
}

export interface BrowserSessionAad {
  readonly accountId: string
  readonly sessionId: string
  readonly origin: string
}

export interface EncryptedBrowserSessionBlob {
  readonly ciphertextEnc: string
  readonly keyVersion: string
}

const KEY_VERSION_RE = /^[a-zA-Z0-9._-]{1,32}$/
const APPROVAL_TTL_MS = 5 * 60 * 1000
const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000
const MAX_COOKIES_PER_SNAPSHOT = 256
const MAX_LOCAL_STORAGE_ENTRIES = 128
const PASSWORD_STORAGE_KEY_RE = /(?:^|[_.-])(password|passwd|passcode|raw_password|user_password)(?:$|[_.-])/i

/**
 * Builds the legacy v1 AES-256-GCM Additional Authenticated Data binding:
 * `oa-browser-session:v1:${accountId}:${sessionId}:${origin}`
 */
export const buildBrowserSessionAadV1 = (aad: BrowserSessionAad): Buffer => {
  const accountId = aad.accountId.trim()
  const sessionId = aad.sessionId.trim()
  const origin = aad.origin.trim().toLowerCase()
  if (accountId.length === 0 || sessionId.length === 0 || origin.length === 0) {
    throw new BrowserSessionVaultError(
      "Browser session AAD requires non-empty accountId, sessionId, and origin.",
      400,
      "invalid_input"
    )
  }
  return Buffer.from(`oa-browser-session:v1:${accountId}:${sessionId}:${origin}`, "utf8")
}

/**
 * Builds the strict v2 AES-256-GCM Additional Authenticated Data binding with NUL delimiter
 * and keyVersion binding:
 * `oa-browser-session\0v2\0${accountId}\0${sessionId}\0${origin}\0${keyVersion}`
 */
export const buildBrowserSessionAadV2 = (
  aad: BrowserSessionAad,
  keyVersion: string
): Buffer => {
  const accountId = aad.accountId.trim()
  const sessionId = aad.sessionId.trim()
  const origin = aad.origin.trim().toLowerCase()
  const cleanVersion = keyVersion.trim()
  if (
    accountId.length === 0 ||
    sessionId.length === 0 ||
    origin.length === 0 ||
    !KEY_VERSION_RE.test(cleanVersion)
  ) {
    throw new BrowserSessionVaultError(
      "Browser session AAD requires non-empty accountId, sessionId, origin, and valid keyVersion.",
      400,
      "invalid_input"
    )
  }
  return Buffer.from(
    `oa-browser-session\0v2\0${accountId}\0${sessionId}\0${origin}\0${cleanVersion}`,
    "utf8"
  )
}

/**
 * Builds the AES-256-GCM Additional Authenticated Data binding.
 * When `keyVersion` is supplied, emits the NUL-delimited v2 binding including `keyVersion`;
 * otherwise emits the legacy v1 binding for backwards-compatible callers/tests.
 */
export const buildBrowserSessionAad = (
  aad: BrowserSessionAad,
  keyVersion?: string | undefined
): Buffer =>
  keyVersion !== undefined
    ? buildBrowserSessionAadV2(aad, keyVersion)
    : buildBrowserSessionAadV1(aad)

/**
 * Derives a domain-separated 32-byte HMAC approval key from the active vault AES key
 * via HKDF-SHA256 instead of reusing raw AES-256-GCM key bytes directly.
 * Fails closed in production if the active key is missing from the key ring.
 */
export const deriveBrowserApprovalSecret = (
  keyRing: ProviderVaultKeyRing,
  env: Readonly<Record<string, string | undefined>> = process.env
): Buffer | string => {
  const activeKey = keyRing.keys.get(keyRing.activeVersion)
  if (!activeKey || activeKey.length === 0) {
    if (isProductionEnvironment(env)) {
      throw new BrowserSessionVaultError(
        "Browser session vault active key is required in production to derive approval HMAC secret.",
        500,
        "encrypt_failed"
      )
    }
    return "oa-browser-approval-secret"
  }
  return Buffer.from(
    hkdfSync(
      "sha256",
      activeKey,
      Buffer.from("oa.browser-approval.v1", "utf8"),
      Buffer.from("hmac", "utf8"),
      32
    )
  )
}

export const encryptBrowserSessionSnapshot = (
  ring: ProviderVaultKeyRing,
  aad: BrowserSessionAad,
  snapshot: BrowserSessionStorageSnapshot
): EncryptedBrowserSessionBlob => {
  const keyVersion = ring.activeVersion
  const aesKey = ring.keys.get(keyVersion)
  if (!aesKey) {
    throw new BrowserSessionVaultError(
      `Browser session vault keyVersion "${keyVersion}" is unavailable.`,
      500,
      "encrypt_failed"
    )
  }
  const aadBuf = buildBrowserSessionAadV2(aad, keyVersion)
  try {
    const iv = randomBytes(12)
    const cipher = createCipheriv("aes-256-gcm", aesKey, iv, { authTagLength: 16 })
    cipher.setAAD(aadBuf)
    const plaintext = Buffer.from(JSON.stringify(snapshot), "utf8")
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
    const tag = cipher.getAuthTag()
    return {
      keyVersion,
      ciphertextEnc: `${keyVersion}:${iv.toString("base64url")}:${tag.toString("base64url")}:${ciphertext.toString("base64url")}`
    }
  } catch (err) {
    if (err instanceof BrowserSessionVaultError) throw err
    throw new BrowserSessionVaultError(
      "Failed to encrypt browser session storage snapshot.",
      500,
      "encrypt_failed"
    )
  }
}

export const decryptBrowserSessionSnapshot = (
  ring: ProviderVaultKeyRing,
  aad: BrowserSessionAad,
  ciphertextEnc: string
): BrowserSessionStorageSnapshot => {
  const parts = ciphertextEnc.split(":")
  if (parts.length !== 4) {
    throw new BrowserSessionVaultError(
      "Malformed encrypted browser session envelope.",
      403,
      "decrypt_failed"
    )
  }
  const [keyVersion, ivB64, tagB64, ctB64] = parts as [string, string, string, string]
  if (!KEY_VERSION_RE.test(keyVersion)) {
    throw new BrowserSessionVaultError(
      "Invalid keyVersion in browser session envelope.",
      403,
      "decrypt_failed"
    )
  }
  const aesKey = ring.keys.get(keyVersion)
  if (!aesKey) {
    throw new BrowserSessionVaultError(
      `Browser session vault keyVersion "${keyVersion}" is not loaded in the key ring.`,
      403,
      "decrypt_failed"
    )
  }

  const iv = Buffer.from(ivB64, "base64url")
  const tag = Buffer.from(tagB64, "base64url")
  const ciphertext = Buffer.from(ctB64, "base64url")
  if (iv.length !== 12 || tag.length !== 16) {
    throw new BrowserSessionVaultError(
      "Invalid IV or authentication tag length in browser session envelope.",
      403,
      "decrypt_failed"
    )
  }

  const aadCandidates = [
    buildBrowserSessionAadV2(aad, keyVersion),
    buildBrowserSessionAadV1(aad)
  ]
  for (const aadBuf of aadCandidates) {
    try {
      const decipher = createDecipheriv("aes-256-gcm", aesKey, iv, { authTagLength: 16 })
      decipher.setAAD(aadBuf)
      decipher.setAuthTag(tag)
      const plaintext = Buffer.concat([
        decipher.update(ciphertext),
        decipher.final()
      ]).toString("utf8")
      const parsed = JSON.parse(plaintext) as BrowserSessionStorageSnapshot
      if (
        !parsed ||
        parsed.version !== 1 ||
        typeof parsed.origin !== "string" ||
        !Array.isArray(parsed.cookies)
      ) {
        throw new Error("Invalid decrypted snapshot structure")
      }
      return parsed
    } catch {
      // Try legacy v1 AAD fallback if v2 AAD authentication failed
    }
  }
  throw new BrowserSessionVaultError(
    "Failed to decrypt or authenticate browser session snapshot.",
    403,
    "decrypt_failed"
  )
}

// ---- Storage Backend Contract ----

interface StoredBrowserSessionRow {
  readonly sessionId: string
  readonly accountId: string
  readonly origin: string
  readonly label: string
  readonly status: BrowserSessionStatus
  readonly storageMode: BrowserStorageMode
  readonly hostKind: BrowserHostKind
  readonly grantedOrigins: ReadonlyArray<string>
  readonly previewSessionId?: string | undefined
  readonly cookieCount: number
  readonly ciphertextEnc?: string | undefined
  readonly keyVersion?: string | undefined
  readonly lastUsedAtMs: number
  readonly createdAtMs: number
  readonly expiresAtMs: number | null
  readonly updatedAtMs: number
}

interface BrowserSessionBackend {
  readonly mode: "effuse" | "convex" | "memory"
  readonly listByAccount: (
    accountId: string
  ) => Effect.Effect<ReadonlyArray<BrowserSessionRecord>, BrowserSessionVaultError>
  readonly getByIdRaw: (
    accountId: string,
    sessionId: string
  ) => Effect.Effect<StoredBrowserSessionRow | null, BrowserSessionVaultError>
  readonly upsertEncrypted: (
    row: StoredBrowserSessionRow
  ) => Effect.Effect<BrowserSessionRecord, BrowserSessionVaultError>
  readonly touchLastUsed: (
    accountId: string,
    sessionId: string,
    nowMs: number
  ) => Effect.Effect<BrowserSessionRecord | null, BrowserSessionVaultError>
  readonly revoke: (
    accountId: string,
    sessionId: string,
    nowMs: number
  ) => Effect.Effect<{ readonly revoked: boolean }, BrowserSessionVaultError>
  readonly wipeAll: (
    accountId: string
  ) => Effect.Effect<{ readonly wipedCount: number }, BrowserSessionVaultError>
}

const toPublicRecord = (row: StoredBrowserSessionRow): BrowserSessionRecord => ({
  sessionId: row.sessionId,
  accountId: row.accountId,
  origin: row.origin,
  label: row.label,
  status: row.status,
  storageMode: row.storageMode,
  hostKind: row.hostKind,
  lastUsedAtMs: row.lastUsedAtMs,
  createdAtMs: row.createdAtMs,
  expiresAtMs: row.expiresAtMs,
  cookieCount: row.cookieCount,
  grantedOrigins: [...row.grantedOrigins],
  ...(row.previewSessionId !== undefined ? { previewSessionId: row.previewSessionId } : {})
})

const mapConvexError = (err: LegacyRpcErrorLike): BrowserSessionVaultError => {
  const msg = err.message || "Browser session vault persistence error."
  const lower = msg.toLowerCase()
  if (err.status === 403 || lower.includes("forbidden") || lower.includes("permission")) {
    return new BrowserSessionVaultError(msg, 403, "forbidden")
  }
  if (lower.includes("invalid")) {
    return new BrowserSessionVaultError(msg, 400, "invalid_input")
  }
  return new BrowserSessionVaultError(msg, err.status >= 400 ? err.status : 502, "persistence_error")
}

const normalizeConvexPublicDoc = (doc: Record<string, unknown>): BrowserSessionRecord => ({
  sessionId: String(doc["sessionId"] ?? ""),
  accountId: String(doc["accountId"] ?? ""),
  origin: String(doc["origin"] ?? ""),
  label: String(doc["label"] ?? ""),
  status: doc["status"] as BrowserSessionStatus,
  storageMode: doc["storageMode"] as BrowserStorageMode,
  hostKind: doc["hostKind"] as BrowserHostKind,
  lastUsedAtMs: Number(doc["lastUsedAtMs"] ?? 0),
  createdAtMs: Number(doc["createdAtMs"] ?? 0),
  expiresAtMs: typeof doc["expiresAtMs"] === "number" ? doc["expiresAtMs"] : null,
  cookieCount: Number(doc["cookieCount"] ?? 0),
  grantedOrigins: Array.isArray(doc["grantedOrigins"])
    ? doc["grantedOrigins"].filter((x): x is string => typeof x === "string")
    : [],
  ...(typeof doc["previewSessionId"] === "string" && doc["previewSessionId"].length > 0
    ? { previewSessionId: doc["previewSessionId"] }
    : {})
})

const normalizeConvexRawDoc = (doc: Record<string, unknown>): StoredBrowserSessionRow => ({
  ...normalizeConvexPublicDoc(doc),
  grantedOrigins: Array.isArray(doc["grantedOrigins"])
    ? doc["grantedOrigins"].filter((x): x is string => typeof x === "string")
    : [],
  ...(typeof doc["ciphertextEnc"] === "string" && doc["ciphertextEnc"].length > 0
    ? { ciphertextEnc: doc["ciphertextEnc"] }
    : {}),
  ...(typeof doc["keyVersion"] === "string" && doc["keyVersion"].length > 0
    ? { keyVersion: doc["keyVersion"] }
    : {}),
  updatedAtMs: Number(doc["updatedAtMs"] ?? doc["lastUsedAtMs"] ?? 0)
})

const mapDbBrowserErr = (err: DbError): BrowserSessionVaultError =>
  new BrowserSessionVaultError(err.message, 503, "persistence_error")

const sqlDocToStoredRow = (doc: BrowserSessionRowDoc): StoredBrowserSessionRow => ({
  sessionId: doc.sessionId,
  accountId: doc.accountId,
  origin: doc.origin,
  label: doc.label,
  status: doc.status,
  storageMode: doc.storageMode,
  hostKind: doc.hostKind,
  grantedOrigins: [...doc.grantedOrigins],
  ...(doc.previewSessionId !== undefined ? { previewSessionId: doc.previewSessionId } : {}),
  cookieCount: doc.cookieCount,
  ...(doc.ciphertextEnc !== undefined ? { ciphertextEnc: doc.ciphertextEnc } : {}),
  ...(doc.keyVersion !== undefined ? { keyVersion: doc.keyVersion } : {}),
  lastUsedAtMs: doc.lastUsedAtMs,
  createdAtMs: doc.createdAtMs,
  expiresAtMs: doc.expiresAtMs ?? null,
  updatedAtMs: doc.updatedAtMs
})

const makeEffuseBackend = (
  effuseDeps: EffuseDomainDeps & { readonly modeOverride?: "effuse" | "memory" | undefined }
): BrowserSessionBackend => {
  const repo = makeBrowserSessionsRepo(effuseDeps)
  const q = effuseDeps.db.quoteIdent

  const ensureNotOwnedByAnotherAccount = (
    accountId: string,
    sessionId: string,
    forbiddenMessage: string
  ): Effect.Effect<void, BrowserSessionVaultError> =>
    effuseDeps.db
      .query<Record<string, unknown>>(
        `SELECT ${q("account_id")} FROM ${q("browser_sessions")} WHERE ${q("session_id")} = ? LIMIT 1`,
        [sessionId]
      )
      .pipe(
        Effect.mapError(mapDbBrowserErr),
        Effect.flatMap((rows) => {
          const owner = rows[0]?.["account_id"]
          if (typeof owner === "string" && owner !== accountId) {
            return Effect.fail(new BrowserSessionVaultError(forbiddenMessage, 403, "forbidden"))
          }
          return Effect.void
        })
      )

  return {
    mode: effuseDeps.modeOverride ?? "effuse",
    listByAccount: (accountId) =>
      repo.listByAccount(accountId).pipe(
        Effect.map((rows) => rows.map((r) => toPublicRecord(sqlDocToStoredRow(r)))),
        Effect.mapError(mapDbBrowserErr)
      ),
    getByIdRaw: (accountId, sessionId) =>
      repo.getByAccountAndSessionId(accountId, sessionId).pipe(
        Effect.map((doc) => (doc ? sqlDocToStoredRow(doc) : null)),
        Effect.mapError(mapDbBrowserErr)
      ),
    upsertEncrypted: (row) =>
      Effect.gen(function* () {
        yield* ensureNotOwnedByAnotherAccount(
          row.accountId,
          row.sessionId,
          "You do not have permission to modify this browser session."
        )
        const saved = yield* repo
          .upsertEncrypted({
            sessionId: row.sessionId,
            accountId: row.accountId,
            origin: row.origin,
            label: row.label,
            status: row.status,
            storageMode: row.storageMode,
            hostKind: row.hostKind,
            grantedOrigins: row.grantedOrigins,
            previewSessionId: row.previewSessionId,
            cookieCount: row.status === "revoked" ? 0 : row.cookieCount,
            ciphertextEnc: row.status === "revoked" ? undefined : row.ciphertextEnc,
            keyVersion: row.status === "revoked" ? undefined : row.keyVersion,
            expiresAtMs: row.expiresAtMs ?? undefined,
            nowMs: row.updatedAtMs
          })
          .pipe(Effect.mapError(mapDbBrowserErr))
        return toPublicRecord(sqlDocToStoredRow(saved))
      }),
    touchLastUsed: (accountId, sessionId, nowMs) =>
      Effect.gen(function* () {
        yield* ensureNotOwnedByAnotherAccount(
          accountId,
          sessionId,
          "You do not have permission to access this browser session."
        )
        yield* repo.touchLastUsed(accountId, sessionId, nowMs).pipe(Effect.mapError(mapDbBrowserErr))
        const reloaded = yield* repo
          .getByAccountAndSessionId(accountId, sessionId)
          .pipe(Effect.mapError(mapDbBrowserErr))
        return reloaded ? toPublicRecord(sqlDocToStoredRow(reloaded)) : null
      }),
    revoke: (accountId, sessionId, nowMs) =>
      Effect.gen(function* () {
        yield* ensureNotOwnedByAnotherAccount(
          accountId,
          sessionId,
          "You do not have permission to revoke this browser session."
        )
        return yield* repo.revoke(accountId, sessionId, nowMs).pipe(Effect.mapError(mapDbBrowserErr))
      }),
    wipeAll: (accountId) =>
      repo.wipeAllForAccount(accountId).pipe(
        Effect.map((r) => ({ wipedCount: r.deletedCount })),
        Effect.mapError(mapDbBrowserErr)
      )
  }
}

const makeConvexBackend = (client: LegacyRpcClientLike): BrowserSessionBackend => ({
  mode: "convex",
  listByAccount: (accountId) =>
    client
      .query<Array<Record<string, unknown>>>("browserSessions:listByAccountInternal", {
        accountId
      })
      .pipe(
        Effect.map((list) => list.map(normalizeConvexPublicDoc)),
        Effect.mapError(mapConvexError)
      ),
  getByIdRaw: (accountId, sessionId) =>
    client
      .query<Record<string, unknown> | null>("browserSessions:getByIdInternal", {
        accountId,
        sessionId
      })
      .pipe(
        Effect.map((doc) => (doc ? normalizeConvexRawDoc(doc) : null)),
        Effect.mapError(mapConvexError)
      ),
  upsertEncrypted: (row) =>
    client
      .mutation<Record<string, unknown>>("browserSessions:upsertEncrypted", {
        accountId: row.accountId,
        sessionId: row.sessionId,
        origin: row.origin,
        label: row.label,
        status: row.status,
        storageMode: row.storageMode,
        hostKind: row.hostKind,
        grantedOrigins: [...row.grantedOrigins],
        ...(row.previewSessionId !== undefined ? { previewSessionId: row.previewSessionId } : {}),
        cookieCount: row.cookieCount,
        ...(row.ciphertextEnc !== undefined ? { ciphertextEnc: row.ciphertextEnc } : {}),
        ...(row.keyVersion !== undefined ? { keyVersion: row.keyVersion } : {}),
        lastUsedAtMs: row.lastUsedAtMs,
        createdAtMs: row.createdAtMs,
        expiresAtMs: row.expiresAtMs,
        nowMs: row.updatedAtMs
      })
      .pipe(
        Effect.map(normalizeConvexPublicDoc),
        Effect.mapError(mapConvexError)
      ),
  touchLastUsed: (accountId, sessionId, nowMs) =>
    client
      .mutation<Record<string, unknown> | null>("browserSessions:touchLastUsedInternal", {
        accountId,
        sessionId,
        nowMs
      })
      .pipe(
        Effect.map((doc) => (doc ? normalizeConvexPublicDoc(doc) : null)),
        Effect.mapError(mapConvexError)
      ),
  revoke: (accountId, sessionId, nowMs) =>
    client
      .mutation<{ readonly revoked: boolean }>("browserSessions:revokeInternal", {
        accountId,
        sessionId,
        nowMs
      })
      .pipe(Effect.mapError(mapConvexError)),
  wipeAll: (accountId) =>
    client
      .mutation<{ readonly wipedCount: number }>("browserSessions:wipeAllInternal", {
        accountId
      })
      .pipe(Effect.mapError(mapConvexError))
})

// ---- Public Service API Types ----

export interface StartBrowserSignInInput {
  readonly url: string
  readonly label?: string | undefined
  readonly hostKind?: BrowserHostKind | undefined
  readonly storageMode?: BrowserStorageMode | undefined
  readonly previewSessionId?: string | undefined
  readonly ttlMs?: number | undefined
}

export interface StartBrowserSignInResult {
  readonly session: BrowserSessionRecord
  readonly signInUrl: string
  readonly instructions: string
  readonly card: {
    readonly sessionId: string
    readonly origin: string
    readonly label: string
    readonly status: BrowserSessionStatus
    readonly hostKind: BrowserHostKind
    readonly signInUrl: string
    readonly prompt: string
  }
}

export interface CompleteBrowserSignInInput {
  readonly cookies: ReadonlyArray<BrowserSessionCookie>
  readonly localStorage?: Readonly<Record<string, string>> | undefined
  readonly grantedOrigins?: ReadonlyArray<string> | undefined
  readonly label?: string | undefined
  readonly expiresAtMs?: number | undefined
}

export interface RestoredBrowserSessionSnapshot {
  readonly session: BrowserSessionRecord
  readonly snapshot: BrowserSessionStorageSnapshot
}

export interface EvaluateBrowserActionInput extends BrowserActionDescriptor {
  readonly approvalToken?: string | undefined
}

export type EvaluateBrowserActionResult =
  | {
      readonly status: "allowed"
      readonly executed: true
      readonly risk: "read" | "write"
      readonly requiresApproval: boolean
      readonly approved: boolean
      readonly session: BrowserSessionRecord
      readonly classification: BrowserActionRiskClassification
      readonly targetUrl?: string | undefined
    }
  | {
      readonly status: "approval_required"
      readonly executed: false
      readonly risk: "write"
      readonly requiresApproval: true
      readonly approved: false
      readonly approvalId: string
      readonly approvalCard: BrowserApprovalCardMetadata
      readonly session: BrowserSessionRecord
      readonly classification: BrowserActionRiskClassification
      readonly targetUrl?: string | undefined
    }

export interface IssuedBrowserActionApproval {
  readonly approvalId: string
  readonly approvalToken: string
  readonly sessionId: string
  readonly origin: string
  readonly actionKind: string
  readonly expiresAtMs: number
}

export interface BrowserSessionVaultApi {
  readonly mode: "effuse" | "convex" | "memory"
  readonly allowLoopbackHttpsForTest?: boolean | undefined
  readonly policySummary: () => {
    readonly managed: boolean
    readonly allowExternalBrowserSessions: boolean
    readonly allowedBrowserOrigins: ReadonlyArray<string> | null
  }
  readonly listSessions: (
    accountId: string
  ) => Effect.Effect<ReadonlyArray<BrowserSessionRecord>, BrowserSessionVaultError>
  readonly getSession: (
    accountId: string,
    sessionId: string
  ) => Effect.Effect<BrowserSessionRecord | null, BrowserSessionVaultError>
  readonly startSignIn: (
    accountId: string,
    input: StartBrowserSignInInput
  ) => Effect.Effect<StartBrowserSignInResult, BrowserSessionVaultError>
  readonly completeSignIn: (
    accountId: string,
    sessionId: string,
    input: CompleteBrowserSignInInput
  ) => Effect.Effect<BrowserSessionRecord, BrowserSessionVaultError>
  readonly restoreSnapshotForOrigin: (
    accountId: string,
    sessionId: string,
    targetOrigin: string
  ) => Effect.Effect<RestoredBrowserSessionSnapshot, BrowserSessionVaultError>
  readonly evaluateAction: (
    accountId: string,
    sessionId: string,
    action: EvaluateBrowserActionInput
  ) => Effect.Effect<EvaluateBrowserActionResult, BrowserSessionVaultError>
  readonly approvePendingAction: (
    accountId: string,
    sessionId: string,
    approvalId: string
  ) => Effect.Effect<IssuedBrowserActionApproval, BrowserSessionVaultError>
  readonly revokeSession: (
    accountId: string,
    sessionId: string
  ) => Effect.Effect<{ readonly revoked: boolean }, BrowserSessionVaultError>
  readonly wipeAllSessions: (
    accountId: string
  ) => Effect.Effect<{ readonly wipedCount: number }, BrowserSessionVaultError>
}

interface PendingApprovalEntry {
  readonly approvalId: string
  readonly accountId: string
  readonly sessionId: string
  readonly origin: string
  readonly actionKind: string
  readonly targetUrl?: string | undefined
  readonly expiresAtMs: number
  approvedToken?: string | undefined
  consumed: boolean
}

export interface BrowserSessionVaultDeps {
  readonly keyRing?: ProviderVaultKeyRing | undefined
  readonly policy?: ManagedPolicyApi | undefined
  readonly approvalSecret?: string | undefined
  readonly now?: (() => number) | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly allowLoopbackHttpsForTest?: boolean | undefined
}

const sanitizeCookiesForOrigins = (
  rawCookies: ReadonlyArray<BrowserSessionCookie>,
  grantedOrigins: ReadonlyArray<string>,
  policy?: ExternalBrowserPolicyOptions | null | undefined
): Array<BrowserSessionCookie> => {
  const out: Array<BrowserSessionCookie> = []
  for (const c of rawCookies) {
    if (out.length >= MAX_COOKIES_PER_SNAPSHOT) break
    const name = (c.name ?? "").trim()
    const domain = (c.domain ?? "").trim().toLowerCase()
    const cookiePath = (c.path ?? "/").trim() || "/"
    if (name.length === 0 || domain.length === 0) continue
    if (!isCookieDomainAllowedForOrigins(domain, grantedOrigins, policy)) continue
    out.push({
      name,
      value: String(c.value ?? ""),
      domain,
      path: cookiePath,
      ...(c.secure !== undefined ? { secure: Boolean(c.secure) } : {}),
      ...(c.httpOnly !== undefined ? { httpOnly: Boolean(c.httpOnly) } : {}),
      ...(c.sameSite !== undefined ? { sameSite: c.sameSite } : {}),
      ...(typeof c.expires === "number" && Number.isFinite(c.expires) ? { expires: c.expires } : {})
    })
  }
  return out
}

const sanitizeLocalStorageSnapshot = (
  raw: Readonly<Record<string, string>> | undefined
): Record<string, string> | undefined => {
  if (!raw) return undefined
  const out: Record<string, string> = {}
  let count = 0
  for (const [k, v] of Object.entries(raw)) {
    if (count >= MAX_LOCAL_STORAGE_ENTRIES) break
    const key = k.trim()
    if (key.length === 0 || PASSWORD_STORAGE_KEY_RE.test(key)) continue
    if (typeof v !== "string") continue
    out[key] = v
    count += 1
  }
  return count > 0 ? out : undefined
}

const buildVault = (
  backend: BrowserSessionBackend,
  deps: BrowserSessionVaultDeps = {}
): BrowserSessionVaultApi => {
  const env = deps.env ?? process.env
  const keyRing = deps.keyRing ?? buildProviderVaultKeyRingFromEnv(env)
  const nowFn = deps.now ?? (() => Date.now())
  const approvalSecret: string | Buffer =
    deps.approvalSecret !== undefined && deps.approvalSecret.trim().length > 0
      ? deps.approvalSecret
      : deriveBrowserApprovalSecret(keyRing, env)
  const pendingApprovals = new Map<string, PendingApprovalEntry>()

  const allowLoopbackHttpsForTest =
    !isProductionEnvironment(env) && deps.allowLoopbackHttpsForTest === true

  const getPolicyOptions = (): ExternalBrowserPolicyOptions => {
    const pol = deps.policy?.summary ?? UNMANAGED_POLICY_SUMMARY
    return {
      organization: pol.organization,
      allowExternalBrowserSessions: pol.allowExternalBrowserSessions !== false,
      allowedBrowserOrigins: pol.allowedBrowserOrigins ?? null,
      ...(allowLoopbackHttpsForTest ? { allowLoopbackHttpsForTest: true } : {})
    }
  }

  const getPolicySummary = () => {
    const pol = deps.policy?.summary ?? UNMANAGED_POLICY_SUMMARY
    return {
      managed: pol.managed,
      allowExternalBrowserSessions: pol.allowExternalBrowserSessions !== false,
      allowedBrowserOrigins: pol.allowedBrowserOrigins ? [...pol.allowedBrowserOrigins] : null
    }
  }

  const signApprovalToken = (entry: PendingApprovalEntry): string => {
    const nonce = randomBytes(12).toString("base64url")
    const payload = `${entry.approvalId}.${entry.accountId}.${entry.sessionId}.${entry.origin}.${entry.actionKind}.${entry.expiresAtMs}.${nonce}`
    const mac = createHmac("sha256", approvalSecret).update(payload).digest("base64url")
    return `oa_bap1.${entry.approvalId}.${nonce}.${mac}`
  }

  const verifyAndConsumeApprovalToken = (
    rawToken: string,
    expected: {
      readonly accountId: string
      readonly sessionId: string
      readonly origin: string
      readonly actionKind: string
      readonly nowMs: number
    }
  ): boolean => {
    const parts = rawToken.trim().split(".")
    if (parts.length !== 4 || parts[0] !== "oa_bap1") return false
    const approvalId = parts[1]!
    const nonce = parts[2]!
    const providedMac = parts[3]!
    const entry = pendingApprovals.get(approvalId)
    if (!entry || entry.consumed || entry.approvedToken === undefined) return false
    if (expected.nowMs > entry.expiresAtMs) {
      pendingApprovals.delete(approvalId)
      return false
    }
    if (
      entry.accountId !== expected.accountId ||
      entry.sessionId !== expected.sessionId ||
      entry.origin !== expected.origin ||
      entry.actionKind !== expected.actionKind
    ) {
      return false
    }
    const payload = `${entry.approvalId}.${entry.accountId}.${entry.sessionId}.${entry.origin}.${entry.actionKind}.${entry.expiresAtMs}.${nonce}`
    const expectedMac = createHmac("sha256", approvalSecret).update(payload).digest("base64url")
    const a = Buffer.from(providedMac)
    const b = Buffer.from(expectedMac)
    if (a.length !== b.length || !timingSafeEqual(a, b)) return false
    const tA = Buffer.from(rawToken.trim())
    const tB = Buffer.from(entry.approvedToken)
    if (tA.length !== tB.length || !timingSafeEqual(tA, tB)) return false

    // Single-use token: consume immediately to prevent replay!
    entry.consumed = true
    pendingApprovals.delete(approvalId)
    return true
  }

  const clearApprovalsForSession = (accountId: string, sessionId: string): void => {
    for (const [id, entry] of pendingApprovals.entries()) {
      if (entry.accountId === accountId && entry.sessionId === sessionId) {
        pendingApprovals.delete(id)
      }
    }
  }

  const clearApprovalsForAccount = (accountId: string): void => {
    for (const [id, entry] of pendingApprovals.entries()) {
      if (entry.accountId === accountId) {
        pendingApprovals.delete(id)
      }
    }
  }

  return {
    mode: backend.mode,
    ...(allowLoopbackHttpsForTest ? { allowLoopbackHttpsForTest: true } : {}),
    policySummary: getPolicySummary,

    listSessions: (accountId) => backend.listByAccount(accountId),

    getSession: (accountId, sessionId) =>
      backend.getByIdRaw(accountId, sessionId).pipe(
        Effect.map((row) => (row ? toPublicRecord(row) : null))
      ),

    startSignIn: (accountId, input) =>
      Effect.gen(function*() {
        const policyOpts = getPolicyOptions()
        if (policyOpts.allowExternalBrowserSessions === false) {
          const verdict = isBrowserOriginAllowedByManagedPolicy("https://example.com", policyOpts)
          return yield* Effect.fail(
            new BrowserSessionVaultError(
              verdict.allowed
                ? "Authenticated external browser sessions are disabled by organization policy."
                : verdict.reason,
              403,
              "policy_blocked"
            )
          )
        }

        const norm = normalizeExternalBrowserOrigin(input.url, policyOpts)
        if (!norm.ok) {
          return yield* Effect.fail(
            new BrowserSessionVaultError(norm.error, norm.status, norm.code)
          )
        }

        const policyCheck = isBrowserOriginAllowedByManagedPolicy(norm.origin, policyOpts)
        if (!policyCheck.allowed) {
          return yield* Effect.fail(
            new BrowserSessionVaultError(policyCheck.reason, 403, "policy_blocked")
          )
        }

        const nowMs = nowFn()
        const sessionId = `bsess_${randomBytes(8).toString("hex")}`
        const hostLabel = displayHostForBrowserOrigin(norm.origin)
        const label =
          input.label && input.label.trim().length > 0
            ? sanitizeProviderShortText(input.label, 120) || hostLabel
            : hostLabel
        const hostKind: BrowserHostKind = input.hostKind ?? "cloud_cdp"
        const storageMode: BrowserStorageMode = input.storageMode ?? "encrypted_vault"
        const ttlMs =
          typeof input.ttlMs === "number" && Number.isFinite(input.ttlMs) && input.ttlMs > 0
            ? Math.min(30 * 24 * 60 * 60 * 1000, Math.floor(input.ttlMs))
            : DEFAULT_SESSION_TTL_MS

        const saved = yield* backend.upsertEncrypted({
          sessionId,
          accountId,
          origin: norm.origin,
          label,
          status: "awaiting_signin",
          storageMode,
          hostKind,
          grantedOrigins: [norm.origin],
          ...(input.previewSessionId?.trim()
            ? { previewSessionId: input.previewSessionId.trim() }
            : {}),
          cookieCount: 0,
          lastUsedAtMs: nowMs,
          createdAtMs: nowMs,
          expiresAtMs: nowMs + ttlMs,
          updatedAtMs: nowMs
        })

        return {
          session: saved,
          signInUrl: norm.url,
          instructions: `Log in to ${hostLabel} in the live browser viewport using your passkey, SSO, or 1Password (never paste passwords into chat), then click "Done — Hand back to agent".`,
          card: {
            sessionId: saved.sessionId,
            origin: saved.origin,
            label: saved.label,
            status: saved.status,
            hostKind: saved.hostKind,
            signInUrl: norm.url,
            prompt: `Log in to ${hostLabel} in a secure browser tab`
          }
        }
      }),

    completeSignIn: (accountId, sessionId, input) =>
      Effect.gen(function*() {
        const cleanId = sessionId.trim()
        const existing = yield* backend.getByIdRaw(accountId, cleanId)
        if (!existing) {
          return yield* Effect.fail(
            new BrowserSessionVaultError(`Browser session "${cleanId}" not found.`, 404, "not_found")
          )
        }
        if (existing.status === "revoked") {
          return yield* Effect.fail(
            new BrowserSessionVaultError(
              "Cannot complete login on a revoked browser session.",
              409,
              "session_revoked"
            )
          )
        }

        const policyOpts = getPolicyOptions()
        const originPolicy = isBrowserOriginAllowedByManagedPolicy(existing.origin, policyOpts)
        if (!originPolicy.allowed) {
          return yield* Effect.fail(
            new BrowserSessionVaultError(originPolicy.reason, 403, "policy_blocked")
          )
        }

        const grantedOrigins = new Set<string>([existing.origin, ...existing.grantedOrigins])
        if (input.grantedOrigins) {
          for (const rawOrigin of input.grantedOrigins) {
            const norm = normalizeExternalBrowserOrigin(rawOrigin, policyOpts)
            if (!norm.ok) {
              return yield* Effect.fail(
                new BrowserSessionVaultError(norm.error, norm.status, norm.code)
              )
            }
            const pol = isBrowserOriginAllowedByManagedPolicy(norm.origin, policyOpts)
            if (!pol.allowed) {
              return yield* Effect.fail(
                new BrowserSessionVaultError(pol.reason, 403, "policy_blocked")
              )
            }
            grantedOrigins.add(norm.origin)
          }
        }
        const grantedList = [...grantedOrigins]

        const cleanCookies = sanitizeCookiesForOrigins(input.cookies, grantedList, policyOpts)
        const cleanLocalStorage = sanitizeLocalStorageSnapshot(input.localStorage)
        const nowMs = nowFn()

        const snapshot: BrowserSessionStorageSnapshot = {
          version: 1,
          origin: existing.origin,
          cookies: cleanCookies,
          ...(cleanLocalStorage !== undefined ? { localStorage: cleanLocalStorage } : {}),
          capturedAtMs: nowMs
        }

        let encrypted: EncryptedBrowserSessionBlob
        try {
          encrypted = encryptBrowserSessionSnapshot(
            keyRing,
            { accountId, sessionId: existing.sessionId, origin: existing.origin },
            snapshot
          )
        } catch (err) {
          if (err instanceof BrowserSessionVaultError) return yield* Effect.fail(err)
          return yield* Effect.fail(
            new BrowserSessionVaultError(
              "Failed to encrypt browser session cookies.",
              500,
              "encrypt_failed"
            )
          )
        }

        const nextLabel =
          input.label && input.label.trim().length > 0
            ? sanitizeProviderShortText(input.label, 120) || existing.label
            : existing.label

        return yield* backend.upsertEncrypted({
          sessionId: existing.sessionId,
          accountId,
          origin: existing.origin,
          label: nextLabel,
          status: "active",
          storageMode: existing.storageMode,
          hostKind: existing.hostKind,
          grantedOrigins: grantedList,
          ...(existing.previewSessionId !== undefined
            ? { previewSessionId: existing.previewSessionId }
            : {}),
          cookieCount: cleanCookies.length,
          ciphertextEnc: encrypted.ciphertextEnc,
          keyVersion: encrypted.keyVersion,
          lastUsedAtMs: nowMs,
          createdAtMs: existing.createdAtMs,
          expiresAtMs: input.expiresAtMs ?? existing.expiresAtMs,
          updatedAtMs: nowMs
        })
      }),

    restoreSnapshotForOrigin: (accountId, sessionId, targetOrigin) =>
      Effect.gen(function*() {
        const cleanId = sessionId.trim()
        const existing = yield* backend.getByIdRaw(accountId, cleanId)
        if (!existing) {
          return yield* Effect.fail(
            new BrowserSessionVaultError(`Browser session "${cleanId}" not found.`, 404, "not_found")
          )
        }
        if (existing.status === "revoked") {
          return yield* Effect.fail(
            new BrowserSessionVaultError(
              "Browser session has been revoked and its encrypted storage was wiped.",
              403,
              "session_revoked"
            )
          )
        }
        if (existing.status !== "active") {
          return yield* Effect.fail(
            new BrowserSessionVaultError(
              `Browser session is "${existing.status}" and cannot be restored yet.`,
              409,
              "session_not_active"
            )
          )
        }

        const nowMs = nowFn()
        if (existing.expiresAtMs !== null && nowMs > existing.expiresAtMs) {
          return yield* Effect.fail(
            new BrowserSessionVaultError(
              "Browser session has expired. Please log in again.",
              403,
              "session_expired"
            )
          )
        }

        const policyOpts = getPolicyOptions()
        const validated = validateExternalBrowserUrl(
          targetOrigin,
          existing.grantedOrigins,
          policyOpts
        )
        if (!validated.ok) {
          return yield* Effect.fail(
            new BrowserSessionVaultError(validated.error, validated.status, validated.code)
          )
        }

        // Strict origin AAD match: snapshot ciphertext is bound to `existing.origin`.
        if (validated.origin !== existing.origin) {
          return yield* Effect.fail(
            new BrowserSessionVaultError(
              `Origin "${validated.origin}" does not match session vault binding "${existing.origin}".`,
              403,
              "origin_not_granted"
            )
          )
        }

        if (!existing.ciphertextEnc) {
          return yield* Effect.fail(
            new BrowserSessionVaultError(
              "Browser session has no encrypted storage snapshot.",
              404,
              "not_found"
            )
          )
        }

        let snapshot: BrowserSessionStorageSnapshot
        try {
          snapshot = decryptBrowserSessionSnapshot(
            keyRing,
            { accountId, sessionId: existing.sessionId, origin: validated.origin },
            existing.ciphertextEnc
          )
        } catch (err) {
          if (err instanceof BrowserSessionVaultError) return yield* Effect.fail(err)
          return yield* Effect.fail(
            new BrowserSessionVaultError(
              "Failed to decrypt browser session snapshot.",
              403,
              "decrypt_failed"
            )
          )
        }

        const touched = yield* backend.touchLastUsed(accountId, existing.sessionId, nowMs)
        return {
          session: touched ?? toPublicRecord(existing),
          snapshot
        }
      }),

    evaluateAction: (accountId, sessionId, action) =>
      Effect.gen(function*() {
        const cleanId = sessionId.trim()
        const existing = yield* backend.getByIdRaw(accountId, cleanId)
        if (!existing) {
          return yield* Effect.fail(
            new BrowserSessionVaultError(`Browser session "${cleanId}" not found.`, 404, "not_found")
          )
        }
        if (existing.status === "revoked") {
          return yield* Effect.fail(
            new BrowserSessionVaultError(
              "Browser session has been revoked.",
              403,
              "session_revoked"
            )
          )
        }
        if (existing.status !== "active") {
          return yield* Effect.fail(
            new BrowserSessionVaultError(
              `Browser session is "${existing.status}" — complete login before acting.`,
              409,
              "session_not_active"
            )
          )
        }

        const nowMs = nowFn()
        if (existing.expiresAtMs !== null && nowMs > existing.expiresAtMs) {
          return yield* Effect.fail(
            new BrowserSessionVaultError("Browser session has expired.", 403, "session_expired")
          )
        }

        const policyOpts = getPolicyOptions()
        const basePolicy = isBrowserOriginAllowedByManagedPolicy(existing.origin, policyOpts)
        if (!basePolicy.allowed) {
          return yield* Effect.fail(
            new BrowserSessionVaultError(basePolicy.reason, 403, "policy_blocked")
          )
        }

        let validatedTargetUrl: string | undefined
        if (action.targetUrl !== undefined && action.targetUrl.trim().length > 0) {
          const urlCheck = validateExternalBrowserUrl(
            action.targetUrl,
            existing.grantedOrigins,
            policyOpts
          )
          if (!urlCheck.ok) {
            return yield* Effect.fail(
              new BrowserSessionVaultError(urlCheck.error, urlCheck.status, urlCheck.code)
            )
          }
          validatedTargetUrl = urlCheck.url
        }

        const classification = classifyBrowserActionRisk({
          ...action,
          ...(validatedTargetUrl !== undefined ? { targetUrl: validatedTargetUrl } : {}),
          sessionOrigin: existing.origin
        })

        // Read-only actions inside granted origin execute immediately.
        if (classification.risk === "read" && !classification.requiresApproval) {
          const touched = yield* backend.touchLastUsed(accountId, existing.sessionId, nowMs)
          return {
            status: "allowed" as const,
            executed: true as const,
            risk: "read" as const,
            requiresApproval: false as const,
            approved: false as const,
            session: touched ?? toPublicRecord(existing),
            classification,
            ...(validatedTargetUrl !== undefined ? { targetUrl: validatedTargetUrl } : {})
          }
        }

        // State-changing / write actions MUST supply a valid single-use approval token!
        const rawApprovalToken = action.approvalToken?.trim() ?? ""
        if (rawApprovalToken.length > 0) {
          const valid = verifyAndConsumeApprovalToken(rawApprovalToken, {
            accountId,
            sessionId: existing.sessionId,
            origin: existing.origin,
            actionKind: classification.normalizedKind,
            nowMs
          })
          if (!valid) {
            return yield* Effect.fail(
              new BrowserSessionVaultError(
                "Invalid, expired, or already-consumed browser action approval token.",
                403,
                "approval_invalid"
              )
            )
          }
          const touched = yield* backend.touchLastUsed(accountId, existing.sessionId, nowMs)
          return {
            status: "allowed" as const,
            executed: true as const,
            risk: "write" as const,
            requiresApproval: true as const,
            approved: true as const,
            session: touched ?? toPublicRecord(existing),
            classification,
            ...(validatedTargetUrl !== undefined ? { targetUrl: validatedTargetUrl } : {})
          }
        }

        // Pause and emit structured ApprovalCard challenge for human confirmation.
        const approvalId = `bap_${randomBytes(8).toString("hex")}`
        const expiresAtMs = nowMs + APPROVAL_TTL_MS
        pendingApprovals.set(approvalId, {
          approvalId,
          accountId,
          sessionId: existing.sessionId,
          origin: existing.origin,
          actionKind: classification.normalizedKind,
          ...(validatedTargetUrl !== undefined ? { targetUrl: validatedTargetUrl } : {}),
          expiresAtMs,
          consumed: false
        })

        const approvalCard: BrowserApprovalCardMetadata = {
          approvalId,
          sessionId: existing.sessionId,
          origin: existing.origin,
          actionKind: classification.normalizedKind,
          summary: classification.summary,
          reason: classification.reason,
          ...(validatedTargetUrl !== undefined ? { targetUrl: validatedTargetUrl } : {}),
          ...(action.selector !== undefined && action.selector.trim().length > 0
            ? { selector: action.selector.trim() }
            : {}),
          ...(action.screenshotDataUrl !== undefined && action.screenshotDataUrl.startsWith("data:image/")
            ? { screenshotDataUrl: action.screenshotDataUrl }
            : {}),
          expiresAtMs
        }

        return {
          status: "approval_required" as const,
          executed: false as const,
          risk: "write" as const,
          requiresApproval: true as const,
          approved: false as const,
          approvalId,
          approvalCard,
          session: toPublicRecord(existing),
          classification,
          ...(validatedTargetUrl !== undefined ? { targetUrl: validatedTargetUrl } : {})
        }
      }),

    approvePendingAction: (accountId, sessionId, approvalId) =>
      Effect.gen(function*() {
        const cleanSessionId = sessionId.trim()
        const cleanApprovalId = approvalId.trim()
        const entry = pendingApprovals.get(cleanApprovalId)
        const nowMs = nowFn()
        if (!entry || entry.consumed || nowMs > entry.expiresAtMs) {
          if (entry && nowMs > entry.expiresAtMs) pendingApprovals.delete(cleanApprovalId)
          return yield* Effect.fail(
            new BrowserSessionVaultError(
              "Pending browser action approval was not found or has expired.",
              404,
              "approval_invalid"
            )
          )
        }
        if (entry.accountId !== accountId || entry.sessionId !== cleanSessionId) {
          return yield* Effect.fail(
            new BrowserSessionVaultError(
              "You do not have permission to approve this browser action.",
              403,
              "forbidden"
            )
          )
        }
        const token = signApprovalToken(entry)
        entry.approvedToken = token
        return {
          approvalId: entry.approvalId,
          approvalToken: token,
          sessionId: entry.sessionId,
          origin: entry.origin,
          actionKind: entry.actionKind,
          expiresAtMs: entry.expiresAtMs
        }
      }),

    revokeSession: (accountId, sessionId) =>
      Effect.gen(function*() {
        const cleanId = sessionId.trim()
        clearApprovalsForSession(accountId, cleanId)
        return yield* backend.revoke(accountId, cleanId, nowFn())
      }),

    wipeAllSessions: (accountId) =>
      Effect.gen(function*() {
        clearApprovalsForAccount(accountId)
        return yield* backend.wipeAll(accountId)
      })
  }
}

export class BrowserSessionVault extends Context.Service<
  BrowserSessionVault,
  BrowserSessionVaultApi
>()("openagents/BrowserSessionVault") {
  static readonly makeEffuseDb = (
    effuseDeps: EffuseDomainDeps & { readonly modeOverride?: "effuse" | "memory" | undefined },
    deps?: BrowserSessionVaultDeps
  ): BrowserSessionVaultApi => buildVault(makeEffuseBackend(effuseDeps), deps)

  static readonly layerEffuseDb = (
    deps?: BrowserSessionVaultDeps
  ): Layer.Layer<BrowserSessionVault, never, Db> =>
    Layer.effect(
      BrowserSessionVault,
      Effect.gen(function*() {
        const db = yield* Db
        const policyOpt = yield* Effect.serviceOption(ManagedPolicy)
        return BrowserSessionVault.makeEffuseDb(
          { db },
          {
            ...deps,
            policy: deps?.policy ?? Option.getOrUndefined(policyOpt)
          }
        )
      })
    )

  static readonly makeMemory = (deps?: BrowserSessionVaultDeps): BrowserSessionVaultApi => {
    const lazy = createLazyMemoryEffuseDeps()
    return BrowserSessionVault.makeEffuseDb(
      {
        db: lazy.db,
        blobRegistry: lazy.blobRegistry,
        modeOverride: "memory"
      },
      deps
    )
  }

  /** @deprecated Legacy RPC shim; production uses `makeEffuseDb`. */
  static readonly makeConvex = (
    client: LegacyRpcClientLike,
    deps?: BrowserSessionVaultDeps
  ): BrowserSessionVaultApi => buildVault(makeConvexBackend(client), deps)

  static readonly makeKeyRingForTests = (secret = "test-browser-vault-secret-0123456789") =>
    makeProviderVaultKeyRing({
      activeVersion: "v1",
      keys: { v1: secret },
      ephemeral: true
    })

  static readonly layerMemory = (
    deps?: BrowserSessionVaultDeps
  ): Layer.Layer<BrowserSessionVault> =>
    Layer.sync(BrowserSessionVault, () => BrowserSessionVault.makeMemory(deps))

  /** @deprecated Legacy RPC layer shim; production uses `layerEffuseDb` / `layerFromEnv`. */
  static readonly layerFromConvexConfig = (
    config: LegacyRpcConfigLike,
    deps?: BrowserSessionVaultDeps
  ): Layer.Layer<BrowserSessionVault> =>
    Layer.sync(BrowserSessionVault, () =>
      BrowserSessionVault.makeConvex(makeStructuralHttpRpcClient(config), deps)
    )

  static readonly layerFromEnv: Layer.Layer<BrowserSessionVault> = Layer.effect(
    BrowserSessionVault,
    Effect.gen(function*() {
      const resolved = yield* resolveEffuseDbFromEnvOrContext()
      const policyOpt = yield* Effect.serviceOption(ManagedPolicy)
      const cdpCfg = yield* workspaceBrowserCdpEnvConfig.pipe(Effect.orDie)
      const deps: BrowserSessionVaultDeps = {
        keyRing: buildProviderVaultKeyRingFromEnv(process.env),
        ...(cdpCfg.allowLoopbackHttpsForTest ? { allowLoopbackHttpsForTest: true } : {}),
        ...(Option.isSome(policyOpt) ? { policy: policyOpt.value } : {})
      }
      return BrowserSessionVault.makeEffuseDb(
        {
          db: resolved.db,
          blobRegistry: resolved.blobRegistry,
          liveQueryInvalidator: resolved.liveQueryInvalidator,
          modeOverride: resolved.mode
        },
        deps
      )
    })
  )
}
