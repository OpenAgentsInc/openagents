import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual
} from "node:crypto"
import { Context, Effect, Layer, Option } from "effect"
import {
  classifyEmailForTriage,
  CONSUMER_OAUTH_PROVIDERS,
  isConsumerOAuthProviderKind,
  normalizeEmailAddress,
  type CalendarEventSummary,
  type ConsumerAppConnectionRecord,
  type ConsumerOAuthProviderKind,
  type EmailDraftRecord,
  type EmailMessageSummary,
  type EmailPriority,
  type EmailThreadDetail,
  type EmailTriagePushDispatch,
  type EmailTriageResult,
  type WorkspaceNoteDetail,
  type WorkspaceNoteSummary
} from "@openagentsinc/shared/consumer-oauth.ts"
import { MobilePushService, type MobilePushServiceApi } from "./MobilePushService.ts"
import {
  buildProviderVaultKeyRingFromEnv,
  makeProviderVaultKeyRing,
  type ProviderVaultKeyRing
} from "./ProviderVaultCrypto.ts"

/**
 * 1-Click Consumer OAuth Connectors & Conversational Email Triage / Draft-for-Approval
 * Service (#51 / ADE-3).
 *
 * Security & Safety Invariants:
 *  1. Pre-registered OAuth 2.1 + PKCE `S256` + single-use anti-CSRF `state` bound to
 *     `(accountId, provider)` with strict TTL enforcement.
 *  2. AES-256-GCM token vault reusing `ProviderVaultCrypto.ts` key ring with AAD strictly
 *     bound to `oa-consumer-oauth:v1:${accountId}:${provider}`. Cross-account or
 *     cross-provider decryption ALWAYS fails authentication.
 *  3. Zero token leakage: access tokens, refresh tokens, PKCE verifiers, and ciphertexts
 *     NEVER appear in `ConsumerAppConnectionRecord`, API responses, transcripts, or errors.
 *  4. Permanent wipe on revoke: `revokeConnection` erases encrypted token ciphertext and
 *     invalidates all pending approval tokens for that connection.
 *  5. IRONCLAD APPROVAL INVARIANT: Agents may read/triage/draft autonomously, NEVER send
 *     an email or create external mutations (`approveAndSendDraft`, `createCalendarEvent`,
 *     `appendNote`) without an explicit, single-use, HMAC-signed user approval token
 *     bound to `(accountId, targetId)`. Replayed, forged, or cross-account tokens fail closed.
 */

export type ConsumerOAuthErrorCode =
  | "invalid_input"
  | "invalid_provider"
  | "invalid_url"
  | "oauth_state_mismatch"
  | "oauth_state_expired"
  | "oauth_exchange_failed"
  | "not_connected"
  | "not_found"
  | "forbidden"
  | "approval_required"
  | "approval_invalid"
  | "approval_replayed"
  | "draft_already_resolved"
  | "encrypt_failed"
  | "decrypt_failed"
  | "upstream_error"

export class ConsumerOAuthError {
  readonly _tag = "ConsumerOAuthError"
  readonly status: number
  readonly code: ConsumerOAuthErrorCode
  readonly message: string

  constructor(
    message: string,
    status = 500,
    code: ConsumerOAuthErrorCode = "upstream_error"
  ) {
    this.message = message
    this.status = status
    this.code = code
  }
}

export interface ConsumerOAuthTokenBundle {
  readonly version: 1
  readonly accessToken: string
  readonly refreshToken?: string | undefined
  readonly tokenType: string
  readonly scope: string
  readonly obtainedAtMs: number
  readonly expiresAtMs: number | null
}

export interface ConsumerOAuthAad {
  readonly accountId: string
  readonly provider: ConsumerOAuthProviderKind
}

export interface EncryptedConsumerOAuthBlob {
  readonly ciphertextEnc: string
  readonly keyVersion: string
}

export interface StartConsumerOAuthOptions {
  readonly scopes?: ReadonlyArray<string> | undefined
  readonly redirectUri?: string | undefined
  readonly publicOrigin?: string | undefined
  readonly accountHint?: string | undefined
  readonly returnTo?: string | undefined
}

export interface ConsumerOAuthUrlElicitation {
  readonly mode: "url"
  readonly elicitationId: string
  readonly url: string
  readonly host: string
  readonly message: string
}

export interface StartConsumerOAuthResult {
  readonly provider: ConsumerOAuthProviderKind
  readonly displayName: string
  readonly authorizeUrl: string
  readonly state: string
  readonly codeChallengeMethod: "S256"
  readonly scopes: ReadonlyArray<string>
  readonly expiresAtMs: number
  readonly elicitation: ConsumerOAuthUrlElicitation
}

export interface CompleteConsumerOAuthInput {
  readonly provider?: ConsumerOAuthProviderKind | undefined
  readonly state: string
  readonly code: string
}

export interface IssuedApprovalToken {
  readonly kind: "email_draft" | "calendar_create" | "notes_append"
  readonly targetId: string
  readonly approvalToken: string
  readonly approvalTokenHash: string
  readonly expiresAtMs: number
}

export interface CreateDraftInput {
  readonly to: string
  readonly cc?: string | undefined
  readonly subject: string
  readonly body: string
  readonly inReplyToThreadId?: string | undefined
  readonly priority?: EmailPriority | undefined
}

export interface ListInboxOptions {
  readonly query?: string | undefined
  readonly limit?: number | undefined
  readonly unreadOnly?: boolean | undefined
}

export interface ListCalendarEventsOptions {
  readonly timeMinIso?: string | undefined
  readonly timeMaxIso?: string | undefined
  readonly limit?: number | undefined
}

export interface CreateCalendarEventInput {
  readonly title: string
  readonly startIso: string
  readonly endIso: string
  readonly description?: string | undefined
  readonly location?: string | undefined
  readonly attendees?: ReadonlyArray<string> | undefined
  readonly approvalToken?: string | undefined
}

export type CreateCalendarEventResult =
  | {
      readonly status: "approval_required"
      readonly executed: false
      readonly approvalId: string
      readonly summary: string
    }
  | {
      readonly status: "created"
      readonly executed: true
      readonly event: CalendarEventSummary
    }

export interface AppendNoteInput {
  readonly noteId: string
  readonly content: string
  readonly approvalToken?: string | undefined
}

export type AppendNoteResult =
  | {
      readonly status: "approval_required"
      readonly executed: false
      readonly approvalId: string
      readonly summary: string
    }
  | {
      readonly status: "appended"
      readonly executed: true
      readonly note: WorkspaceNoteDetail
    }

export interface RunEmailTriageOptions {
  readonly vipSenders?: ReadonlyArray<string> | undefined
  readonly priorityKeywords?: ReadonlyArray<string> | undefined
  readonly maxMessages?: number | undefined
  readonly conversationId?: string | undefined
  readonly includeActionableDrafts?: boolean | undefined
}

export interface SeededAccountWorkspaceData {
  readonly messages?: ReadonlyArray<EmailMessageSummary> | undefined
  readonly threads?: ReadonlyArray<EmailThreadDetail> | undefined
  readonly calendarEvents?: ReadonlyArray<CalendarEventSummary> | undefined
  readonly notes?: ReadonlyArray<WorkspaceNoteDetail> | undefined
}

export interface ConsumerOAuthServiceOptions {
  readonly keyRing?: ProviderVaultKeyRing | undefined
  readonly approvalSecret?: string | undefined
  readonly mobilePush?: MobilePushServiceApi | undefined
  readonly fetchImpl?: typeof globalThis.fetch | undefined
  readonly publicOrigin?: string | undefined
  readonly now?: (() => number) | undefined
  readonly clientIds?: Partial<Record<ConsumerOAuthProviderKind, string>> | undefined
  readonly clientSecrets?: Partial<Record<ConsumerOAuthProviderKind, string>> | undefined
  readonly seedData?: Readonly<Record<string, SeededAccountWorkspaceData>> | undefined
}

export interface ConsumerOAuthServiceApi {
  readonly mode: "memory"
  readonly startOAuthConnect: (
    accountId: string,
    provider: ConsumerOAuthProviderKind,
    opts?: StartConsumerOAuthOptions
  ) => Effect.Effect<StartConsumerOAuthResult, ConsumerOAuthError>
  readonly completeOAuthCallback: (
    accountId: string,
    input: CompleteConsumerOAuthInput
  ) => Effect.Effect<ConsumerAppConnectionRecord, ConsumerOAuthError>
  readonly listConnections: (
    accountId: string
  ) => Effect.Effect<ReadonlyArray<ConsumerAppConnectionRecord>, ConsumerOAuthError>
  readonly revokeConnection: (
    accountId: string,
    provider: ConsumerOAuthProviderKind
  ) => Effect.Effect<{ readonly provider: ConsumerOAuthProviderKind; readonly revoked: boolean }, ConsumerOAuthError>
  readonly hasEncryptedTokenCiphertext: (
    accountId: string,
    provider: ConsumerOAuthProviderKind
  ) => Effect.Effect<boolean, ConsumerOAuthError>

  // Mail & Draft-for-Approval Loop
  readonly listInbox: (
    accountId: string,
    opts?: ListInboxOptions
  ) => Effect.Effect<ReadonlyArray<EmailMessageSummary>, ConsumerOAuthError>
  readonly readThread: (
    accountId: string,
    threadId: string
  ) => Effect.Effect<EmailThreadDetail, ConsumerOAuthError>
  readonly listDrafts: (
    accountId: string,
    opts?: { readonly status?: EmailDraftRecord["status"] | undefined }
  ) => Effect.Effect<ReadonlyArray<EmailDraftRecord>, ConsumerOAuthError>
  readonly createDraft: (
    accountId: string,
    input: CreateDraftInput
  ) => Effect.Effect<EmailDraftRecord, ConsumerOAuthError>
  readonly issueDraftApprovalToken: (
    accountId: string,
    draftId: string
  ) => Effect.Effect<IssuedApprovalToken, ConsumerOAuthError>
  readonly approveAndSendDraft: (
    accountId: string,
    draftId: string,
    approvalToken: string
  ) => Effect.Effect<
    { readonly draft: EmailDraftRecord; readonly sent: true; readonly providerMessageId: string },
    ConsumerOAuthError
  >
  readonly updateDraftBody: (
    accountId: string,
    draftId: string,
    body: string
  ) => Effect.Effect<EmailDraftRecord, ConsumerOAuthError>
  readonly snoozeDraft: (
    accountId: string,
    draftId: string,
    snoozedUntilMs?: number | undefined
  ) => Effect.Effect<EmailDraftRecord, ConsumerOAuthError>
  readonly archiveDraft: (
    accountId: string,
    draftId: string
  ) => Effect.Effect<EmailDraftRecord, ConsumerOAuthError>
  readonly rejectDraft: (
    accountId: string,
    draftId: string
  ) => Effect.Effect<EmailDraftRecord, ConsumerOAuthError>
  readonly runEmailTriage: (
    accountId: string,
    opts?: RunEmailTriageOptions
  ) => Effect.Effect<EmailTriageResult, ConsumerOAuthError>

  // Calendar (approval-gated writes)
  readonly listCalendarEvents: (
    accountId: string,
    opts?: ListCalendarEventsOptions
  ) => Effect.Effect<ReadonlyArray<CalendarEventSummary>, ConsumerOAuthError>
  readonly createCalendarEvent: (
    accountId: string,
    input: CreateCalendarEventInput
  ) => Effect.Effect<CreateCalendarEventResult, ConsumerOAuthError>

  // Notes (approval-gated writes)
  readonly searchNotes: (
    accountId: string,
    query: string,
    opts?: { readonly limit?: number | undefined }
  ) => Effect.Effect<ReadonlyArray<WorkspaceNoteSummary>, ConsumerOAuthError>
  readonly readNote: (
    accountId: string,
    noteId: string
  ) => Effect.Effect<WorkspaceNoteDetail, ConsumerOAuthError>
  readonly appendNote: (
    accountId: string,
    input: AppendNoteInput
  ) => Effect.Effect<AppendNoteResult, ConsumerOAuthError>

  // Generic approval minting for non-draft mutations (`calendar_create`, `notes_append`)
  readonly approvePendingMutation: (
    accountId: string,
    approvalId: string
  ) => Effect.Effect<IssuedApprovalToken, ConsumerOAuthError>

  // Test/runtime seeding helper for deterministic mockable provider data
  readonly seedWorkspaceData: (
    accountId: string,
    data: SeededAccountWorkspaceData
  ) => Effect.Effect<void>
}

// ---- Cryptographic Primitives (AES-256-GCM + AAD & Single-Use HMAC Approval Tokens) ----

const KEY_VERSION_RE = /^[a-zA-Z0-9._-]{1,32}$/
const APPROVAL_TOKEN_PREFIX = "oa_appr1"
const OAUTH_PENDING_TTL_MS = 10 * 60 * 1000
const APPROVAL_TOKEN_TTL_MS = 10 * 60 * 1000
const DEFAULT_SNOOZE_MS = 4 * 60 * 60 * 1000

const sha256Hex = (value: string): string =>
  createHash("sha256").update(value, "utf8").digest("hex")

export const computePkceChallengeS256 = (verifier: string): string =>
  createHash("sha256").update(verifier, "ascii").digest("base64url")

/**
 * Builds strict AES-256-GCM AAD bound to `oa-consumer-oauth:v1:${accountId}:${provider}`.
 * Cross-account or cross-provider decryption ALWAYS fails authentication.
 */
export const buildConsumerOAuthAad = (aad: ConsumerOAuthAad): Buffer => {
  const accountId = aad.accountId.trim()
  const provider = aad.provider.trim()
  if (accountId.length === 0 || !isConsumerOAuthProviderKind(provider)) {
    throw new ConsumerOAuthError(
      "Consumer OAuth AAD requires a non-empty accountId and valid provider.",
      400,
      "invalid_input"
    )
  }
  return Buffer.from(`oa-consumer-oauth:v1:${accountId}:${provider}`, "utf8")
}

export const encryptConsumerOAuthTokenBundle = (
  ring: ProviderVaultKeyRing,
  aad: ConsumerOAuthAad,
  bundle: ConsumerOAuthTokenBundle
): EncryptedConsumerOAuthBlob => {
  const keyVersion = ring.activeVersion
  const aesKey = ring.keys.get(keyVersion)
  if (!aesKey) {
    throw new ConsumerOAuthError(
      `Consumer OAuth vault keyVersion "${keyVersion}" is unavailable.`,
      500,
      "encrypt_failed"
    )
  }
  const aadBuf = buildConsumerOAuthAad(aad)
  try {
    const iv = randomBytes(12)
    const cipher = createCipheriv("aes-256-gcm", aesKey, iv)
    cipher.setAAD(aadBuf)
    const plaintext = Buffer.from(JSON.stringify(bundle), "utf8")
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
    const tag = cipher.getAuthTag()
    return {
      keyVersion,
      ciphertextEnc: `${keyVersion}:${iv.toString("base64url")}:${tag.toString("base64url")}:${ciphertext.toString("base64url")}`
    }
  } catch (err) {
    if (err instanceof ConsumerOAuthError) throw err
    throw new ConsumerOAuthError(
      "Failed to encrypt consumer OAuth token bundle.",
      500,
      "encrypt_failed"
    )
  }
}

export const decryptConsumerOAuthTokenBundle = (
  ring: ProviderVaultKeyRing,
  aad: ConsumerOAuthAad,
  ciphertextEnc: string
): ConsumerOAuthTokenBundle => {
  const parts = ciphertextEnc.split(":")
  if (parts.length !== 4) {
    throw new ConsumerOAuthError(
      "Malformed encrypted consumer OAuth token envelope.",
      403,
      "decrypt_failed"
    )
  }
  const [keyVersion, ivB64, tagB64, ctB64] = parts as [string, string, string, string]
  if (!KEY_VERSION_RE.test(keyVersion)) {
    throw new ConsumerOAuthError(
      "Invalid keyVersion in consumer OAuth token envelope.",
      403,
      "decrypt_failed"
    )
  }
  const aesKey = ring.keys.get(keyVersion)
  if (!aesKey) {
    throw new ConsumerOAuthError(
      `Consumer OAuth vault keyVersion "${keyVersion}" is not loaded.`,
      403,
      "decrypt_failed"
    )
  }
  const iv = Buffer.from(ivB64, "base64url")
  const tag = Buffer.from(tagB64, "base64url")
  const ciphertext = Buffer.from(ctB64, "base64url")
  if (iv.length !== 12 || tag.length !== 16) {
    throw new ConsumerOAuthError(
      "Invalid IV or authentication tag length in consumer OAuth envelope.",
      403,
      "decrypt_failed"
    )
  }
  const aadBuf = buildConsumerOAuthAad(aad)
  try {
    const decipher = createDecipheriv("aes-256-gcm", aesKey, iv)
    decipher.setAAD(aadBuf)
    decipher.setAuthTag(tag)
    const plaintext = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final()
    ]).toString("utf8")
    const parsed = JSON.parse(plaintext) as ConsumerOAuthTokenBundle
    if (!parsed || parsed.version !== 1 || typeof parsed.accessToken !== "string") {
      throw new Error("Invalid decrypted token bundle")
    }
    return parsed
  } catch {
    throw new ConsumerOAuthError(
      "Failed to decrypt or authenticate consumer OAuth token bundle.",
      403,
      "decrypt_failed"
    )
  }
}

interface ApprovalTokenPayload {
  readonly v: 1
  readonly kind: "email_draft" | "calendar_create" | "notes_append"
  readonly accountId: string
  readonly targetId: string
  readonly nonce: string
  readonly iat: number
  readonly exp: number
}

const signSingleUseApprovalToken = (
  secret: Buffer,
  payload: ApprovalTokenPayload
): string => {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")
  const sig = createHmac("sha256", secret)
    .update(`${APPROVAL_TOKEN_PREFIX}.${encoded}`)
    .digest("base64url")
  return `${APPROVAL_TOKEN_PREFIX}.${encoded}.${sig}`
}

const verifySingleUseApprovalTokenSignature = (
  secret: Buffer,
  rawToken: string,
  expected: {
    readonly kind: ApprovalTokenPayload["kind"]
    readonly accountId: string
    readonly targetId: string
    readonly nowMs: number
  }
): ApprovalTokenPayload | null => {
  const trimmed = rawToken.trim()
  if (!trimmed.startsWith(`${APPROVAL_TOKEN_PREFIX}.`)) return null
  const parts = trimmed.split(".")
  if (parts.length !== 3 || parts[0] !== APPROVAL_TOKEN_PREFIX) return null
  const encoded = parts[1]!
  const actualSig = parts[2]!
  const expectedSig = createHmac("sha256", secret)
    .update(`${APPROVAL_TOKEN_PREFIX}.${encoded}`)
    .digest("base64url")
  const a = Buffer.from(actualSig)
  const b = Buffer.from(expectedSig)
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null
  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8")
    ) as Partial<ApprovalTokenPayload>
    if (
      parsed.v !== 1 ||
      parsed.kind !== expected.kind ||
      parsed.accountId !== expected.accountId ||
      parsed.targetId !== expected.targetId ||
      typeof parsed.nonce !== "string" ||
      parsed.nonce.length === 0 ||
      typeof parsed.exp !== "number" ||
      expected.nowMs >= parsed.exp
    ) {
      return null
    }
    return parsed as ApprovalTokenPayload
  } catch {
    return null
  }
}

const timingSafeStringEquals = (a: string, b: string): boolean => {
  const ba = Buffer.from(a, "utf8")
  const bb = Buffer.from(b, "utf8")
  return ba.length === bb.length && timingSafeEqual(ba, bb)
}

// ---- URL Validation (ACP URL-mode elicitation safe) ----

const assertSafeHttpsAuthorizeUrl = (rawUrl: string): { readonly url: string; readonly host: string } => {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new ConsumerOAuthError("Invalid OAuth authorize URL.", 400, "invalid_url")
  }
  if (parsed.protocol !== "https:") {
    throw new ConsumerOAuthError(
      "OAuth authorize URL must use https://.",
      400,
      "invalid_url"
    )
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new ConsumerOAuthError(
      "OAuth authorize URL must not embed credentials.",
      400,
      "invalid_url"
    )
  }
  const host = parsed.hostname.toLowerCase()
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host.startsWith("169.254.") ||
    host.startsWith("10.") ||
    host.startsWith("192.168.")
  ) {
    throw new ConsumerOAuthError(
      `Disallowed internal authorize host "${host}".`,
      400,
      "invalid_url"
    )
  }
  return { url: parsed.toString(), host: parsed.host }
}

// ---- Internal State Records ----

interface PendingConsumerOAuthTx {
  readonly state: string
  readonly accountId: string
  readonly provider: ConsumerOAuthProviderKind
  readonly codeVerifier: string
  readonly redirectUri: string
  readonly requestedScopes: ReadonlyArray<string>
  readonly clientId: string
  readonly accountHint?: string | undefined
  readonly createdAtMs: number
  readonly expiresAtMs: number
}

interface StoredConsumerConnection {
  readonly connectionId: string
  readonly accountId: string
  readonly provider: ConsumerOAuthProviderKind
  readonly displayName: string
  readonly accountLabel: string
  readonly grantedScopes: ReadonlyArray<string>
  readonly status: ConsumerAppConnectionRecord["status"]
  readonly connectedAtMs: number
  readonly expiresAtMs: number | null
  // STRICTLY INTERNAL — never copied to `ConsumerAppConnectionRecord`!
  readonly ciphertextEnc?: string | undefined
  readonly keyVersion?: string | undefined
}

interface PendingMutationChallenge {
  readonly approvalId: string
  readonly kind: "calendar_create" | "notes_append"
  readonly accountId: string
  readonly targetId: string
  readonly summary: string
  readonly createdAtMs: number
  readonly expiresAtMs: number
  readonly issuedTokenHash?: string | undefined
}

const toPublicConnection = (row: StoredConsumerConnection): ConsumerAppConnectionRecord => ({
  connectionId: row.connectionId,
  accountId: row.accountId,
  provider: row.provider,
  displayName: row.displayName,
  accountLabel: row.accountLabel,
  grantedScopes: [...row.grantedScopes],
  status: row.status,
  connectedAtMs: row.connectedAtMs,
  expiresAtMs: row.expiresAtMs
})

const makeDefaultReplyBody = (message: EmailMessageSummary, priority: EmailPriority): string => {
  const senderLabel = message.fromName?.trim() || normalizeEmailAddress(message.from).split("@")[0] || "there"
  if (priority === "vip") {
    return `Hi ${senderLabel},\n\nThanks for reaching out regarding "${message.subject}". I've reviewed your note and will follow up with concrete next steps shortly.\n\nBest,`
  }
  return `Hi ${senderLabel},\n\nThanks for your email about "${message.subject}". I'm on it and will get back to you soon.\n\nBest,`
}

const resolveEnvClientId = (
  provider: ConsumerOAuthProviderKind,
  overrides?: Partial<Record<ConsumerOAuthProviderKind, string>>
): string => {
  const explicit = overrides?.[provider]?.trim()
  if (explicit && explicit.length > 0) return explicit
  const envKey =
    provider === "google_workspace"
      ? "OA_GOOGLE_OAUTH_CLIENT_ID"
      : provider === "slack"
        ? "OA_SLACK_OAUTH_CLIENT_ID"
        : "OA_NOTION_OAUTH_CLIENT_ID"
  const fromEnv = (process.env[envKey] ?? "").trim()
  return fromEnv.length > 0 ? fromEnv : `oa_prereg_${provider}`
}

const resolveEnvClientSecret = (
  provider: ConsumerOAuthProviderKind,
  overrides?: Partial<Record<ConsumerOAuthProviderKind, string>>
): string | undefined => {
  const explicit = overrides?.[provider]?.trim()
  if (explicit && explicit.length > 0) return explicit
  const envKey =
    provider === "google_workspace"
      ? "OA_GOOGLE_OAUTH_CLIENT_SECRET"
      : provider === "slack"
        ? "OA_SLACK_OAUTH_CLIENT_SECRET"
        : "OA_NOTION_OAUTH_CLIENT_SECRET"
  const fromEnv = (process.env[envKey] ?? "").trim()
  return fromEnv.length > 0 ? fromEnv : undefined
}

const parseScopes = (raw: unknown, fallback: ReadonlyArray<string>): ReadonlyArray<string> => {
  if (typeof raw === "string" && raw.trim().length > 0) {
    return raw
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
  }
  if (Array.isArray(raw)) {
    const clean = raw
      .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
      .map((s) => s.trim())
    if (clean.length > 0) return clean
  }
  return [...fallback]
}

// ---- Implementation ----

const makeMemoryConsumerOAuthService = (
  opts?: ConsumerOAuthServiceOptions
): ConsumerOAuthServiceApi => {
  const ring = opts?.keyRing ?? buildProviderVaultKeyRingFromEnv()
  const activeAesKey = ring.keys.get(ring.activeVersion)
  const approvalSecret = createHash("sha256")
    .update(
      opts?.approvalSecret ??
        (activeAesKey ? activeAesKey.toString("hex") : "oa-consumer-oauth-approval-dev")
    )
    .update(":oa-consumer-approval:v1")
    .digest()
  const now = opts?.now ?? (() => Date.now())
  const fetchFn = opts?.fetchImpl
  const defaultPublicOrigin = (
    opts?.publicOrigin ??
    process.env["OA_PUBLIC_ORIGIN"] ??
    "https://openagents.com"
  )
    .trim()
    .replace(/\/+$/, "")

  const connectionsByKey = new Map<string, StoredConsumerConnection>()
  const pendingTxByState = new Map<string, PendingConsumerOAuthTx>()
  const draftsByKey = new Map<string, EmailDraftRecord>()
  // Maps `draftId` -> hash of an explicitly USER-APPROVED single-use token (never set by createDraft!)
  const userApprovedDraftHash = new Map<string, string>()
  const pendingMutationsById = new Map<string, PendingMutationChallenge>()
  const consumedTokenHashes = new Set<string>()

  // Per-account workspace data (used when seeded or as deterministic adapter store alongside fetch)
  const inboxByAccount = new Map<string, Array<EmailMessageSummary>>()
  const threadsByAccount = new Map<string, Map<string, EmailThreadDetail>>()
  const calendarByAccount = new Map<string, Array<CalendarEventSummary>>()
  const notesByAccount = new Map<string, Map<string, WorkspaceNoteDetail>>()
  const sentEmailsLogByAccount = new Map<
    string,
    Array<{ readonly draftId: string; readonly providerMessageId: string; readonly sentAtMs: number }>
  >()

  const connKey = (accountId: string, provider: ConsumerOAuthProviderKind): string =>
    `${accountId.trim()}\u0000${provider}`
  const draftKey = (accountId: string, draftId: string): string =>
    `${accountId.trim()}\u0000${draftId.trim()}`

  const seedAccountSync = (accountId: string, data: SeededAccountWorkspaceData): void => {
    const cleanAcct = accountId.trim()
    if (data.messages) {
      inboxByAccount.set(cleanAcct, [...data.messages])
    }
    if (data.threads) {
      const m = new Map<string, EmailThreadDetail>()
      for (const th of data.threads) m.set(th.threadId, th)
      threadsByAccount.set(cleanAcct, m)
    }
    if (data.calendarEvents) {
      calendarByAccount.set(cleanAcct, [...data.calendarEvents])
    }
    if (data.notes) {
      const m = new Map<string, WorkspaceNoteDetail>()
      for (const note of data.notes) m.set(note.noteId, note)
      notesByAccount.set(cleanAcct, m)
    }
  }

  if (opts?.seedData) {
    for (const [acct, data] of Object.entries(opts.seedData)) {
      seedAccountSync(acct, data)
    }
  }

  const requireConnectedProvider = (
    accountId: string,
    provider: ConsumerOAuthProviderKind
  ): Effect.Effect<
    { readonly connection: StoredConsumerConnection; readonly tokens: ConsumerOAuthTokenBundle },
    ConsumerOAuthError
  > =>
    Effect.suspend(() => {
      const cleanAcct = accountId.trim()
      const row = connectionsByKey.get(connKey(cleanAcct, provider))
      if (!row || row.status !== "connected" || !row.ciphertextEnc) {
        const desc = CONSUMER_OAUTH_PROVIDERS[provider]
        return Effect.fail(
          new ConsumerOAuthError(
            `${desc.shortLabel} is not connected for this account. Ask the user to complete 1-click OAuth first.`,
            403,
            "not_connected"
          )
        )
      }
      try {
        const tokens = decryptConsumerOAuthTokenBundle(
          ring,
          { accountId: cleanAcct, provider },
          row.ciphertextEnc
        )
        return Effect.succeed({ connection: row, tokens })
      } catch (err) {
        if (err instanceof ConsumerOAuthError) return Effect.fail(err)
        return Effect.fail(
          new ConsumerOAuthError(
            "Unable to decrypt stored OAuth token bundle.",
            403,
            "decrypt_failed"
          )
        )
      }
    })

  const requireNotesProvider = (
    accountId: string
  ): Effect.Effect<
    { readonly connection: StoredConsumerConnection; readonly tokens: ConsumerOAuthTokenBundle },
    ConsumerOAuthError
  > =>
    requireConnectedProvider(accountId, "notion").pipe(
      Effect.catch(() => requireConnectedProvider(accountId, "google_workspace"))
    )

  const createDraftInternal = (
    accountId: string,
    input: CreateDraftInput
  ): Effect.Effect<EmailDraftRecord, ConsumerOAuthError> =>
    Effect.gen(function*() {
      const cleanAcct = accountId.trim()
      const to = input.to.trim()
      const subject = input.subject.trim()
      const body = input.body.trim()
      if (cleanAcct.length === 0) {
        return yield* Effect.fail(
          new ConsumerOAuthError("accountId is required.", 400, "invalid_input")
        )
      }
      if (to.length === 0 || !to.includes("@")) {
        return yield* Effect.fail(
          new ConsumerOAuthError("A valid recipient email address ('to') is required.", 400, "invalid_input")
        )
      }
      if (subject.length === 0) {
        return yield* Effect.fail(
          new ConsumerOAuthError("Draft subject is required.", 400, "invalid_input")
        )
      }
      if (body.length === 0) {
        return yield* Effect.fail(
          new ConsumerOAuthError("Draft body is required.", 400, "invalid_input")
        )
      }

      const { connection } = yield* requireConnectedProvider(cleanAcct, "google_workspace")
      const nowMs = now()
      const draftId = `edraft_${randomBytes(10).toString("hex")}`
      // Store an initial pending challenge digest — NOT a usable approval token!
      // A usable single-use approval token is ONLY minted by explicit user approval (`issueDraftApprovalToken`).
      const pendingChallengeDigest = sha256Hex(
        `pending:${cleanAcct}:${draftId}:${randomBytes(16).toString("hex")}`
      )

      const draft: EmailDraftRecord = {
        draftId,
        accountId: cleanAcct,
        connectionId: connection.connectionId,
        to,
        ...(input.cc && input.cc.trim().length > 0 ? { cc: input.cc.trim() } : {}),
        subject,
        body,
        ...(input.inReplyToThreadId && input.inReplyToThreadId.trim().length > 0
          ? { inReplyToThreadId: input.inReplyToThreadId.trim() }
          : {}),
        priority: input.priority ?? "actionable",
        status: "pending_approval",
        approvalTokenHash: pendingChallengeDigest,
        createdAtMs: nowMs
      }
      draftsByKey.set(draftKey(cleanAcct, draftId), draft)
      return draft
    })

  const issueDraftApprovalTokenInternal = (
    accountId: string,
    draftId: string
  ): Effect.Effect<IssuedApprovalToken, ConsumerOAuthError> =>
    Effect.suspend(() => {
      const cleanAcct = accountId.trim()
      const cleanId = draftId.trim()
      const draft = draftsByKey.get(draftKey(cleanAcct, cleanId))
      if (!draft) {
        return Effect.fail(
          new ConsumerOAuthError(`Email draft "${cleanId}" was not found.`, 404, "not_found")
        )
      }
      if (draft.status !== "pending_approval") {
        return Effect.fail(
          new ConsumerOAuthError(
            `Email draft "${cleanId}" is already ${draft.status} and cannot be approved.`,
            409,
            "draft_already_resolved"
          )
        )
      }
      const nowMs = now()
      const expiresAtMs = nowMs + APPROVAL_TOKEN_TTL_MS
      const approvalToken = signSingleUseApprovalToken(approvalSecret, {
        v: 1,
        kind: "email_draft",
        accountId: cleanAcct,
        targetId: cleanId,
        nonce: randomBytes(16).toString("base64url"),
        iat: nowMs,
        exp: expiresAtMs
      })
      const approvalTokenHash = sha256Hex(approvalToken)
      draftsByKey.set(draftKey(cleanAcct, cleanId), {
        ...draft,
        approvalTokenHash
      })
      userApprovedDraftHash.set(draftKey(cleanAcct, cleanId), approvalTokenHash)
      return Effect.succeed({
        kind: "email_draft" as const,
        targetId: cleanId,
        approvalToken,
        approvalTokenHash,
        expiresAtMs
      })
    })

  const verifyAndConsumeMutationToken = (optsCheck: {
    readonly kind: "calendar_create" | "notes_append"
    readonly accountId: string
    readonly targetId: string
    readonly approvalToken: string
  }): Effect.Effect<void, ConsumerOAuthError> =>
    Effect.suspend(() => {
      const tokenHash = sha256Hex(optsCheck.approvalToken.trim())
      if (consumedTokenHashes.has(tokenHash)) {
        return Effect.fail(
          new ConsumerOAuthError(
            "Approval token has already been used (single-use replay rejected).",
            403,
            "approval_replayed"
          )
        )
      }
      const verified = verifySingleUseApprovalTokenSignature(
        approvalSecret,
        optsCheck.approvalToken,
        {
          kind: optsCheck.kind,
          accountId: optsCheck.accountId,
          targetId: optsCheck.targetId,
          nowMs: now()
        }
      )
      if (!verified) {
        return Effect.fail(
          new ConsumerOAuthError(
            "Invalid, expired, or mismatched single-use approval token.",
            403,
            "approval_invalid"
          )
        )
      }
      // Verify it matches an explicitly user-approved pending challenge
      let matchedId: string | null = null
      for (const [id, challenge] of pendingMutationsById) {
        if (
          challenge.accountId === optsCheck.accountId &&
          challenge.kind === optsCheck.kind &&
          challenge.targetId === optsCheck.targetId &&
          challenge.issuedTokenHash !== undefined &&
          timingSafeStringEquals(challenge.issuedTokenHash, tokenHash)
        ) {
          matchedId = id
          break
        }
      }
      if (!matchedId) {
        return Effect.fail(
          new ConsumerOAuthError(
            "Approval token does not match an explicitly approved pending mutation.",
            403,
            "approval_invalid"
          )
        )
      }
      consumedTokenHashes.add(tokenHash)
      pendingMutationsById.delete(matchedId)
      return Effect.void
    })

  return ConsumerOAuthService.of({
    mode: "memory",

    startOAuthConnect: (accountId, provider, connectOpts) =>
      Effect.suspend(() => {
        const cleanAcct = accountId.trim()
        if (cleanAcct.length === 0) {
          return Effect.fail(
            new ConsumerOAuthError("accountId is required.", 400, "invalid_input")
          )
        }
        if (!isConsumerOAuthProviderKind(provider)) {
          return Effect.fail(
            new ConsumerOAuthError(
              `Unsupported consumer OAuth provider "${String(provider)}".`,
              400,
              "invalid_provider"
            )
          )
        }

        const descriptor = CONSUMER_OAUTH_PROVIDERS[provider]
        const nowMs = now()
        const origin = (connectOpts?.publicOrigin ?? defaultPublicOrigin)
          .trim()
          .replace(/\/+$/, "")
        const redirectUri =
          connectOpts?.redirectUri?.trim() || `${origin}/api/consumer-apps/${provider}/callback`

        const scopes =
          connectOpts?.scopes && connectOpts.scopes.length > 0
            ? Array.from(
                new Set(connectOpts.scopes.map((s) => s.trim()).filter((s) => s.length > 0))
              )
            : [...descriptor.defaultScopes]

        const clientId = resolveEnvClientId(provider, opts?.clientIds)
        const codeVerifier = randomBytes(32).toString("base64url")
        const codeChallenge = computePkceChallengeS256(codeVerifier)
        const state = randomBytes(24).toString("base64url")
        const expiresAtMs = nowMs + OAUTH_PENDING_TTL_MS

        const authUrl = new URL(descriptor.authorizeEndpoint)
        authUrl.searchParams.set("response_type", "code")
        authUrl.searchParams.set("client_id", clientId)
        authUrl.searchParams.set("redirect_uri", redirectUri)
        authUrl.searchParams.set("scope", scopes.join(" "))
        authUrl.searchParams.set("state", state)
        authUrl.searchParams.set("code_challenge", codeChallenge)
        authUrl.searchParams.set("code_challenge_method", "S256")
        if (provider === "google_workspace") {
          authUrl.searchParams.set("access_type", "offline")
          authUrl.searchParams.set("prompt", "consent")
        }
        if (provider === "notion") {
          authUrl.searchParams.set("owner", "user")
        }
        if (connectOpts?.accountHint && connectOpts.accountHint.trim().length > 0) {
          authUrl.searchParams.set("login_hint", connectOpts.accountHint.trim())
        }

        let validated: { readonly url: string; readonly host: string }
        try {
          validated = assertSafeHttpsAuthorizeUrl(authUrl.toString())
        } catch (err) {
          return Effect.fail(
            err instanceof ConsumerOAuthError
              ? err
              : new ConsumerOAuthError("Invalid OAuth authorize URL.", 400, "invalid_url")
          )
        }

        // Prune expired pending transactions
        for (const [st, tx] of pendingTxByState) {
          if (nowMs >= tx.expiresAtMs) pendingTxByState.delete(st)
        }

        pendingTxByState.set(state, {
          state,
          accountId: cleanAcct,
          provider,
          codeVerifier,
          redirectUri,
          requestedScopes: scopes,
          clientId,
          ...(connectOpts?.accountHint?.trim() ? { accountHint: connectOpts.accountHint.trim() } : {}),
          createdAtMs: nowMs,
          expiresAtMs
        })

        const elicitationId = `elic_oauth_${provider}_${randomBytes(6).toString("hex")}`
        return Effect.succeed({
          provider,
          displayName: descriptor.displayName,
          authorizeUrl: validated.url,
          state,
          codeChallengeMethod: "S256" as const,
          scopes,
          expiresAtMs,
          elicitation: {
            mode: "url" as const,
            elicitationId,
            url: validated.url,
            host: validated.host,
            message: `Connect ${descriptor.displayName} with least-privilege OAuth 2.1 (PKCE S256).`
          }
        })
      }),

    completeOAuthCallback: (accountId, input) =>
      Effect.gen(function*() {
        const cleanAcct = accountId.trim()
        const cleanState = input.state.trim()
        const cleanCode = input.code.trim()

        if (cleanAcct.length === 0 || cleanState.length === 0 || cleanCode.length === 0) {
          return yield* Effect.fail(
            new ConsumerOAuthError(
              "accountId, state, and authorization code are required.",
              400,
              "invalid_input"
            )
          )
        }

        const tx = pendingTxByState.get(cleanState)
        if (!tx) {
          return yield* Effect.fail(
            new ConsumerOAuthError(
              "OAuth state is invalid, expired, or already consumed.",
              403,
              "oauth_state_mismatch"
            )
          )
        }
        // Single-use PKCE state: consume immediately before validation/exchange!
        pendingTxByState.delete(cleanState)

        const nowMs = now()
        if (nowMs >= tx.expiresAtMs) {
          return yield* Effect.fail(
            new ConsumerOAuthError(
              "OAuth authorization transaction has expired. Please start again.",
              400,
              "oauth_state_expired"
            )
          )
        }
        if (tx.accountId !== cleanAcct) {
          return yield* Effect.fail(
            new ConsumerOAuthError(
              "OAuth state does not belong to the authenticated account.",
              403,
              "oauth_state_mismatch"
            )
          )
        }
        if (input.provider !== undefined && input.provider !== tx.provider) {
          return yield* Effect.fail(
            new ConsumerOAuthError(
              `OAuth state provider mismatch (expected "${tx.provider}").`,
              403,
              "oauth_state_mismatch"
            )
          )
        }

        const descriptor = CONSUMER_OAUTH_PROVIDERS[tx.provider]
        const clientSecret = resolveEnvClientSecret(tx.provider, opts?.clientSecrets)

        const form = new URLSearchParams()
        form.set("grant_type", "authorization_code")
        form.set("code", cleanCode)
        form.set("redirect_uri", tx.redirectUri)
        form.set("client_id", tx.clientId)
        form.set("code_verifier", tx.codeVerifier)

        const headers: Record<string, string> = {
          accept: "application/json",
          "content-type": "application/x-www-form-urlencoded"
        }
        if (clientSecret) {
          const basic = Buffer.from(`${tx.clientId}:${clientSecret}`, "utf8").toString("base64")
          headers["authorization"] = `Basic ${basic}`
        }

        const activeFetch = fetchFn ?? globalThis.fetch
        const exchangePayload = yield* Effect.tryPromise({
          try: async () => {
            const res = await activeFetch(descriptor.tokenEndpoint, {
              method: "POST",
              headers,
              body: form.toString()
            })
            const rawJson = (await res.json().catch(() => ({}))) as Record<string, unknown>
            if (!res.ok) {
              const errCode =
                typeof rawJson["error"] === "string" ? rawJson["error"] : `HTTP ${res.status}`
              throw new ConsumerOAuthError(
                `OAuth token exchange failed for ${descriptor.shortLabel} (${errCode}).`,
                400,
                "oauth_exchange_failed"
              )
            }
            return rawJson
          },
          catch: (err) =>
            err instanceof ConsumerOAuthError
              ? err
              : new ConsumerOAuthError(
                  `OAuth token exchange network failure for ${descriptor.shortLabel}.`,
                  502,
                  "oauth_exchange_failed"
                )
        })

        const accessToken =
          typeof exchangePayload["access_token"] === "string"
            ? exchangePayload["access_token"].trim()
            : ""
        if (accessToken.length === 0) {
          return yield* Effect.fail(
            new ConsumerOAuthError(
              `OAuth provider ${descriptor.shortLabel} did not return an access token.`,
              502,
              "oauth_exchange_failed"
            )
          )
        }

        const refreshToken =
          typeof exchangePayload["refresh_token"] === "string" &&
          exchangePayload["refresh_token"].trim().length > 0
            ? exchangePayload["refresh_token"].trim()
            : undefined
        const tokenType =
          typeof exchangePayload["token_type"] === "string" &&
          exchangePayload["token_type"].trim().length > 0
            ? exchangePayload["token_type"].trim()
            : "Bearer"
        const expiresInSec =
          typeof exchangePayload["expires_in"] === "number" &&
          Number.isFinite(exchangePayload["expires_in"]) &&
          exchangePayload["expires_in"] > 0
            ? exchangePayload["expires_in"]
            : null
        const expiresAtMs =
          expiresInSec !== null ? nowMs + Math.floor(expiresInSec * 1000) : null
        const grantedScopes = parseScopes(exchangePayload["scope"], tx.requestedScopes)

        const rawLabel =
          (typeof exchangePayload["account_label"] === "string" &&
            exchangePayload["account_label"].trim()) ||
          (typeof exchangePayload["email"] === "string" && exchangePayload["email"].trim()) ||
          (typeof exchangePayload["workspace_name"] === "string" &&
            exchangePayload["workspace_name"].trim()) ||
          (typeof exchangePayload["team"] === "object" &&
          exchangePayload["team"] !== null &&
          typeof (exchangePayload["team"] as Record<string, unknown>)["name"] === "string"
            ? String((exchangePayload["team"] as Record<string, unknown>)["name"]).trim()
            : "") ||
          tx.accountHint ||
          descriptor.shortLabel

        const tokenBundle: ConsumerOAuthTokenBundle = {
          version: 1,
          accessToken,
          ...(refreshToken !== undefined ? { refreshToken } : {}),
          tokenType,
          scope: grantedScopes.join(" "),
          obtainedAtMs: nowMs,
          expiresAtMs
        }

        const encrypted = yield* Effect.try({
          try: () =>
            encryptConsumerOAuthTokenBundle(
              ring,
              { accountId: cleanAcct, provider: tx.provider },
              tokenBundle
            ),
          catch: (err) =>
            err instanceof ConsumerOAuthError
              ? err
              : new ConsumerOAuthError(
                  "Failed to encrypt consumer OAuth tokens.",
                  500,
                  "encrypt_failed"
                )
        })

        const key = connKey(cleanAcct, tx.provider)
        const existing = connectionsByKey.get(key)
        const stored: StoredConsumerConnection = {
          connectionId: existing?.connectionId ?? `capp_${tx.provider}_${randomBytes(8).toString("hex")}`,
          accountId: cleanAcct,
          provider: tx.provider,
          displayName: descriptor.displayName,
          accountLabel: rawLabel,
          grantedScopes,
          status: "connected",
          connectedAtMs: nowMs,
          expiresAtMs,
          ciphertextEnc: encrypted.ciphertextEnc,
          keyVersion: encrypted.keyVersion
        }
        connectionsByKey.set(key, stored)
        return toPublicConnection(stored)
      }),

    listConnections: (accountId) =>
      Effect.sync(() => {
        const cleanAcct = accountId.trim()
        const out: Array<ConsumerAppConnectionRecord> = []
        for (const row of connectionsByKey.values()) {
          if (row.accountId === cleanAcct && row.status !== "revoked") {
            out.push(toPublicConnection(row))
          }
        }
        return out.sort((a, b) => a.provider.localeCompare(b.provider))
      }),

    revokeConnection: (accountId, provider) =>
      Effect.gen(function*() {
        const cleanAcct = accountId.trim()
        if (!isConsumerOAuthProviderKind(provider)) {
          return yield* Effect.fail(
            new ConsumerOAuthError(
              `Unsupported consumer OAuth provider "${String(provider)}".`,
              400,
              "invalid_provider"
            )
          )
        }
        const key = connKey(cleanAcct, provider)
        const existing = connectionsByKey.get(key)
        if (!existing || existing.status === "revoked") {
          return { provider, revoked: false }
        }

        // Best-effort upstream revocation when a live/injected fetch exists
        if (fetchFn && existing.ciphertextEnc) {
          try {
            const decrypted = decryptConsumerOAuthTokenBundle(
              ring,
              { accountId: cleanAcct, provider },
              existing.ciphertextEnc
            )
            const descriptor = CONSUMER_OAUTH_PROVIDERS[provider]
            yield* Effect.tryPromise({
              try: async () => {
                await fetchFn(descriptor.revokeEndpoint, {
                  method: "POST",
                  headers: { "content-type": "application/x-www-form-urlencoded" },
                  body: new URLSearchParams({ token: decrypted.accessToken }).toString()
                })
              },
              catch: () => undefined
            }).pipe(Effect.ignore)
          } catch {
            // Proceed to permanent local wipe even if upstream revoke fails
          }
        }

        // PERMANENTLY WIPE encrypted token ciphertext & keyVersion
        connectionsByKey.set(key, {
          connectionId: existing.connectionId,
          accountId: existing.accountId,
          provider: existing.provider,
          displayName: existing.displayName,
          accountLabel: existing.accountLabel,
          grantedScopes: [],
          status: "revoked",
          connectedAtMs: existing.connectedAtMs,
          expiresAtMs: null
        })

        // Invalidate pending approval tokens for any drafts tied to this revoked connection
        for (const [dKey, draft] of draftsByKey) {
          if (draft.accountId === cleanAcct && draft.connectionId === existing.connectionId) {
            userApprovedDraftHash.delete(dKey)
          }
        }
        return { provider, revoked: true }
      }),

    hasEncryptedTokenCiphertext: (accountId, provider) =>
      Effect.sync(() => {
        const row = connectionsByKey.get(connKey(accountId, provider))
        return Boolean(row && typeof row.ciphertextEnc === "string" && row.ciphertextEnc.length > 0)
      }),

    listInbox: (accountId, listOpts) =>
      Effect.gen(function*() {
        const cleanAcct = accountId.trim()
        const { tokens } = yield* requireConnectedProvider(cleanAcct, "google_workspace")
        const limit = Math.max(1, Math.min(100, Math.floor(listOpts?.limit ?? 25)))
        const query = (listOpts?.query ?? "").trim().toLowerCase()

        let messages = inboxByAccount.get(cleanAcct)
        if (!messages && fetchFn) {
          const url = new URL("https://gmail.googleapis.com/gmail/v1/users/me/messages")
          url.searchParams.set("maxResults", String(limit))
          if (query.length > 0) url.searchParams.set("q", query)
          messages = yield* Effect.tryPromise({
            try: async (): Promise<Array<EmailMessageSummary>> => {
              const res = await fetchFn(url.toString(), {
                method: "GET",
                headers: {
                  accept: "application/json",
                  authorization: `Bearer ${tokens.accessToken}`
                }
              })
              if (!res.ok) return []
              const raw = (await res.json()) as { readonly messages?: ReadonlyArray<EmailMessageSummary> }
              return Array.isArray(raw.messages) ? [...raw.messages] : []
            },
            catch: () =>
              new ConsumerOAuthError("Failed to list Gmail inbox messages.", 502, "upstream_error")
          })
        }

        const list = [...(messages ?? [])]
        return list
          .filter((m) => {
            if (listOpts?.unreadOnly === true && !m.unread) return false
            if (query.length === 0) return true
            const hay = `${m.from} ${m.fromName ?? ""} ${m.subject} ${m.snippet} ${m.labels.join(" ")}`.toLowerCase()
            return hay.includes(query)
          })
          .sort((a, b) => b.receivedAtMs - a.receivedAtMs)
          .slice(0, limit)
      }),

    readThread: (accountId, threadId) =>
      Effect.gen(function*() {
        const cleanAcct = accountId.trim()
        const cleanThreadId = threadId.trim()
        if (cleanThreadId.length === 0) {
          return yield* Effect.fail(
            new ConsumerOAuthError("threadId is required.", 400, "invalid_input")
          )
        }
        const { tokens } = yield* requireConnectedProvider(cleanAcct, "google_workspace")
        const existing = threadsByAccount.get(cleanAcct)?.get(cleanThreadId)
        if (existing) return existing

        // Fallback: synthesize thread from seeded inbox messages sharing threadId
        const matchingMsgs = (inboxByAccount.get(cleanAcct) ?? []).filter(
          (m) => m.threadId === cleanThreadId
        )
        if (matchingMsgs.length > 0) {
          const ordered = [...matchingMsgs].sort((a, b) => a.receivedAtMs - b.receivedAtMs)
          const participants = Array.from(
            new Set(ordered.flatMap((m) => [m.from, ...m.to]))
          )
          return {
            threadId: cleanThreadId,
            subject: ordered[0]!.subject,
            participants,
            messages: ordered.map((m) => ({
              messageId: m.messageId,
              from: m.from,
              to: [...m.to],
              subject: m.subject,
              body: m.snippet,
              sentAtMs: m.receivedAtMs
            })),
            updatedAtMs: ordered[ordered.length - 1]!.receivedAtMs
          }
        }

        if (fetchFn) {
          const remote = yield* Effect.tryPromise({
            try: async (): Promise<EmailThreadDetail | null> => {
              const res = await fetchFn(
                `https://gmail.googleapis.com/gmail/v1/users/me/threads/${encodeURIComponent(cleanThreadId)}`,
                {
                  method: "GET",
                  headers: {
                    accept: "application/json",
                    authorization: `Bearer ${tokens.accessToken}`
                  }
                }
              )
              if (res.status === 404) return null
              if (!res.ok) {
                throw new ConsumerOAuthError(
                  `Gmail thread fetch failed (HTTP ${res.status}).`,
                  502,
                  "upstream_error"
                )
              }
              return (await res.json()) as EmailThreadDetail
            },
            catch: (err) =>
              err instanceof ConsumerOAuthError
                ? err
                : new ConsumerOAuthError("Failed to read Gmail thread.", 502, "upstream_error")
          })
          if (remote) return remote
        }

        return yield* Effect.fail(
          new ConsumerOAuthError(`Email thread "${cleanThreadId}" was not found.`, 404, "not_found")
        )
      }),

    listDrafts: (accountId, listOpts) =>
      Effect.sync(() => {
        const cleanAcct = accountId.trim()
        const out: Array<EmailDraftRecord> = []
        for (const draft of draftsByKey.values()) {
          if (draft.accountId !== cleanAcct) continue
          if (listOpts?.status !== undefined && draft.status !== listOpts.status) continue
          out.push(draft)
        }
        return out.sort((a, b) => b.createdAtMs - a.createdAtMs)
      }),

    createDraft: createDraftInternal,

    issueDraftApprovalToken: issueDraftApprovalTokenInternal,

    approveAndSendDraft: (accountId, draftId, approvalToken) =>
      Effect.gen(function*() {
        const cleanAcct = accountId.trim()
        const cleanId = draftId.trim()
        const cleanToken = (approvalToken ?? "").trim()

        // IRONCLAD SAFETY GATE: fail closed on empty or missing approvalToken
        if (cleanToken.length === 0) {
          return yield* Effect.fail(
            new ConsumerOAuthError(
              "Explicit single-use user approvalToken from DraftApprovalCard is required before sending email.",
              403,
              "approval_required"
            )
          )
        }

        const key = draftKey(cleanAcct, cleanId)
        const draft = draftsByKey.get(key)
        if (!draft) {
          return yield* Effect.fail(
            new ConsumerOAuthError(`Email draft "${cleanId}" was not found.`, 404, "not_found")
          )
        }

        const tokenHash = sha256Hex(cleanToken)
        if (consumedTokenHashes.has(tokenHash)) {
          return yield* Effect.fail(
            new ConsumerOAuthError(
              "Email draft approvalToken has already been consumed (replay blocked).",
              403,
              "approval_replayed"
            )
          )
        }

        if (draft.status !== "pending_approval") {
          return yield* Effect.fail(
            new ConsumerOAuthError(
              `Email draft "${cleanId}" is ${draft.status} and cannot be sent.`,
              400,
              "draft_already_resolved"
            )
          )
        }

        const verified = verifySingleUseApprovalTokenSignature(approvalSecret, cleanToken, {
          kind: "email_draft",
          accountId: cleanAcct,
          targetId: cleanId,
          nowMs: now()
        })
        if (!verified) {
          return yield* Effect.fail(
            new ConsumerOAuthError(
              "Invalid, expired, or mismatched single-use approvalToken.",
              403,
              "approval_invalid"
            )
          )
        }

        const expectedUserHash = userApprovedDraftHash.get(key)
        if (
          !expectedUserHash ||
          !timingSafeStringEquals(expectedUserHash, tokenHash) ||
          !timingSafeStringEquals(draft.approvalTokenHash, tokenHash)
        ) {
          return yield* Effect.fail(
            new ConsumerOAuthError(
              "Approval token was not explicitly authorized by the user for this draft.",
              403,
              "approval_invalid"
            )
          )
        }

        // Verify Google Workspace connection is still active & tokens decrypt for this account
        const { tokens } = yield* requireConnectedProvider(cleanAcct, "google_workspace")

        // Consume single-use token BEFORE dispatching external send!
        consumedTokenHashes.add(tokenHash)
        userApprovedDraftHash.delete(key)

        let providerMessageId = `gmail_msg_${randomBytes(8).toString("hex")}`
        if (fetchFn && !inboxByAccount.has(cleanAcct)) {
          providerMessageId = yield* Effect.tryPromise({
            try: async () => {
              const rawMime = [
                `To: ${draft.to}`,
                ...(draft.cc ? [`Cc: ${draft.cc}`] : []),
                `Subject: ${draft.subject}`,
                "",
                draft.body
              ].join("\r\n")
              const res = await fetchFn(
                "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
                {
                  method: "POST",
                  headers: {
                    "content-type": "application/json",
                    authorization: `Bearer ${tokens.accessToken}`
                  },
                  body: JSON.stringify({
                    raw: Buffer.from(rawMime, "utf8").toString("base64url"),
                    ...(draft.inReplyToThreadId ? { threadId: draft.inReplyToThreadId } : {})
                  })
                }
              )
              if (!res.ok) {
                throw new ConsumerOAuthError(
                  `Gmail send failed (HTTP ${res.status}).`,
                  502,
                  "upstream_error"
                )
              }
              const payload = (await res.json().catch(() => ({}))) as { readonly id?: string }
              return typeof payload.id === "string" && payload.id.length > 0
                ? payload.id
                : providerMessageId
            },
            catch: (err) =>
              err instanceof ConsumerOAuthError
                ? err
                : new ConsumerOAuthError("Failed to send email via Gmail.", 502, "upstream_error")
          })
        }

        const sentAtMs = now()
        const updated: EmailDraftRecord = {
          ...draft,
          status: "approved_sent",
          sentAtMs
        }
        draftsByKey.set(key, updated)
        const log = sentEmailsLogByAccount.get(cleanAcct) ?? []
        log.push({ draftId: cleanId, providerMessageId, sentAtMs })
        sentEmailsLogByAccount.set(cleanAcct, log)

        return {
          draft: updated,
          sent: true as const,
          providerMessageId
        }
      }),

    updateDraftBody: (accountId, draftId, body) =>
      Effect.suspend(() => {
        const cleanAcct = accountId.trim()
        const cleanId = draftId.trim()
        const cleanBody = body.trim()
        if (cleanBody.length === 0) {
          return Effect.fail(
            new ConsumerOAuthError("Updated draft body cannot be empty.", 400, "invalid_input")
          )
        }
        const key = draftKey(cleanAcct, cleanId)
        const existing = draftsByKey.get(key)
        if (!existing) {
          return Effect.fail(
            new ConsumerOAuthError(`Email draft "${cleanId}" was not found.`, 404, "not_found")
          )
        }
        if (existing.status !== "pending_approval") {
          return Effect.fail(
            new ConsumerOAuthError(
              `Email draft "${cleanId}" is ${existing.status} and cannot be edited.`,
              400,
              "draft_already_resolved"
            )
          )
        }
        // Editing invalidates any prior issued approval token so user approves the edited content!
        userApprovedDraftHash.delete(key)
        const nextHash = sha256Hex(`edited:${cleanAcct}:${cleanId}:${randomBytes(12).toString("hex")}`)
        const updated: EmailDraftRecord = {
          ...existing,
          body: cleanBody,
          approvalTokenHash: nextHash
        }
        draftsByKey.set(key, updated)
        return Effect.succeed(updated)
      }),

    snoozeDraft: (accountId, draftId, snoozedUntilMs) =>
      Effect.suspend(() => {
        const cleanAcct = accountId.trim()
        const cleanId = draftId.trim()
        const key = draftKey(cleanAcct, cleanId)
        const existing = draftsByKey.get(key)
        if (!existing) {
          return Effect.fail(
            new ConsumerOAuthError(`Email draft "${cleanId}" was not found.`, 404, "not_found")
          )
        }
        if (existing.status === "approved_sent") {
          return Effect.fail(
            new ConsumerOAuthError("Sent drafts cannot be snoozed.", 400, "draft_already_resolved")
          )
        }
        userApprovedDraftHash.delete(key)
        const updated: EmailDraftRecord = {
          ...existing,
          status: "snoozed",
          snoozedUntilMs:
            typeof snoozedUntilMs === "number" && Number.isFinite(snoozedUntilMs)
              ? snoozedUntilMs
              : now() + DEFAULT_SNOOZE_MS
        }
        draftsByKey.set(key, updated)
        return Effect.succeed(updated)
      }),

    archiveDraft: (accountId, draftId) =>
      Effect.suspend(() => {
        const cleanAcct = accountId.trim()
        const cleanId = draftId.trim()
        const key = draftKey(cleanAcct, cleanId)
        const existing = draftsByKey.get(key)
        if (!existing) {
          return Effect.fail(
            new ConsumerOAuthError(`Email draft "${cleanId}" was not found.`, 404, "not_found")
          )
        }
        userApprovedDraftHash.delete(key)
        const updated: EmailDraftRecord = {
          ...existing,
          status: "archived"
        }
        draftsByKey.set(key, updated)
        return Effect.succeed(updated)
      }),

    rejectDraft: (accountId, draftId) =>
      Effect.suspend(() => {
        const cleanAcct = accountId.trim()
        const cleanId = draftId.trim()
        const key = draftKey(cleanAcct, cleanId)
        const existing = draftsByKey.get(key)
        if (!existing) {
          return Effect.fail(
            new ConsumerOAuthError(`Email draft "${cleanId}" was not found.`, 404, "not_found")
          )
        }
        if (existing.status === "approved_sent") {
          return Effect.fail(
            new ConsumerOAuthError("Sent drafts cannot be rejected.", 400, "draft_already_resolved")
          )
        }
        userApprovedDraftHash.delete(key)
        const updated: EmailDraftRecord = {
          ...existing,
          status: "rejected"
        }
        draftsByKey.set(key, updated)
        return Effect.succeed(updated)
      }),

    runEmailTriage: (accountId, triageOpts) =>
      Effect.gen(function*() {
        const cleanAcct = accountId.trim()
        const { tokens } = yield* requireConnectedProvider(cleanAcct, "google_workspace")
        const maxMessages = Math.max(1, Math.min(100, Math.floor(triageOpts?.maxMessages ?? 25)))
        let rawMessages = inboxByAccount.get(cleanAcct)
        if (!rawMessages && fetchFn) {
          const url = new URL("https://gmail.googleapis.com/gmail/v1/users/me/messages")
          url.searchParams.set("maxResults", String(maxMessages))
          rawMessages = yield* Effect.tryPromise({
            try: async (): Promise<Array<EmailMessageSummary>> => {
              const res = await fetchFn(url.toString(), {
                method: "GET",
                headers: {
                  accept: "application/json",
                  authorization: `Bearer ${tokens.accessToken}`
                }
              })
              if (!res.ok) return []
              const raw = (await res.json()) as {
                readonly messages?: ReadonlyArray<EmailMessageSummary>
              }
              return Array.isArray(raw.messages) ? [...raw.messages] : []
            },
            catch: () =>
              new ConsumerOAuthError("Failed to list Gmail inbox messages.", 502, "upstream_error")
          })
        }
        const messages = [...(rawMessages ?? [])]
          .sort((a, b) => b.receivedAtMs - a.receivedAtMs)
          .slice(0, maxMessages)

        const includeActionable = triageOpts?.includeActionableDrafts !== false
        const conversationId = triageOpts?.conversationId?.trim() || "inbox-triage"

        let filteredSlopCount = 0
        let vipCount = 0
        let actionableCount = 0
        let fyiCount = 0

        const triagedMessages: Array<{
          readonly message: EmailMessageSummary
          readonly priority: EmailPriority
          readonly filteredAsSlop: boolean
          readonly reason: string
          readonly draftId?: string | undefined
        }> = []
        const drafts: Array<EmailDraftRecord> = []
        const pushDispatches: Array<EmailTriagePushDispatch> = []

        for (const msg of messages) {
          const classified = classifyEmailForTriage(msg, {
            vipSenders: triageOpts?.vipSenders,
            priorityKeywords: triageOpts?.priorityKeywords
          })

          if (classified.filteredAsSlop) {
            filteredSlopCount += 1
            triagedMessages.push({
              message: { ...msg, priority: "fyi", isNewsletter: true },
              priority: "fyi",
              filteredAsSlop: true,
              reason: classified.reason
            })
            continue
          }

          if (classified.priority === "vip") vipCount += 1
          else if (classified.priority === "actionable") actionableCount += 1
          else fyiCount += 1

          const shouldDraft =
            classified.priority === "vip" ||
            (classified.priority === "actionable" && includeActionable)

          let draftId: string | undefined
          if (shouldDraft) {
            const replySubject = /^re:/i.test(msg.subject) ? msg.subject : `Re: ${msg.subject}`
            const draft = yield* createDraftInternal(cleanAcct, {
              to: normalizeEmailAddress(msg.from),
              subject: replySubject,
              body: makeDefaultReplyBody(msg, classified.priority),
              inReplyToThreadId: msg.threadId,
              priority: classified.priority
            })
            draftId = draft.draftId
            drafts.push(draft)

            // Dispatch Mobile Push notification for VIP drafts awaiting approval!
            if (classified.priority === "vip") {
              if (opts?.mobilePush) {
                const pushRes = yield* opts.mobilePush
                  .notifyStateTransition({
                    accountId: cleanAcct,
                    conversationId,
                    threadTitle: `VIP reply draft: ${msg.subject}`,
                    triggerKind: "approval_pending",
                    detail: `Draft ready for ${normalizeEmailAddress(msg.from)} — review & approve to send.`,
                    discriminator: `email_draft:${draft.draftId}`,
                    nowMs: now()
                  })
                  .pipe(
                    Effect.catch(() =>
                      Effect.succeed({
                        action: "skipped" as const,
                        dispatchId: null,
                        coalescedCount: 0
                      })
                    )
                  )
                pushDispatches.push({
                  draftId: draft.draftId,
                  action: pushRes.action,
                  dispatchId: pushRes.dispatchId
                })
              } else {
                pushDispatches.push({
                  draftId: draft.draftId,
                  action: "skipped",
                  dispatchId: null
                })
              }
            }
          }

          triagedMessages.push({
            message: { ...msg, priority: classified.priority, isNewsletter: false },
            priority: classified.priority,
            filteredAsSlop: false,
            reason: classified.reason,
            ...(draftId !== undefined ? { draftId } : {})
          })
        }

        return {
          scannedCount: messages.length,
          filteredSlopCount,
          vipCount,
          actionableCount,
          fyiCount,
          triagedMessages,
          drafts,
          pushDispatches
        }
      }),

    listCalendarEvents: (accountId, listOpts) =>
      Effect.gen(function*() {
        const cleanAcct = accountId.trim()
        const { tokens } = yield* requireConnectedProvider(cleanAcct, "google_workspace")
        const limit = Math.max(1, Math.min(100, Math.floor(listOpts?.limit ?? 25)))
        let events = calendarByAccount.get(cleanAcct)

        if (!events && fetchFn) {
          const url = new URL("https://www.googleapis.com/calendar/v3/calendars/primary/events")
          url.searchParams.set("maxResults", String(limit))
          if (listOpts?.timeMinIso) url.searchParams.set("timeMin", listOpts.timeMinIso)
          if (listOpts?.timeMaxIso) url.searchParams.set("timeMax", listOpts.timeMaxIso)
          events = yield* Effect.tryPromise({
            try: async (): Promise<Array<CalendarEventSummary>> => {
              const res = await fetchFn(url.toString(), {
                method: "GET",
                headers: {
                  accept: "application/json",
                  authorization: `Bearer ${tokens.accessToken}`
                }
              })
              if (!res.ok) return []
              const raw = (await res.json()) as { readonly events?: ReadonlyArray<CalendarEventSummary> }
              return Array.isArray(raw.events) ? [...raw.events] : []
            },
            catch: () =>
              new ConsumerOAuthError("Failed to list Google Calendar events.", 502, "upstream_error")
          })
        }

        const timeMinMs = listOpts?.timeMinIso ? Date.parse(listOpts.timeMinIso) : Number.NaN
        const timeMaxMs = listOpts?.timeMaxIso ? Date.parse(listOpts.timeMaxIso) : Number.NaN

        return [...(events ?? [])]
          .filter((ev) => {
            const evStart = Date.parse(ev.startIso)
            if (Number.isFinite(timeMinMs) && Number.isFinite(evStart) && evStart < timeMinMs) {
              return false
            }
            if (Number.isFinite(timeMaxMs) && Number.isFinite(evStart) && evStart > timeMaxMs) {
              return false
            }
            return true
          })
          .sort((a, b) => a.startIso.localeCompare(b.startIso))
          .slice(0, limit)
      }),

    createCalendarEvent: (accountId, input) =>
      Effect.gen(function*() {
        const cleanAcct = accountId.trim()
        const title = input.title.trim()
        const startIso = input.startIso.trim()
        const endIso = input.endIso.trim()
        if (title.length === 0 || startIso.length === 0 || endIso.length === 0) {
          return yield* Effect.fail(
            new ConsumerOAuthError(
              "Calendar event requires title, startIso, and endIso.",
              400,
              "invalid_input"
            )
          )
        }
        yield* requireConnectedProvider(cleanAcct, "google_workspace")

        const targetId = sha256Hex(`cal:${title}:${startIso}:${endIso}`).slice(0, 24)
        const token = input.approvalToken?.trim() ?? ""
        if (token.length === 0) {
          const approvalId = `cappr_${randomBytes(10).toString("hex")}`
          const nowMs = now()
          const summary = `Create calendar event "${title}" (${startIso} → ${endIso})`
          pendingMutationsById.set(approvalId, {
            approvalId,
            kind: "calendar_create",
            accountId: cleanAcct,
            targetId,
            summary,
            createdAtMs: nowMs,
            expiresAtMs: nowMs + APPROVAL_TOKEN_TTL_MS
          })
          return {
            status: "approval_required" as const,
            executed: false as const,
            approvalId,
            summary
          }
        }

        yield* verifyAndConsumeMutationToken({
          kind: "calendar_create",
          accountId: cleanAcct,
          targetId,
          approvalToken: token
        })

        const event: CalendarEventSummary = {
          eventId: `cal_ev_${randomBytes(8).toString("hex")}`,
          calendarId: "primary",
          title,
          ...(input.description?.trim() ? { description: input.description.trim() } : {}),
          ...(input.location?.trim() ? { location: input.location.trim() } : {}),
          startIso,
          endIso,
          attendees: [...(input.attendees ?? [])],
          status: "confirmed"
        }
        const list = calendarByAccount.get(cleanAcct) ?? []
        list.push(event)
        calendarByAccount.set(cleanAcct, list)
        return {
          status: "created" as const,
          executed: true as const,
          event
        }
      }),

    searchNotes: (accountId, query, searchOpts) =>
      Effect.gen(function*() {
        const cleanAcct = accountId.trim()
        yield* requireNotesProvider(cleanAcct)
        const limit = Math.max(1, Math.min(100, Math.floor(searchOpts?.limit ?? 20)))
        const needle = query.trim().toLowerCase()
        const map = notesByAccount.get(cleanAcct) ?? new Map<string, WorkspaceNoteDetail>()
        const matches: Array<WorkspaceNoteSummary> = []
        for (const note of map.values()) {
          const hay = `${note.title}\n${note.content}`.toLowerCase()
          if (needle.length === 0 || hay.includes(needle)) {
            matches.push({
              noteId: note.noteId,
              provider: note.provider,
              title: note.title,
              snippet: note.content.slice(0, 180),
              ...(note.url !== undefined ? { url: note.url } : {}),
              updatedAtMs: note.updatedAtMs
            })
          }
        }
        return matches.sort((a, b) => b.updatedAtMs - a.updatedAtMs).slice(0, limit)
      }),

    readNote: (accountId, noteId) =>
      Effect.gen(function*() {
        const cleanAcct = accountId.trim()
        const cleanId = noteId.trim()
        if (cleanId.length === 0) {
          return yield* Effect.fail(
            new ConsumerOAuthError("noteId is required.", 400, "invalid_input")
          )
        }
        yield* requireNotesProvider(cleanAcct)
        const found = notesByAccount.get(cleanAcct)?.get(cleanId)
        if (!found) {
          return yield* Effect.fail(
            new ConsumerOAuthError(`Note "${cleanId}" was not found.`, 404, "not_found")
          )
        }
        return found
      }),

    appendNote: (accountId, input) =>
      Effect.gen(function*() {
        const cleanAcct = accountId.trim()
        const cleanId = input.noteId.trim()
        const cleanContent = input.content.trim()
        if (cleanId.length === 0 || cleanContent.length === 0) {
          return yield* Effect.fail(
            new ConsumerOAuthError("noteId and content are required.", 400, "invalid_input")
          )
        }
        yield* requireNotesProvider(cleanAcct)
        const map = notesByAccount.get(cleanAcct)
        const existing = map?.get(cleanId)
        if (!existing) {
          return yield* Effect.fail(
            new ConsumerOAuthError(`Note "${cleanId}" was not found.`, 404, "not_found")
          )
        }

        const targetId = sha256Hex(`note:${cleanId}:${cleanContent}`).slice(0, 24)
        const token = input.approvalToken?.trim() ?? ""
        if (token.length === 0) {
          const approvalId = `nappr_${randomBytes(10).toString("hex")}`
          const nowMs = now()
          const summary = `Append content to note "${existing.title}"`
          pendingMutationsById.set(approvalId, {
            approvalId,
            kind: "notes_append",
            accountId: cleanAcct,
            targetId,
            summary,
            createdAtMs: nowMs,
            expiresAtMs: nowMs + APPROVAL_TOKEN_TTL_MS
          })
          return {
            status: "approval_required" as const,
            executed: false as const,
            approvalId,
            summary
          }
        }

        yield* verifyAndConsumeMutationToken({
          kind: "notes_append",
          accountId: cleanAcct,
          targetId,
          approvalToken: token
        })

        const updated: WorkspaceNoteDetail = {
          ...existing,
          content: `${existing.content}\n${cleanContent}`,
          updatedAtMs: now()
        }
        map!.set(cleanId, updated)
        return {
          status: "appended" as const,
          executed: true as const,
          note: updated
        }
      }),

    approvePendingMutation: (accountId, approvalId) =>
      Effect.suspend(() => {
        const cleanAcct = accountId.trim()
        const cleanId = approvalId.trim()
        const challenge = pendingMutationsById.get(cleanId)
        if (!challenge || challenge.accountId !== cleanAcct) {
          return Effect.fail(
            new ConsumerOAuthError(
              `Pending approval "${cleanId}" was not found for this account.`,
              404,
              "not_found"
            )
          )
        }
        const nowMs = now()
        if (nowMs >= challenge.expiresAtMs) {
          pendingMutationsById.delete(cleanId)
          return Effect.fail(
            new ConsumerOAuthError("Pending approval has expired.", 400, "approval_invalid")
          )
        }
        const expiresAtMs = nowMs + APPROVAL_TOKEN_TTL_MS
        const approvalToken = signSingleUseApprovalToken(approvalSecret, {
          v: 1,
          kind: challenge.kind,
          accountId: cleanAcct,
          targetId: challenge.targetId,
          nonce: randomBytes(16).toString("base64url"),
          iat: nowMs,
          exp: expiresAtMs
        })
        const approvalTokenHash = sha256Hex(approvalToken)
        pendingMutationsById.set(cleanId, {
          ...challenge,
          issuedTokenHash: approvalTokenHash,
          expiresAtMs
        })
        return Effect.succeed({
          kind: challenge.kind,
          targetId: challenge.targetId,
          approvalToken,
          approvalTokenHash,
          expiresAtMs
        })
      }),

    seedWorkspaceData: (accountId, data) =>
      Effect.sync(() => {
        seedAccountSync(accountId, data)
      })
  })
}

export class ConsumerOAuthService extends Context.Service<
  ConsumerOAuthService,
  ConsumerOAuthServiceApi
>()("openagents/ConsumerOAuthService") {
  static readonly makeMemory = makeMemoryConsumerOAuthService

  static readonly makeKeyRingForTests = (secret: string): ProviderVaultKeyRing =>
    makeProviderVaultKeyRing({
      activeVersion: "v1",
      keys: { v1: secret },
      ephemeral: true
    })

  static readonly layerMemory = (
    opts?: ConsumerOAuthServiceOptions
  ): Layer.Layer<ConsumerOAuthService> =>
    Layer.sync(ConsumerOAuthService, () => makeMemoryConsumerOAuthService(opts))

  static readonly layerFromEnv: Layer.Layer<ConsumerOAuthService> = Layer.effect(
    ConsumerOAuthService,
    Effect.gen(function*() {
      const mobilePushOpt = yield* Effect.serviceOption(MobilePushService)
      return makeMemoryConsumerOAuthService({
        mobilePush: Option.getOrUndefined(mobilePushOpt)
      })
    })
  )
}
