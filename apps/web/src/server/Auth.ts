import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import {
  Db,
  type DbApi,
  type PreUpgradeMiddleware,
  type PreUpgradeRequest
} from "@openagentsinc/server-core/server"
import { Cache, Clock, Context, Data, Duration, Effect, Layer } from "effect"
import {
  pubkeyHexToNpub,
  verifyNostrEvent,
  type SignedNostrEvent
} from "@openagentsinc/shared/nip-schnorr.ts"
import type { ConversationAccess } from "@openagentsinc/shared/conversation-access.ts"
import {
  MESH_API_KEY_PREFIX,
  type GatewayPromptCacheMode,
  type MeshApiKeyScope,
  type MeshPrivacyTier
} from "@openagentsinc/shared/mesh.ts"
import {
  MCP_TOKEN_PREFIX,
  resolveMcpSigningSecret,
  verifyMcpAccessToken
} from "./crypto/McpTokenCodec.ts"
import {
  makeD1AuthRepository,
  makeLazySqliteMemoryDb,
  resolveD1DbRuntimeFromEnv
} from "./domains/d1-accounts-billing/index.ts"

export interface SessionRevocationStoreApi {
  readonly mode: "effuse_db" | "memory"
  readonly isSessionRevoked: (
    sessionId: string,
    nowMs?: number | undefined
  ) => Effect.Effect<boolean, AuthError>
  readonly revokeSession: (input: {
    readonly sid: string
    readonly accountId: string
    readonly revokedAtMs?: number | undefined
    readonly reason?: string | undefined
    readonly expiresAtMs?: number | undefined
  }) => Effect.Effect<{ readonly ok: true; readonly alreadyRevoked: boolean }, AuthError>
}

export class SessionRevocationStore extends Context.Service<
  SessionRevocationStore,
  SessionRevocationStoreApi
>()("openagents/SessionRevocationStore") {
  static readonly makeEffuseDb = (options: {
    readonly db: DbApi
    readonly mode?: "effuse_db" | "memory" | undefined
    readonly now?: (() => number) | undefined
  }): SessionRevocationStoreApi => {
    const repo = makeD1AuthRepository({ db: options.db, now: options.now })
    return SessionRevocationStore.of({
      mode: options.mode ?? "effuse_db",
      isSessionRevoked: (sid, nowMs) =>
        repo
          .isSessionRevoked(sid, nowMs)
          .pipe(
            Effect.mapError((err) => new AuthError(`Session revocation lookup failed: ${err.message}`, 500))
          ),
      revokeSession: (input) =>
        repo
          .revokeSession(input)
          .pipe(
            Effect.mapError((err) => new AuthError(`Session revocation write failed: ${err.message}`, 500))
          )
    })
  }

  static readonly makeMemory = (options?: {
    readonly now?: (() => number) | undefined
  }): SessionRevocationStoreApi =>
    SessionRevocationStore.makeEffuseDb({
      db: makeLazySqliteMemoryDb(),
      mode: "memory",
      now: options?.now
    })

  static readonly layerMemory = Layer.sync(SessionRevocationStore, () =>
    SessionRevocationStore.makeMemory()
  )

  static readonly layerEffuseDb = Layer.effect(
    SessionRevocationStore,
    Effect.map(Db, (db) =>
      SessionRevocationStore.makeEffuseDb({
        db,
        mode: db.dialect === "sqlite" ? "memory" : "effuse_db"
      })
    )
  )

  static readonly layerFromEnv: Layer.Layer<SessionRevocationStore> = Layer.effect(
    SessionRevocationStore,
    Effect.gen(function* () {
      const resolved = yield* resolveD1DbRuntimeFromEnv.pipe(Effect.orDie)
      return SessionRevocationStore.makeEffuseDb({
        db: resolved.db,
        mode: resolved.mode
      })
    })
  )
}

export interface MeshApiKeyAuthRecord {
  readonly keyId: string
  readonly accountId: string
  readonly label: string
  readonly prefix: string
  readonly minTier: MeshPrivacyTier
  readonly scopes: ReadonlyArray<MeshApiKeyScope>
  readonly whiteLabel?: boolean | undefined
  readonly promptCacheMode?: GatewayPromptCacheMode | undefined
}

export interface MeshApiKeyVerifier {
  readonly verifyBearerToken: (rawToken: string) => Effect.Effect<MeshApiKeyAuthRecord | null>
}

export type SessionAuthProvider = "magic" | "google" | "apple" | "github" | "nostr"

const normalizeSessionAuthProvider = (raw: unknown): SessionAuthProvider | undefined => {
  if (
    raw === "magic" ||
    raw === "google" ||
    raw === "apple" ||
    raw === "github" ||
    raw === "nostr"
  ) {
    return raw
  }
  return undefined
}

export interface AuthPrincipal {
  readonly accountId: string
  readonly kind: "person" | "dev"
  readonly authMethod: "session_cookie" | "bearer" | "nip98" | "dev_local"
  readonly authProvider?: SessionAuthProvider | undefined
  readonly label: string
  readonly sessionId?: string | undefined
  readonly workosUserId?: string | undefined
  readonly email?: string | undefined
  readonly organizationId?: string | undefined
  readonly npub?: string | undefined
  readonly nostrPubkey?: string | undefined
  readonly oauthScopes?: ReadonlyArray<string> | undefined
  readonly meshApiKeyId?: string | undefined
  readonly meshApiKeyMinTier?: MeshPrivacyTier | undefined
  readonly meshApiKeyScopes?: ReadonlyArray<MeshApiKeyScope> | undefined
  readonly meshApiKeyWhiteLabel?: boolean | undefined
  readonly meshApiKeyPromptCacheMode?: GatewayPromptCacheMode | undefined
  readonly defaultTeamId?: string | undefined
  readonly defaultProjectId?: string | undefined
  readonly defaultAccess?: ConversationAccess | undefined
}

export const generateSessionId = (): string =>
  `ses_${randomBytes(16).toString("hex")}`

export const deriveFallbackSessionId = (material: string): string =>
  `ses_tok_${createHash("sha256").update(material).digest("hex").slice(0, 24)}`

export const resolvePrincipalSessionId = (
  principal: Pick<AuthPrincipal, "accountId" | "authMethod" | "sessionId">
): string => {
  const explicit = typeof principal.sessionId === "string" ? principal.sessionId.trim() : ""
  if (explicit.length > 0) return explicit
  return deriveFallbackSessionId(`${principal.authMethod}:${principal.accountId}`)
}

export class AuthError extends Data.TaggedError("AuthError")<{
  readonly status: number
  readonly message: string
}> {
  constructor(message: string, status = 401) {
    super({ message, status })
  }
}

export const SESSION_COOKIE_NAME = "oa_session"

const b64urlEncode = (input: string | Buffer): string =>
  Buffer.from(input).toString("base64url")

const b64urlDecode = (input: string): string =>
  Buffer.from(input, "base64url").toString("utf8")

const SESSION_TOKEN_DOMAIN = "oa.session.v2:"
const NATIVE_ACCESS_TOKEN_DOMAIN = "oa.at.v2:"
const NATIVE_REFRESH_TOKEN_DOMAIN = "oa.rt.v2:"
const OAUTH_STATE_DOMAIN = "oa.oauth_state.v2:"

export const isProductionEnvironment = (
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean =>
  (env["NODE_ENV"] ?? "").trim().toLowerCase() === "production" ||
  (env["VERCEL_ENV"] ?? "").trim().toLowerCase() === "production" ||
  (env["K_SERVICE"] ?? "").trim().length > 0

const hmacSha256 = (data: string, secret: string): Buffer =>
  createHmac("sha256", secret).update(data).digest()

export type SignedTokenType = "session" | "access" | "refresh"

export interface SignedSessionPayload {
  readonly typ?: SignedTokenType | undefined
  readonly sub: string
  readonly kind: "person" | "dev"
  readonly label: string
  readonly sid?: string | undefined
  readonly wos?: string | undefined
  readonly email?: string | undefined
  readonly org?: string | undefined
  readonly npub?: string | undefined
  readonly npk?: string | undefined
  readonly ap?: SessionAuthProvider | undefined
  readonly iat: number
  readonly exp: number
}

const signDomainToken = (
  principal: Pick<
    AuthPrincipal,
    | "accountId"
    | "kind"
    | "label"
    | "sessionId"
    | "workosUserId"
    | "email"
    | "organizationId"
    | "npub"
    | "nostrPubkey"
    | "authProvider"
  >,
  secret: string,
  domain: string,
  typ: SignedTokenType,
  defaultTtlSeconds: number,
  opts?: { readonly nowMs?: number | undefined; readonly ttlSeconds?: number | undefined }
): string => {
  const nowSec = Math.floor((opts?.nowMs ?? Date.now()) / 1000)
  const ttl = opts?.ttlSeconds ?? defaultTtlSeconds
  const sid =
    typeof principal.sessionId === "string" && principal.sessionId.trim().length > 0
      ? principal.sessionId.trim()
      : generateSessionId()
  const payload: SignedSessionPayload = {
    typ,
    sub: principal.accountId,
    kind: principal.kind,
    label: principal.label,
    sid,
    ...(principal.workosUserId ? { wos: principal.workosUserId } : {}),
    ...(principal.email ? { email: principal.email } : {}),
    ...(principal.organizationId ? { org: principal.organizationId } : {}),
    ...(principal.npub ? { npub: principal.npub } : {}),
    ...(principal.nostrPubkey ? { npk: principal.nostrPubkey } : {}),
    ...(principal.authProvider ? { ap: principal.authProvider } : {}),
    iat: nowSec,
    exp: nowSec + ttl
  }
  const encoded = b64urlEncode(JSON.stringify(payload))
  const sig = hmacSha256(`${domain}${encoded}`, secret).toString("base64url")
  return `${encoded}.${sig}`
}

const verifyDomainToken = (
  rawToken: string,
  secret: string,
  domain: string,
  expectedTyp: SignedTokenType,
  nowMs: number,
  fallbackSidMaterial: string
): AuthPrincipal | null => {
  if (secret.length === 0) return null
  const dot = rawToken.indexOf(".")
  if (dot <= 0 || dot >= rawToken.length - 1 || rawToken.indexOf(".", dot + 1) !== -1) {
    return null
  }
  const encoded = rawToken.slice(0, dot)
  const sigStr = rawToken.slice(dot + 1)
  let actualSig: Buffer
  try {
    actualSig = Buffer.from(sigStr, "base64url")
  } catch {
    return null
  }
  const expectedSig = hmacSha256(`${domain}${encoded}`, secret)
  if (actualSig.length !== expectedSig.length || !timingSafeEqual(actualSig, expectedSig)) {
    return null
  }
  try {
    const parsed = JSON.parse(b64urlDecode(encoded)) as Partial<SignedSessionPayload>
    if (
      parsed.typ !== expectedTyp ||
      typeof parsed.sub !== "string" ||
      parsed.sub.length === 0 ||
      (parsed.kind !== "person" && parsed.kind !== "dev") ||
      typeof parsed.exp !== "number"
    ) {
      return null
    }
    const nowSec = Math.floor(nowMs / 1000)
    if (parsed.exp <= nowSec) return null
    const sessionId =
      typeof parsed.sid === "string" && parsed.sid.trim().length > 0
        ? parsed.sid.trim()
        : deriveFallbackSessionId(`cookie:${fallbackSidMaterial}`)
    return {
      accountId: parsed.sub,
      kind: parsed.kind,
      authMethod: "session_cookie",
      label: typeof parsed.label === "string" ? parsed.label : parsed.sub,
      sessionId,
      ...(typeof parsed.wos === "string" && parsed.wos.length > 0 ? { workosUserId: parsed.wos } : {}),
      ...(typeof parsed.email === "string" && parsed.email.length > 0 ? { email: parsed.email } : {}),
      ...(typeof parsed.org === "string" && parsed.org.length > 0 ? { organizationId: parsed.org } : {}),
      ...(typeof parsed.npub === "string" && parsed.npub.length > 0 ? { npub: parsed.npub } : {}),
      ...(typeof parsed.npk === "string" && parsed.npk.length > 0 ? { nostrPubkey: parsed.npk } : {}),
      ...(normalizeSessionAuthProvider(parsed.ap) !== undefined
        ? { authProvider: normalizeSessionAuthProvider(parsed.ap) }
        : {})
    }
  } catch {
    return null
  }
}

export const signSessionToken = (
  principal: Pick<
    AuthPrincipal,
    | "accountId"
    | "kind"
    | "label"
    | "sessionId"
    | "workosUserId"
    | "email"
    | "organizationId"
    | "npub"
    | "nostrPubkey"
    | "authProvider"
  >,
  secret: string,
  opts?: { readonly nowMs?: number | undefined; readonly ttlSeconds?: number | undefined }
): string => signDomainToken(principal, secret, SESSION_TOKEN_DOMAIN, "session", 60 * 60 * 24 * 14, opts)

export const NATIVE_ACCESS_TOKEN_PREFIX = "oa_at_"
export const NATIVE_REFRESH_TOKEN_PREFIX = "oa_rt_"

export const signNativeAccessToken = (
  principal: Pick<
    AuthPrincipal,
    "accountId" | "kind" | "label" | "sessionId" | "workosUserId" | "email" | "organizationId"
  >,
  secret: string,
  opts?: { readonly nowMs?: number | undefined; readonly ttlSeconds?: number | undefined }
): string =>
  `${NATIVE_ACCESS_TOKEN_PREFIX}${signDomainToken(principal, secret, NATIVE_ACCESS_TOKEN_DOMAIN, "access", 3600, opts)}`

export const signNativeRefreshToken = (
  principal: Pick<
    AuthPrincipal,
    "accountId" | "kind" | "label" | "sessionId" | "workosUserId" | "email" | "organizationId"
  >,
  secret: string,
  opts?: { readonly nowMs?: number | undefined; readonly ttlSeconds?: number | undefined }
): string =>
  `${NATIVE_REFRESH_TOKEN_PREFIX}${signDomainToken(principal, secret, NATIVE_REFRESH_TOKEN_DOMAIN, "refresh", 60 * 60 * 24 * 30, opts)}`

export const verifyRefreshToken = (
  token: string,
  secret: string,
  nowMs = Date.now()
): AuthPrincipal | null => {
  const trimmed = token.trim()
  if (!trimmed.startsWith(NATIVE_REFRESH_TOKEN_PREFIX)) {
    return null
  }
  const raw = trimmed.slice(NATIVE_REFRESH_TOKEN_PREFIX.length)
  const verified = verifyDomainToken(
    raw,
    secret,
    NATIVE_REFRESH_TOKEN_DOMAIN,
    "refresh",
    nowMs,
    trimmed
  )
  return verified !== null ? { ...verified, authMethod: "bearer" as const } : null
}

export const signPendingMagicEmail = (
  email: string,
  secret: string,
  nowMs = Date.now()
): string => {
  const payload = {
    email: email.trim().toLowerCase(),
    exp: Math.floor(nowMs / 1000) + 600
  }
  const encoded = b64urlEncode(JSON.stringify(payload))
  const sig = hmacSha256(`magic:${encoded}`, secret).toString("base64url")
  return `${encoded}.${sig}`
}

export const verifyPendingMagicEmail = (
  pending: string,
  secret: string,
  nowMs = Date.now()
): string | null => {
  const dot = pending.indexOf(".")
  if (dot <= 0 || dot >= pending.length - 1 || pending.indexOf(".", dot + 1) !== -1) return null
  const encoded = pending.slice(0, dot)
  const sigStr = pending.slice(dot + 1)
  let actualSig: Buffer
  try {
    actualSig = Buffer.from(sigStr, "base64url")
  } catch {
    return null
  }
  const expectedSig = hmacSha256(`magic:${encoded}`, secret)
  if (actualSig.length !== expectedSig.length || !timingSafeEqual(actualSig, expectedSig)) {
    return null
  }
  try {
    const parsed = JSON.parse(b64urlDecode(encoded)) as { email?: unknown; exp?: unknown }
    if (typeof parsed.email !== "string" || typeof parsed.exp !== "number") return null
    if (parsed.exp <= Math.floor(nowMs / 1000)) return null
    return parsed.email
  } catch {
    return null
  }
}

export const verifySessionToken = (
  token: string,
  secret: string,
  nowMs = Date.now()
): AuthPrincipal | null => {
  const trimmed = token.trim()
  if (trimmed.length === 0 || trimmed.startsWith(NATIVE_REFRESH_TOKEN_PREFIX)) {
    return null
  }
  if (trimmed.startsWith(NATIVE_ACCESS_TOKEN_PREFIX)) {
    return verifyDomainToken(
      trimmed.slice(NATIVE_ACCESS_TOKEN_PREFIX.length),
      secret,
      NATIVE_ACCESS_TOKEN_DOMAIN,
      "access",
      nowMs,
      trimmed
    )
  }
  return verifyDomainToken(trimmed, secret, SESSION_TOKEN_DOMAIN, "session", nowMs, trimmed)
}

export const OAUTH_STATE_COOKIE_NAME = "oa_oauth_state"

export interface OAuthStatePayload {
  readonly nonce: string
  readonly returnTo: string
  readonly returnOrigin?: string | undefined
  readonly accountId?: string | undefined
  readonly workosUserId?: string | undefined
  readonly organizationId?: string | undefined
  readonly email?: string | undefined
  readonly label?: string | undefined
  readonly nativeRedirectUri?: string | undefined
  readonly agentRegistrationId?: string | undefined
  readonly oauthProvider?: "google" | "apple" | "github" | undefined
}

export const signOAuthState = (
  data: OAuthStatePayload,
  secret: string,
  nowMs = Date.now()
): string => {
  const payload = {
    typ: "oauth_state" as const,
    nonce: data.nonce,
    returnTo: data.returnTo,
    ...(data.returnOrigin ? { returnOrigin: data.returnOrigin } : {}),
    ...(data.accountId ? { accountId: data.accountId } : {}),
    ...(data.workosUserId ? { workosUserId: data.workosUserId } : {}),
    ...(data.organizationId ? { organizationId: data.organizationId } : {}),
    ...(data.email ? { email: data.email } : {}),
    ...(data.label ? { label: data.label } : {}),
    ...(data.nativeRedirectUri ? { nativeRedirectUri: data.nativeRedirectUri } : {}),
    ...(data.agentRegistrationId ? { agentRegistrationId: data.agentRegistrationId } : {}),
    ...(data.oauthProvider ? { oauthProvider: data.oauthProvider } : {}),
    exp: Math.floor(nowMs / 1000) + 600
  }
  const encoded = b64urlEncode(JSON.stringify(payload))
  const sig = hmacSha256(`${OAUTH_STATE_DOMAIN}${encoded}`, secret).toString("base64url")
  return `${encoded}.${sig}`
}

export const verifyOAuthState = (
  token: string,
  secret: string,
  nowMs = Date.now()
): OAuthStatePayload | null => {
  if (secret.length === 0) return null
  const dot = token.indexOf(".")
  if (dot <= 0 || dot >= token.length - 1 || token.indexOf(".", dot + 1) !== -1) return null
  const encoded = token.slice(0, dot)
  const sigStr = token.slice(dot + 1)
  let actualSig: Buffer
  try {
    actualSig = Buffer.from(sigStr, "base64url")
  } catch {
    return null
  }
  const expectedSig = hmacSha256(`${OAUTH_STATE_DOMAIN}${encoded}`, secret)
  if (actualSig.length !== expectedSig.length || !timingSafeEqual(actualSig, expectedSig)) return null
  try {
    const parsed = JSON.parse(b64urlDecode(encoded)) as {
      typ?: unknown
      nonce?: unknown
      returnTo?: unknown
      returnOrigin?: unknown
      accountId?: unknown
      workosUserId?: unknown
      organizationId?: unknown
      email?: unknown
      label?: unknown
      nativeRedirectUri?: unknown
      agentRegistrationId?: unknown
      oauthProvider?: unknown
      exp?: unknown
    }
    if (
      parsed.typ !== "oauth_state" ||
      typeof parsed.nonce !== "string" ||
      typeof parsed.returnTo !== "string" ||
      typeof parsed.exp !== "number"
    ) {
      return null
    }
    if (parsed.exp <= Math.floor(nowMs / 1000)) return null
    return {
      nonce: parsed.nonce,
      returnTo: parsed.returnTo,
      ...(typeof parsed.returnOrigin === "string" && parsed.returnOrigin.trim().length > 0
        ? { returnOrigin: parsed.returnOrigin.trim() }
        : {}),
      ...(typeof parsed.accountId === "string" && parsed.accountId.trim().length > 0
        ? { accountId: parsed.accountId.trim() }
        : {}),
      ...(typeof parsed.workosUserId === "string" && parsed.workosUserId.trim().length > 0
        ? { workosUserId: parsed.workosUserId.trim() }
        : {}),
      ...(typeof parsed.organizationId === "string" && parsed.organizationId.trim().length > 0
        ? { organizationId: parsed.organizationId.trim() }
        : {}),
      ...(typeof parsed.email === "string" && parsed.email.trim().length > 0
        ? { email: parsed.email.trim() }
        : {}),
      ...(typeof parsed.label === "string" && parsed.label.trim().length > 0
        ? { label: parsed.label.trim() }
        : {}),
      ...(typeof parsed.nativeRedirectUri === "string" && parsed.nativeRedirectUri.trim().length > 0
        ? { nativeRedirectUri: parsed.nativeRedirectUri.trim() }
        : {}),
      ...(typeof parsed.agentRegistrationId === "string" &&
      parsed.agentRegistrationId.trim().length > 0
        ? { agentRegistrationId: parsed.agentRegistrationId.trim() }
        : {}),
      ...(parsed.oauthProvider === "google" ||
      parsed.oauthProvider === "apple" ||
      parsed.oauthProvider === "github"
        ? { oauthProvider: parsed.oauthProvider }
        : {})
    }
  } catch {
    return null
  }
}

export const formatSessionSetCookie = (token: string, opts?: { readonly secure?: boolean | undefined; readonly maxAgeSeconds?: number | undefined }): string => {
  const maxAge = opts?.maxAgeSeconds ?? 60 * 60 * 24 * 14
  const secure = opts?.secure ?? true
  return [
    `${SESSION_COOKIE_NAME}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
    ...(secure ? ["Secure"] : [])
  ].join("; ")
}

export const formatClearSessionCookie = (secure = true): string =>
  [
    `${SESSION_COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
    ...(secure ? ["Secure"] : [])
  ].join("; ")

const extractCookie = (cookieHeader: string | undefined, name: string): string | null => {
  if (!cookieHeader) return null
  const prefix = `${name}=`
  for (const part of cookieHeader.split(";")) {
    const trimmed = part.trim()
    if (trimmed.startsWith(prefix)) {
      return trimmed.slice(prefix.length)
    }
  }
  return null
}

export interface Nip98ParsedEvent {
  readonly id: string
  readonly pubkey: string
  readonly createdAt: number
  readonly kind: number
  readonly method: string
  readonly url: string
  readonly sig: string
}

export interface Nip98VerifiedEvent extends Nip98ParsedEvent {
  readonly npub: string
}

/**
 * Bounded in-memory NIP-98 replay cache backed by Effect `Ref` that rejects
 * duplicate event IDs within TTL (#14510).
 */
export class Nip98ReplayCache {
  private readonly seen: Map<string, number>
  private readonly maxEntries: number
  private readonly ttlMs: number

  constructor(
    opts?: { readonly maxEntries?: number | undefined; readonly ttlMs?: number | undefined }
  ) {
    this.seen = new Map<string, number>()
    this.maxEntries = Math.max(16, opts?.maxEntries ?? 4_096)
    this.ttlMs = Math.max(10_000, opts?.ttlMs ?? 180_000)
  }

  static make(opts?: {
    readonly maxEntries?: number | undefined
    readonly ttlMs?: number | undefined
  }): Effect.Effect<Nip98ReplayCache> {
    return Effect.sync(() => new Nip98ReplayCache(opts))
  }

  private evictExpired(nowMs: number): void {
    const seen = this.seen
    for (const [id, expiresAt] of seen) {
      if (expiresAt <= nowMs) {
        seen.delete(id)
      }
    }
  }

  /**
   * Returns `true` if `eventId` is fresh and records it; returns `false` on replay.
   */
  checkAndRecord(eventId: string, nowMs = Date.now()): boolean {
    const clean = eventId.trim().toLowerCase()
    if (clean.length === 0) return false
    const seen = this.seen
    const existing = seen.get(clean)
    if (existing !== undefined && existing > nowMs) {
      return false
    }
    this.evictExpired(nowMs)
    if (seen.size >= this.maxEntries) {
      const oldestKey = seen.keys().next().value
      if (typeof oldestKey === "string") {
        seen.delete(oldestKey)
      }
    }
    seen.set(clean, nowMs + this.ttlMs)
    return true
  }

  /** Effectful replay check using Effect `Clock.currentTimeMillis` (deterministic under `TestClock`) (#14510). */
  readonly checkAndRecordEffect = Effect.fn("Nip98ReplayCache.checkAndRecord")(
    function*(this: Nip98ReplayCache, eventId: string) {
      const nowMs = yield* Clock.currentTimeMillis
      return this.checkAndRecord(eventId, nowMs)
    }
  )

  get size(): number {
    return this.seen.size
  }
}

export interface Nip98ReplayCacheApi {
  readonly checkAndRecord: (eventId: string) => Effect.Effect<boolean>
  readonly clear: Effect.Effect<void>
}

export class Nip98ReplayCacheService extends Context.Service<
  Nip98ReplayCacheService,
  Nip98ReplayCacheApi
>()("@openagentsinc/web/Nip98ReplayCacheService") {}

/**
 * Effect `Cache.make`-backed NIP-98 replay cache with bounded capacity and TTL
 * honoring Effect `Clock` / `TestClock` (#14510).
 */
export const makeNip98ReplayCacheLayer = (opts?: {
  readonly maxEntries?: number | undefined
  readonly ttlMs?: number | undefined
}): Layer.Layer<Nip98ReplayCacheService> =>
  Layer.effect(
    Nip98ReplayCacheService,
    Effect.gen(function*() {
      const capacity = Math.max(16, opts?.maxEntries ?? 4_096)
      const ttlMs = Math.max(10_000, opts?.ttlMs ?? 180_000)
      const cache = yield* Cache.make<string, true>({
        capacity,
        timeToLive: Duration.millis(ttlMs),
        lookup: () => Effect.succeed(true as const)
      })
      const checkAndRecord = Effect.fn("Nip98ReplayCacheService.checkAndRecord")(function*(
        eventId: string
      ) {
        const clean = eventId.trim().toLowerCase()
        if (clean.length === 0) return false
        const alreadySeen = yield* Cache.has(cache, clean)
        if (alreadySeen) return false
        yield* Cache.set(cache, clean, true as const)
        return true
      })
      return {
        checkAndRecord,
        clear: Cache.invalidateAll(cache)
      }
    })
  )

const normalizeAuthUrl = (raw: string): string | null => {
  try {
    const parsed = new URL(raw.trim())
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null
    const pathname = parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, "") : parsed.pathname
    return `${parsed.origin.toLowerCase()}${pathname}${parsed.search}`
  } catch {
    return null
  }
}

/**
 * Cryptographically verifies a NIP-98 `Authorization: Nostr <base64>` header:
 *  - kind === 27235
 *  - Exact NIP-01 SHA-256 event ID check
 *  - Real BIP-340 Schnorr signature verification over secp256k1
 *  - Strict timestamp skew window (default ±60s)
 *  - Exact `method` tag and valid/matching `u` URL tag
 *  - Bounded replay protection when `replayCache` is supplied
 */
export const verifyNip98AuthHeader = (
  header: string | undefined,
  opts: {
    readonly expectedMethod: string
    readonly expectedUrl?: string | undefined
    readonly nowMs?: number | undefined
    readonly maxSkewSeconds?: number | undefined
    readonly replayCache?: Nip98ReplayCache | undefined
  }
): Nip98VerifiedEvent | null => {
  if (!header || !header.startsWith("Nostr ")) return null
  const rawB64 = header.slice(6).trim()
  if (rawB64.length === 0) return null
  try {
    const json = Buffer.from(rawB64, "base64").toString("utf8")
    const ev = JSON.parse(json) as Record<string, unknown>
    if (ev["kind"] !== 27235) return null
    const sigCheck = verifyNostrEvent(ev)
    if (!sigCheck.ok) return null
    const signed = ev as unknown as SignedNostrEvent
    const nowMs = opts.nowMs ?? Date.now()
    const nowSec = Math.floor(nowMs / 1000)
    const maxSkew = opts.maxSkewSeconds ?? 60
    if (Math.abs(nowSec - signed.created_at) > maxSkew) return null

    let method = ""
    let url = ""
    for (const tag of signed.tags) {
      if (tag.length >= 2) {
        if (tag[0] === "method" && method.length === 0) method = tag[1]!.trim().toUpperCase()
        if (tag[0] === "u" && url.length === 0) url = tag[1]!.trim()
      }
    }
    if (method !== opts.expectedMethod.trim().toUpperCase()) return null
    const normUrl = normalizeAuthUrl(url)
    if (!normUrl) return null
    if (opts.expectedUrl !== undefined && opts.expectedUrl.trim().length > 0) {
      const normExpected = normalizeAuthUrl(opts.expectedUrl)
      if (!normExpected || normExpected !== normUrl) return null
    }
    if (opts.replayCache && !opts.replayCache.checkAndRecord(signed.id, nowMs)) {
      return null
    }
    return {
      id: signed.id,
      pubkey: signed.pubkey,
      npub: pubkeyHexToNpub(signed.pubkey),
      createdAt: signed.created_at,
      kind: signed.kind,
      method,
      url,
      sig: signed.sig
    }
  } catch {
    return null
  }
}

export interface AuthConfig {
  readonly mode: "dev" | "required"
  readonly sessionSecret: string
  readonly apiTokens: ReadonlyMap<string, AuthPrincipal>
  readonly defaultDevAccount: string
  readonly meshApiKeyVerifier?: MeshApiKeyVerifier | undefined
  readonly revocationStore?: SessionRevocationStoreApi | undefined
  readonly now?: (() => number) | undefined
}

const extractPathname = (requestUrl?: string): string => {
  if (!requestUrl) return ""
  const trimmed = requestUrl.trim()
  if (trimmed.length === 0) return ""
  if (trimmed.startsWith("/")) {
    const qIdx = trimmed.indexOf("?")
    return qIdx === -1 ? trimmed : trimmed.slice(0, qIdx)
  }
  try {
    return new URL(trimmed).pathname
  } catch {
    return ""
  }
}

const isMeshApiKeyScopeAuthorized = (
  scopes: ReadonlyArray<MeshApiKeyScope>,
  method: string,
  requestUrl?: string
): { readonly ok: true } | { readonly ok: false; readonly reason: string } => {
  const upperMethod = method.trim().toUpperCase()
  const isRead = upperMethod === "GET" || upperMethod === "HEAD" || upperMethod === "OPTIONS"
  const pathname = extractPathname(requestUrl)

  if (
    pathname.startsWith("/api/v1/inference") ||
    pathname.startsWith("/api/v1/chat/completions") ||
    pathname.startsWith("/api/v1/completions") ||
    pathname.startsWith("/api/v1/messages") ||
    pathname.startsWith("/api/v1/responses") ||
    pathname.startsWith("/api/mesh/v1/chat/completions")
  ) {
    return scopes.includes("mesh:inference")
      ? { ok: true }
      : { ok: false, reason: "Mesh API key missing required scope: mesh:inference." }
  }
  if (pathname.startsWith("/api/v1/usage/")) {
    return scopes.includes("usage:read") || scopes.includes("mesh:read")
      ? { ok: true }
      : { ok: false, reason: "API key missing required scope: usage:read." }
  }
  if (pathname.startsWith("/api/v1/account/")) {
    return scopes.includes("account:read") || scopes.includes("mesh:read")
      ? { ok: true }
      : { ok: false, reason: "API key missing required scope: account:read." }
  }
  if (pathname.startsWith("/api/v1/pricing/changes")) {
    return scopes.includes("usage:read") || scopes.includes("mesh:read") || scopes.includes("mesh:inference")
      ? { ok: true }
      : { ok: false, reason: "API key missing required scope: usage:read." }
  }
  if (pathname.startsWith("/api/mesh/forge")) {
    if (isRead) {
      return scopes.includes("mesh:forge") || scopes.includes("mesh:read")
        ? { ok: true }
        : { ok: false, reason: "Mesh API key missing required scope: mesh:forge or mesh:read." }
    }
    return scopes.includes("mesh:forge")
      ? { ok: true }
      : { ok: false, reason: "Mesh API key missing required scope: mesh:forge." }
  }
  if (pathname.startsWith("/api/mesh/seller/earnings")) {
    return scopes.includes("account:read") || scopes.includes("usage:read") || scopes.includes("mesh:read")
      ? { ok: true }
      : { ok: false, reason: "API key missing required scope: account:read or usage:read." }
  }
  if (pathname.startsWith("/api/mesh/api-keys")) {
    return {
      ok: false,
      reason: "Mesh API keys cannot manage API keys; use an interactive session."
    }
  }
  if (isRead) {
    return scopes.includes("mesh:read") || scopes.includes("mesh:inference") || scopes.includes("mesh:forge")
      ? { ok: true }
      : { ok: false, reason: "Mesh API key missing required read scope." }
  }
  return scopes.length > 0
    ? { ok: true }
    : { ok: false, reason: "Mesh API key has no active scopes." }
}

const parseApiTokens = (raw: string | undefined): Map<string, AuthPrincipal> => {
  const map = new Map<string, AuthPrincipal>()
  if (!raw) return map
  // Format: "token1:acct_1,token2:acct_2"
  for (const entry of raw.split(",")) {
    const trimmed = entry.trim()
    if (!trimmed) continue
    const sep = trimmed.indexOf(":")
    if (sep <= 0 || sep >= trimmed.length - 1) continue
    const token = trimmed.slice(0, sep).trim()
    const accountId = trimmed.slice(sep + 1).trim()
    if (token.length > 0 && accountId.length > 0) {
      map.set(token, {
        accountId,
        kind: "person",
        authMethod: "bearer",
        label: accountId,
        sessionId: deriveFallbackSessionId(`api_token:${accountId}:${token}`)
      })
    }
  }
  return map
}

export interface AuthServiceApi {
  readonly mode: "dev" | "required"
  readonly sessionSecret: string
  readonly resolveHeaders: (
    headers: Readonly<Record<string, string | undefined>>,
    method: string,
    requestUrl?: string | undefined
  ) => Effect.Effect<AuthPrincipal, AuthError>
  readonly readCookie: (
    headers: Readonly<Record<string, string | undefined>>,
    name: string
  ) => string | null
  readonly isSessionRevoked?:
    | ((sessionId: string, nowMs?: number | undefined) => Effect.Effect<boolean, AuthError>)
    | undefined
  readonly revokeSession?:
    | ((
        accountId: string,
        sessionId: string,
        opts?: {
          readonly reason?: string | undefined
          readonly revokedAtMs?: number | undefined
          readonly expiresAtMs?: number | undefined
        }
      ) => Effect.Effect<{ readonly ok: true; readonly alreadyRevoked: boolean }, AuthError>)
    | undefined
  readonly preUpgradeMiddleware?: PreUpgradeMiddleware | undefined
}

export interface ResolvedAuthServiceApi extends AuthServiceApi {
  readonly isSessionRevoked: (
    sessionId: string,
    nowMs?: number | undefined
  ) => Effect.Effect<boolean, AuthError>
  readonly revokeSession: (
    accountId: string,
    sessionId: string,
    opts?: {
      readonly reason?: string | undefined
      readonly revokedAtMs?: number | undefined
      readonly expiresAtMs?: number | undefined
    }
  ) => Effect.Effect<{ readonly ok: true; readonly alreadyRevoked: boolean }, AuthError>
  readonly preUpgradeMiddleware: PreUpgradeMiddleware
}

export class Auth extends Context.Service<Auth, AuthServiceApi>()("openagents/Auth") {
  static readonly make = (config: AuthConfig): AuthServiceApi => {
    const nip98ReplayCache = new Nip98ReplayCache()
    const revocationStore = config.revocationStore

    const resolveHeaders = (
      headers: Readonly<Record<string, string | undefined>>,
      method: string,
      requestUrl?: string | undefined
    ): Effect.Effect<AuthPrincipal, AuthError> =>
      Effect.gen(function* () {
          // 1. Signed HttpOnly session cookie
          const cookieToken = extractCookie(headers["cookie"], SESSION_COOKIE_NAME)
          if (cookieToken && config.sessionSecret.length > 0) {
            const verified = verifySessionToken(cookieToken, config.sessionSecret, config.now?.())
            if (verified !== null) return verified
          }

          // 2. Authorization header (Bearer token or NIP-98 Nostr event) or x-api-key header
          // (`Authorization` wins when both are present, matching OpenAI + Anthropic SDK conventions).
          const rawAuthHeader = headers["authorization"]
          const rawXApiKey = (headers["x-api-key"] ?? "").trim()
          const authHeader =
            rawAuthHeader && rawAuthHeader.trim().length > 0
              ? rawAuthHeader
              : rawXApiKey.length > 0
                ? `Bearer ${rawXApiKey}`
                : undefined
          if (authHeader && authHeader.startsWith("Bearer ")) {
            const rawToken = authHeader.slice(7).trim()
            if (rawToken.startsWith(MESH_API_KEY_PREFIX)) {
              if (!config.meshApiKeyVerifier) {
                return yield* Effect.fail(new AuthError("Invalid or unrecognized Mesh API key.", 401))
              }
              const verifiedKey = yield* config.meshApiKeyVerifier.verifyBearerToken(rawToken)
              if (verifiedKey === null) {
                return yield* Effect.fail(new AuthError("Invalid or revoked Mesh API key.", 401))
              }
              const scopeCheck = isMeshApiKeyScopeAuthorized(
                verifiedKey.scopes,
                method,
                requestUrl
              )
              if (!scopeCheck.ok) {
                return yield* Effect.fail(new AuthError(scopeCheck.reason, 403))
              }
              return {
                accountId: verifiedKey.accountId,
                kind: "person" as const,
                authMethod: "bearer" as const,
                label: verifiedKey.label || verifiedKey.prefix,
                sessionId: deriveFallbackSessionId(
                  `mesh_api_key:${verifiedKey.accountId}:${verifiedKey.keyId}`
                ),
                oauthScopes: verifiedKey.scopes,
                meshApiKeyId: verifiedKey.keyId,
                meshApiKeyMinTier: verifiedKey.minTier,
                meshApiKeyScopes: verifiedKey.scopes,
                ...(verifiedKey.whiteLabel !== undefined
                  ? { meshApiKeyWhiteLabel: verifiedKey.whiteLabel }
                  : {}),
                ...(verifiedKey.promptCacheMode !== undefined
                  ? { meshApiKeyPromptCacheMode: verifiedKey.promptCacheMode }
                  : {})
              }
            }
            const mcpSecret = resolveMcpSigningSecret(config.sessionSecret)
            if (mcpSecret.length > 0 && rawToken.startsWith(`${MCP_TOKEN_PREFIX}.`)) {
              const fwdHost = headers["x-forwarded-host"]?.split(",")[0]?.trim()
              const host = fwdHost || headers["host"]?.trim()
              let expectedAud: ReadonlyArray<string> | undefined = undefined
              if (host && host.length > 0) {
                const fwdProto = headers["x-forwarded-proto"]?.split(",")[0]?.trim()
                const isLocal =
                  host.startsWith("127.0.0.1") ||
                  host.startsWith("localhost") ||
                  host.startsWith("[::1]")
                const proto = fwdProto || (isLocal ? "http" : "https")
                const origin = `${proto}://${host}`
                expectedAud = [`${origin}/api/v1`, `${origin}/mcp`, `${origin}/mcp/gateway`]
              } else if (requestUrl && /^https?:\/\//i.test(requestUrl)) {
                try {
                  const origin = new URL(requestUrl).origin
                  expectedAud = [`${origin}/api/v1`, `${origin}/mcp`, `${origin}/mcp/gateway`]
                } catch {
                  expectedAud = undefined
                }
              }
              const mcpVerified = verifyMcpAccessToken(rawToken, mcpSecret, expectedAud)
              if (mcpVerified.status === "invalid") {
                return yield* Effect.fail(new AuthError(mcpVerified.reason, 401))
              }
              if (mcpVerified.status === "ok") {
                const upperMethod = method.trim().toUpperCase()
                const isReadMethod =
                  upperMethod === "GET" || upperMethod === "HEAD" || upperMethod === "OPTIONS"
                const scopes = mcpVerified.payload.scopes
                const hasScope = isReadMethod
                  ? scopes.includes("mcp:read") || scopes.includes("mcp:write")
                  : scopes.includes("mcp:write")
                if (!hasScope) {
                  return yield* Effect.fail(
                    new AuthError(
                      `Insufficient token scope for ${upperMethod} (requires ${isReadMethod ? "mcp:read" : "mcp:write"}).`,
                      403
                    )
                  )
                }
                return {
                  accountId: mcpVerified.payload.accountId,
                  kind: mcpVerified.payload.kind,
                  authMethod: "bearer" as const,
                  label: mcpVerified.payload.label,
                  sessionId: mcpVerified.payload.sessionId,
                  ...(mcpVerified.payload.email !== undefined
                    ? { email: mcpVerified.payload.email }
                    : {}),
                  oauthScopes: scopes,
                  ...(mcpVerified.payload.defaultTeamId !== undefined
                    ? { defaultTeamId: mcpVerified.payload.defaultTeamId }
                    : {}),
                  ...(mcpVerified.payload.defaultProjectId !== undefined
                    ? { defaultProjectId: mcpVerified.payload.defaultProjectId }
                    : {}),
                  ...(mcpVerified.payload.defaultAccess !== undefined
                    ? { defaultAccess: mcpVerified.payload.defaultAccess }
                    : {})
                }
              }
            }
            if (config.sessionSecret.length > 0) {
              const verified = verifySessionToken(rawToken, config.sessionSecret, config.now?.())
              if (verified !== null) {
                return { ...verified, authMethod: "bearer" as const }
              }
            }
            for (const [candidate, principal] of config.apiTokens) {
              const a = Buffer.from(rawToken)
              const b = Buffer.from(candidate)
              if (a.length === b.length && timingSafeEqual(a, b)) {
                return principal.sessionId && principal.sessionId.trim().length > 0
                  ? principal
                  : {
                    ...principal,
                    sessionId: deriveFallbackSessionId(`api_token:${principal.accountId}:${rawToken}`)
                  }
              }
            }
          }

          // 3. Cryptographically verified NIP-98 Nostr HTTP auth (BIP-340 Schnorr + ±60s skew + replay protection)
          if (authHeader && authHeader.startsWith("Nostr ")) {
            let expectedNip98Url = requestUrl
            if (requestUrl !== undefined && requestUrl.startsWith("/")) {
              const fwdHost = headers["x-forwarded-host"]?.split(",")[0]?.trim()
              const host = fwdHost || headers["host"]?.trim()
              if (host && host.length > 0) {
                const fwdProto = headers["x-forwarded-proto"]?.split(",")[0]?.trim()
                const isLocal =
                  host.startsWith("127.0.0.1") ||
                  host.startsWith("localhost") ||
                  host.startsWith("[::1]")
                const proto = fwdProto || (isLocal ? "http" : "https")
                expectedNip98Url = `${proto}://${host}${requestUrl}`
              } else {
                expectedNip98Url = undefined
              }
            }
            const nip98 = verifyNip98AuthHeader(authHeader, {
              expectedMethod: method,
              expectedUrl: expectedNip98Url,
              replayCache: nip98ReplayCache
            })
            if (nip98 !== null) {
              return {
                accountId: `npub_${nip98.pubkey.slice(0, 16)}`,
                kind: "person" as const,
                authMethod: "nip98" as const,
                label: `nostr:${nip98.npub.slice(0, 14)}`,
                npub: nip98.npub,
                nostrPubkey: nip98.pubkey,
                sessionId: deriveFallbackSessionId(`nip98:${nip98.pubkey}`)
              }
            }
            // Explicitly reject forged, expired, or replayed NIP-98 headers rather than falling back to dev_local
            return null
          }

          // 4. Dev/preview fallback when OA_AUTH_MODE !== "required"
          if (config.mode === "dev") {
            return {
              accountId: config.defaultDevAccount,
              kind: "dev" as const,
              authMethod: "dev_local" as const,
              label: "Local / Preview",
              sessionId: deriveFallbackSessionId(`dev:${config.defaultDevAccount}`)
            }
          }

          return null
        }).pipe(
          Effect.flatMap((principal) => {
            if (principal === null) {
              return Effect.fail(new AuthError("Authentication required", 401))
            }
            if (principal.authMethod === "dev_local" || !revocationStore) {
              return Effect.succeed(principal)
            }
            const sid = resolvePrincipalSessionId(principal)
            return revocationStore.isSessionRevoked(sid, config.now?.()).pipe(
              Effect.flatMap((revoked) =>
                revoked
                  ? Effect.fail(new AuthError("Session has been revoked.", 401))
                  : Effect.succeed(principal)
              )
            )
          })
        )

    const preUpgradeMiddleware: PreUpgradeMiddleware = (req: PreUpgradeRequest) =>
      resolveHeaders(req.headers, "GET", req.path).pipe(
        Effect.map((principal) => ({
          allow: true as const,
          actor: {
            id: principal.accountId,
            roles: [principal.kind]
          },
          ...(req.clientIp !== undefined ? { clientIp: req.clientIp } : {}),
          metadata: {
            principal,
            sessionId: resolvePrincipalSessionId(principal)
          }
        })),
        Effect.catch((err) =>
          Effect.succeed({
            allow: false as const,
            status: (err.status === 403 ? 403 : 401) as 401 | 403,
            reason: err.message
          })
        )
      )

    return {
      mode: config.mode,
      sessionSecret: config.sessionSecret,
      readCookie: (headers, name) => extractCookie(headers["cookie"], name),
      resolveHeaders,
      isSessionRevoked: (sessionId, nowMs) =>
        revocationStore ? revocationStore.isSessionRevoked(sessionId, nowMs) : Effect.succeed(false),
      revokeSession: (accountId, sessionId, opts) =>
        revocationStore
          ? revocationStore.revokeSession({
              sid: sessionId,
              accountId,
              reason: opts?.reason,
              revokedAtMs: opts?.revokedAtMs,
              expiresAtMs: opts?.expiresAtMs
            })
          : Effect.succeed({ ok: true as const, alreadyRevoked: false }),
      preUpgradeMiddleware
    }
  }

  static readonly makeEffuseDb = (
    config: Omit<AuthConfig, "revocationStore"> & {
      readonly db: DbApi
      readonly now?: (() => number) | undefined
    }
  ): ResolvedAuthServiceApi =>
    Auth.make({
      ...config,
      revocationStore: SessionRevocationStore.makeEffuseDb({
        db: config.db,
        mode: config.db.dialect === "sqlite" ? "memory" : "effuse_db",
        now: config.now
      })
    }) as ResolvedAuthServiceApi

  static readonly resolveConfigFromEnv = (
    env: Readonly<Record<string, string | undefined>> = process.env
  ): AuthConfig => {
    const explicitMode = (env["OA_AUTH_MODE"] ?? "").trim().toLowerCase()
    const explicitRequired = (env["OA_AUTH_REQUIRED"] ?? "").trim().toLowerCase()
    const workosFlag = (env["OA_WORKOS_ENABLED"] ?? "").trim().toLowerCase()
    const workosDisabledByFlag = workosFlag === "0" || workosFlag === "false"
    const hasWorkOS =
      !workosDisabledByFlag &&
      (env["WORKOS_API_KEY"] ?? env["OA_WORKOS_API_KEY"] ?? "").trim().length > 0 &&
      (env["WORKOS_CLIENT_ID"] ?? env["OA_WORKOS_CLIENT_ID"] ?? "").trim().length > 0
    const mode: "dev" | "required" =
      explicitMode === "dev" || explicitRequired === "0" || explicitRequired === "false"
        ? "dev"
        : explicitMode === "required" ||
            explicitRequired === "1" ||
            explicitRequired === "true" ||
            hasWorkOS
          ? "required"
          : "dev"
    const sessionSecret = (env["OA_SESSION_SECRET"] ?? "").trim()
    if (isProductionEnvironment(env) && sessionSecret.length === 0) {
      throw new Error(
        "OA_SESSION_SECRET is required in production (third-party API key fallbacks are disabled)."
      )
    }
    const apiTokens = parseApiTokens(env["OA_API_TOKENS"])
    const defaultDevAccount = env["OA_DEV_ACCOUNT"] || "acct_local_dev"
    return { mode, sessionSecret, apiTokens, defaultDevAccount }
  }

  static readonly layerEffuseDb = (
    config: Omit<AuthConfig, "revocationStore">
  ): Layer.Layer<Auth, never, Db> =>
    Layer.effect(
      Auth,
      Effect.map(Db, (db) => Auth.makeEffuseDb({ ...config, db }))
    )

  static readonly layerFromEnv: Layer.Layer<Auth> = Layer.effect(
    Auth,
    Effect.gen(function* () {
      const revStoreOpt = yield* Effect.serviceOption(SessionRevocationStore)
      if (revStoreOpt._tag === "Some") {
        return Auth.make({
          ...Auth.resolveConfigFromEnv(),
          revocationStore: revStoreOpt.value
        })
      }
      const dbOpt = yield* Effect.serviceOption(Db)
      if (dbOpt._tag === "Some") {
        return Auth.makeEffuseDb({
          ...Auth.resolveConfigFromEnv(),
          db: dbOpt.value
        })
      }
      const resolved = yield* resolveD1DbRuntimeFromEnv.pipe(Effect.orDie)
      return Auth.make({
        ...Auth.resolveConfigFromEnv(),
        revocationStore: SessionRevocationStore.makeEffuseDb({
          db: resolved.db,
          mode: resolved.mode
        })
      })
    })
  )

  static readonly layerDev = (accountId = "acct_local_dev") =>
    Layer.succeed(
      Auth,
      Auth.make({
        mode: "dev",
        sessionSecret: "",
        apiTokens: new Map(),
        defaultDevAccount: accountId
      })
    )
}
