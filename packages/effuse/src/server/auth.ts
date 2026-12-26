/**
 * Unified `Auth` Service: Session (`rememberFor`, `logoutCurrentDevice`), Passkey `PRF`,
 * SHA-256 Personal Access Tokens (`pat` on BOTH grouped and ungrouped routes), Composable `Guard`s
 * (`or`, `orSession`, `optional`), and Lifecycle Events (`@openagentsinc/effuse/server/auth`).
 */
import * as crypto from "node:crypto"
import { Clock, Context, Duration, Effect, Layer, Option, Result, Schema } from "effect"
import {
  Authenticated,
  CurrentDeviceLogout,
  type EventDefinition,
  Events,
  LoginFailed,
  Logout,
  TokenAuthenticated
} from "./events.js"
import {
  type AuthActorSummary,
  constantTimeEqualStrings,
  EffuseResponse,
  Middleware,
  type MiddlewareDefinition,
  type RequestContext
} from "./middleware.js"

export const SESSION_COOKIE_NAME = "effuse_session" as const
export const REMEMBER_COOKIE_NAME = "effuse_remember" as const

export class AuthenticationError extends Schema.TaggedError<AuthenticationError>()(
  "AuthenticationError",
  {
    code: Schema.Literals([
      "unauthenticated",
      "invalid_credentials",
      "token_expired",
      "token_invalid",
      "insufficient_ability",
      "passkey_invalid"
    ]),
    guard: Schema.optional(Schema.String),
    message: Schema.String
  }
) {}

export function sha256HexString(raw: string | Uint8Array): string {
  return crypto.createHash("sha256").update(raw).digest("hex")
}

export function hashPersonalAccessToken(rawToken: string): string {
  return sha256HexString(rawToken.trim())
}

// ---- Personal Access Tokens (`pat_...` / `oat_...`) ----

export interface PersonalAccessTokenRecord {
  readonly id: string
  readonly tokenSha256: string
  readonly userId: string
  readonly abilities: ReadonlyArray<string>
  readonly expiresAtMs?: number | undefined
  readonly revoked?: boolean | undefined
}

export interface IssuedPersonalAccessToken {
  readonly id: string
  readonly plainTextToken: string
  readonly record: PersonalAccessTokenRecord
}

export function createPersonalAccessTokenRecord(params: {
  readonly userId: string
  readonly abilities?: ReadonlyArray<string> | undefined
  readonly expiresAtMs?: number | undefined
  readonly prefix?: "pat" | "oat" | undefined
}): IssuedPersonalAccessToken {
  const id = `tok_${crypto.randomBytes(8).toString("hex")}`
  const secret = crypto.randomBytes(24).toString("base64url")
  const prefix = params.prefix ?? "pat"
  const plainTextToken = `${prefix}_${id}_${secret}`
  const record: PersonalAccessTokenRecord = {
    id,
    tokenSha256: hashPersonalAccessToken(plainTextToken),
    userId: params.userId,
    abilities: params.abilities ?? ["*"],
    ...(params.expiresAtMs !== undefined ? { expiresAtMs: params.expiresAtMs } : {})
  }
  return { id, plainTextToken, record }
}

// ---- WebAuthn Passkey PRF Challenge & Assertion Verifier ----

export interface PasskeyCredentialRecord {
  readonly credentialId: string
  readonly userId: string
  readonly rpId: string
  readonly hmacVerifySecret?: Uint8Array | undefined
  readonly publicKeyPem?: string | undefined
  signCount: number
}

export interface PasskeyPrfAssertionInput {
  readonly credentialId: string
  readonly clientDataJSON: string | Uint8Array
  readonly authenticatorData: Uint8Array
  readonly signature: Uint8Array
  readonly prfFirstSalt?: Uint8Array | undefined
  readonly prfSecondSalt?: Uint8Array | undefined
}

export interface VerifiedPasskeyPrfResult {
  readonly credentialId: string
  readonly userId: string
  readonly newSignCount: number
  readonly prfOutputFirst?: Uint8Array | undefined
  readonly prfOutputSecond?: Uint8Array | undefined
}

export function buildTestAuthenticatorData(params: {
  readonly rpId: string
  readonly signCount: number
  readonly userPresent?: boolean | undefined
  readonly userVerified?: boolean | undefined
}): Uint8Array {
  const rpIdHash = crypto.createHash("sha256").update(params.rpId, "utf8").digest()
  let flags = 0
  if (params.userPresent !== false) flags |= 0x01
  if (params.userVerified === true) flags |= 0x04
  const out = new Uint8Array(37)
  out.set(rpIdHash, 0)
  out[32] = flags
  const view = new DataView(out.buffer)
  view.setUint32(33, Math.max(0, Math.trunc(params.signCount)), false)
  return out
}

function safeParseJsonObject(raw: string): Option.Option<object> {
  try {
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === "object" && parsed !== null ? Option.some(parsed) : Option.none()
  } catch {
    return Option.none()
  }
}

function safeVerifyPublicKeyPem(
  signedBytes: Buffer,
  publicKeyPem: string,
  signature: Uint8Array
): boolean {
  try {
    const sigBuf = Buffer.from(signature)
    if (crypto.verify(null, signedBytes, publicKeyPem, sigBuf)) return true
    return crypto.verify("sha256", signedBytes, publicKeyPem, sigBuf)
  } catch {
    return false
  }
}

export const verifyPasskeyPrf: (
  assertion: PasskeyPrfAssertionInput,
  expected: {
    readonly challenge: string
    readonly expectedOrigin: string
    readonly credential: PasskeyCredentialRecord
  }
) => Effect.Effect<VerifiedPasskeyPrfResult, AuthenticationError> = Effect.fn(
  "Auth.verifyPasskeyPrf"
)(function* (
  assertion: PasskeyPrfAssertionInput,
  expected: {
    readonly challenge: string
    readonly expectedOrigin: string
    readonly credential: PasskeyCredentialRecord
  }
) {
  const rawClientJson =
    typeof assertion.clientDataJSON === "string"
      ? assertion.clientDataJSON
      : new TextDecoder().decode(assertion.clientDataJSON)
  const clientDataOpt = safeParseJsonObject(rawClientJson)
  if (Option.isNone(clientDataOpt)) {
    return yield* new AuthenticationError({
      code: "passkey_invalid",
      guard: "passkey",
      message: "Malformed WebAuthn clientDataJSON."
    })
  }
  const clientData = clientDataOpt.value
  const cdType = "type" in clientData ? clientData.type : undefined
  const cdChallenge = "challenge" in clientData ? clientData.challenge : undefined
  const cdOrigin = "origin" in clientData ? clientData.origin : undefined
  if (
    cdType !== "webauthn.get" ||
    typeof cdChallenge !== "string" ||
    !constantTimeEqualStrings(cdChallenge, expected.challenge) ||
    cdOrigin !== expected.expectedOrigin
  ) {
    return yield* new AuthenticationError({
      code: "passkey_invalid",
      guard: "passkey",
      message: "Passkey challenge, type, or origin mismatch."
    })
  }

  if (assertion.authenticatorData.byteLength < 37) {
    return yield* new AuthenticationError({
      code: "passkey_invalid",
      guard: "passkey",
      message: "Truncated WebAuthn authenticatorData."
    })
  }
  const expectedRpHash = crypto
    .createHash("sha256")
    .update(expected.credential.rpId, "utf8")
    .digest()
  const actualRpHash = Buffer.from(assertion.authenticatorData.subarray(0, 32))
  if (!crypto.timingSafeEqual(expectedRpHash, actualRpHash)) {
    return yield* new AuthenticationError({
      code: "passkey_invalid",
      guard: "passkey",
      message: "Passkey RP ID hash mismatch."
    })
  }
  const flags = assertion.authenticatorData[32] ?? 0
  if ((flags & 0x01) === 0) {
    return yield* new AuthenticationError({
      code: "passkey_invalid",
      guard: "passkey",
      message: "Passkey user-presence bit was not asserted."
    })
  }
  const view = new DataView(
    assertion.authenticatorData.buffer,
    assertion.authenticatorData.byteOffset,
    assertion.authenticatorData.byteLength
  )
  const newSignCount = view.getUint32(33, false)
  if (expected.credential.signCount > 0 && newSignCount <= expected.credential.signCount) {
    return yield* new AuthenticationError({
      code: "passkey_invalid",
      guard: "passkey",
      message: "Passkey signCount regression detected (possible cloned authenticator)."
    })
  }

  const clientDataHash = crypto.createHash("sha256").update(rawClientJson, "utf8").digest()
  const signedBytes = Buffer.concat([
    Buffer.from(assertion.authenticatorData),
    clientDataHash
  ])

  let sigOk = false
  if (expected.credential.publicKeyPem) {
    sigOk = safeVerifyPublicKeyPem(
      signedBytes,
      expected.credential.publicKeyPem,
      assertion.signature
    )
  } else if (expected.credential.hmacVerifySecret) {
    const expectedSig = crypto
      .createHmac("sha256", Buffer.from(expected.credential.hmacVerifySecret))
      .update(signedBytes)
      .digest()
    const actualSig = Buffer.from(assertion.signature)
    sigOk =
      expectedSig.byteLength === actualSig.byteLength &&
      crypto.timingSafeEqual(expectedSig, actualSig)
  }

  if (!sigOk) {
    return yield* new AuthenticationError({
      code: "passkey_invalid",
      guard: "passkey",
      message: "Passkey cryptographic signature verification failed."
    })
  }

  expected.credential.signCount = newSignCount

  const prfKeySeed = expected.credential.hmacVerifySecret ?? signedBytes
  const derivePrf = (salt: Uint8Array | undefined): Uint8Array | undefined => {
    if (!salt) return undefined
    const derived = crypto.hkdfSync(
      "sha256",
      Buffer.from(prfKeySeed),
      Buffer.from(salt),
      Buffer.from(`WebAuthn PRF\0${expected.credential.credentialId}`, "utf8"),
      32
    )
    return new Uint8Array(derived)
  }

  const prfOutputFirst = derivePrf(assertion.prfFirstSalt)
  const prfOutputSecond = derivePrf(assertion.prfSecondSalt)

  return {
    credentialId: expected.credential.credentialId,
    userId: expected.credential.userId,
    newSignCount,
    ...(prfOutputFirst !== undefined ? { prfOutputFirst } : {}),
    ...(prfOutputSecond !== undefined ? { prfOutputSecond } : {})
  }
})

// ---- In-Memory / Pluggable Unified Auth Store & Service ----

export interface DeviceSessionRow {
  readonly sessionId: string
  readonly userId: string
  readonly userEpoch: number
  readonly expiresAtMs: number
}

export interface RememberSelectorRow {
  readonly selector: string
  readonly validatorSha256: string
  readonly userId: string
  readonly userEpoch: number
  readonly expiresAtMs: number
}

export interface AuthStateStore {
  readonly registerUser: (actor: AuthActorSummary) => void
  readonly findUserById: (userId: string) => AuthActorSummary | undefined
  readonly getUserEpoch: (userId: string) => number
  readonly bumpUserEpochAndPurgeAllDevices: (userId: string) => void
  readonly createDeviceSession: (userId: string, nowMs: number, ttlMs: number) => DeviceSessionRow
  readonly getValidDeviceSession: (sessionId: string, nowMs: number) => DeviceSessionRow | undefined
  readonly deleteSingleDeviceSession: (sessionId: string) => void
  readonly issueRememberToken: (
    userId: string,
    nowMs: number,
    ttlMs: number
  ) => {
    readonly selector: string
    readonly cookieValue: string
  }
  readonly verifyRememberCookie: (
    cookieValue: string,
    nowMs: number
  ) => RememberSelectorRow | undefined
  readonly deleteRememberSelector: (selector: string) => void
  readonly issuePat: (params: {
    readonly userId: string
    readonly abilities?: ReadonlyArray<string> | undefined
    readonly expiresAtMs?: number | undefined
    readonly prefix?: "pat" | "oat" | undefined
  }) => IssuedPersonalAccessToken
  readonly registerPatRecord: (record: PersonalAccessTokenRecord) => void
  readonly lookupPatPlaintext: (
    rawBearerToken: string,
    nowMs: number
  ) =>
    | {
        readonly ok: true
        readonly record: PersonalAccessTokenRecord
        readonly actor: AuthActorSummary
      }
    | { readonly ok: false; readonly code: "token_invalid" | "token_expired" }
  readonly registerPasskey: (cred: PasskeyCredentialRecord) => void
  readonly getPasskey: (credentialId: string) => PasskeyCredentialRecord | undefined
  readonly issuePasskeyChallenge: () => string
  readonly consumePasskeyChallenge: (challenge: string) => boolean
}

export function createInMemoryAuthStateStore(options?: {
  readonly appKey?: Uint8Array | string | undefined
  readonly previousKeys?: ReadonlyArray<Uint8Array | string> | undefined
  readonly initialUsers?: ReadonlyArray<AuthActorSummary> | undefined
  readonly initialPats?: ReadonlyArray<PersonalAccessTokenRecord> | undefined
}): AuthStateStore {
  const users = new Map<string, AuthActorSummary>()
  const userEpochs = new Map<string, number>()
  const sessions = new Map<string, DeviceSessionRow>()
  const rememberRows = new Map<string, RememberSelectorRow>()
  const patById = new Map<string, PersonalAccessTokenRecord>()
  const passkeys = new Map<string, PasskeyCredentialRecord>()
  const challenges = new Set<string>()

  for (const u of options?.initialUsers ?? []) {
    users.set(u.id, u)
    userEpochs.set(u.id, 1)
  }
  for (const p of options?.initialPats ?? []) {
    patById.set(p.id, p)
  }

  const getUserEpoch = (userId: string): number => userEpochs.get(userId) ?? 1

  return {
    registerUser: (actor) => {
      users.set(actor.id, actor)
      if (!userEpochs.has(actor.id)) {
        userEpochs.set(actor.id, 1)
      }
    },
    findUserById: (userId) => users.get(userId),
    getUserEpoch,
    bumpUserEpochAndPurgeAllDevices: (userId) => {
      userEpochs.set(userId, getUserEpoch(userId) + 1)
      for (const [sid, row] of sessions.entries()) {
        if (row.userId === userId) sessions.delete(sid)
      }
      for (const [sel, row] of rememberRows.entries()) {
        if (row.userId === userId) rememberRows.delete(sel)
      }
    },
    createDeviceSession: (userId, nowMs, ttlMs) => {
      const sessionId = `sess_${crypto.randomBytes(16).toString("hex")}`
      const row: DeviceSessionRow = {
        sessionId,
        userId,
        userEpoch: getUserEpoch(userId),
        expiresAtMs: nowMs + Math.max(1_000, ttlMs)
      }
      sessions.set(sessionId, row)
      return row
    },
    getValidDeviceSession: (sessionId, nowMs) => {
      const row = sessions.get(sessionId)
      if (!row) return undefined
      if (nowMs > row.expiresAtMs || row.userEpoch !== getUserEpoch(row.userId)) {
        sessions.delete(sessionId)
        return undefined
      }
      return row
    },
    deleteSingleDeviceSession: (sessionId) => {
      sessions.delete(sessionId)
    },
    issueRememberToken: (userId, nowMs, ttlMs) => {
      const selector = `rem_${crypto.randomBytes(8).toString("hex")}`
      const validator = crypto.randomBytes(24).toString("base64url")
      rememberRows.set(selector, {
        selector,
        validatorSha256: sha256HexString(validator),
        userId,
        userEpoch: getUserEpoch(userId),
        expiresAtMs: nowMs + Math.max(1_000, ttlMs)
      })
      return {
        selector,
        cookieValue: `${selector}:${validator}`
      }
    },
    verifyRememberCookie: (cookieValue, nowMs) => {
      const colonIdx = cookieValue.indexOf(":")
      if (colonIdx <= 0) return undefined
      const selector = cookieValue.slice(0, colonIdx)
      const validator = cookieValue.slice(colonIdx + 1)
      const row = rememberRows.get(selector)
      if (!row) return undefined
      if (nowMs > row.expiresAtMs || row.userEpoch !== getUserEpoch(row.userId)) {
        rememberRows.delete(selector)
        return undefined
      }
      const candidateHash = sha256HexString(validator)
      if (!constantTimeEqualStrings(candidateHash, row.validatorSha256)) {
        return undefined
      }
      return row
    },
    deleteRememberSelector: (selector) => {
      rememberRows.delete(selector)
    },
    issuePat: (params) => {
      const issued = createPersonalAccessTokenRecord(params)
      patById.set(issued.id, issued.record)
      return issued
    },
    registerPatRecord: (record) => {
      patById.set(record.id, record)
    },
    lookupPatPlaintext: (rawBearerToken, nowMs) => {
      const trimmed = rawBearerToken.trim()
      if (!trimmed.startsWith("pat_") && !trimmed.startsWith("oat_")) {
        return { ok: false, code: "token_invalid" }
      }
      const candidateSha = hashPersonalAccessToken(trimmed)
      let matched: PersonalAccessTokenRecord | undefined
      for (const rec of patById.values()) {
        if (!rec.revoked && constantTimeEqualStrings(candidateSha, rec.tokenSha256)) {
          matched = rec
          break
        }
      }
      if (!matched) {
        return { ok: false, code: "token_invalid" }
      }
      if (matched.expiresAtMs !== undefined && nowMs > matched.expiresAtMs) {
        return { ok: false, code: "token_expired" }
      }
      const baseUser = users.get(matched.userId) ?? {
        id: matched.userId,
        workspaceIds: []
      }
      return {
        ok: true,
        record: matched,
        actor: {
          ...baseUser,
          tokenAbilities: matched.abilities,
          guard: "pat"
        }
      }
    },
    registerPasskey: (cred) => {
      passkeys.set(cred.credentialId, cred)
    },
    getPasskey: (credentialId) => passkeys.get(credentialId),
    issuePasskeyChallenge: () => {
      const ch = crypto.randomBytes(32).toString("base64url")
      challenges.add(ch)
      return ch
    },
    consumePasskeyChallenge: (ch) => challenges.delete(ch)
  }
}

export interface AuthApi {
  readonly store: AuthStateStore
  readonly loginById: (
    userId: string,
    options?: { readonly rememberFor?: Duration.Input | undefined }
  ) => Effect.Effect<AuthActorSummary, AuthenticationError>
  readonly logoutCurrentDevice: () => Effect.Effect<void, AuthenticationError>
  readonly logoutAllDevices: () => Effect.Effect<void, AuthenticationError>
  readonly authenticateBearerPat: (
    bearerHeader: string | undefined,
    requiredAbility?: string | undefined
  ) => Effect.Effect<AuthActorSummary, AuthenticationError>
}

export class Auth extends Context.Service<Auth, AuthApi>()(
  "@openagentsinc/effuse/server/Auth"
) {
  static readonly layer = (options?: {
    readonly store?: AuthStateStore | undefined
    readonly appKey?: Uint8Array | string | undefined
  }): Layer.Layer<Auth> =>
    Layer.sync(Auth, () => {
      const store = options?.store ?? createInMemoryAuthStateStore({ appKey: options?.appKey })

      const emitEvent = <
        S extends Schema.Constraint & { readonly DecodingServices: never }
      >(
        evDef: EventDefinition<S>,
        payload: S["Type"]
      ): Effect.Effect<void> =>
        Effect.gen(function* () {
          const evOpt = yield* Effect.serviceOption(Events)
          if (Option.isSome(evOpt)) {
            yield* Effect.ignore(evOpt.value.dispatch(evDef, payload))
          }
        })

      const extractBearer = (raw: string | undefined): string | null => {
        if (!raw) return null
        const trimmed = raw.trim()
        if (trimmed.toLowerCase().startsWith("bearer ")) {
          return trimmed.slice(7).trim()
        }
        return trimmed
      }

      const authenticateBearerPat: AuthApi["authenticateBearerPat"] = Effect.fn(
        "Auth.authenticateBearerPat"
      )(function* (bearerHeader, requiredAbility) {
        const token = extractBearer(bearerHeader)
        if (!token) {
          yield* emitEvent(LoginFailed, { guard: "pat", reason: "missing_bearer" })
          return yield* new AuthenticationError({
            code: "unauthenticated",
            guard: "pat",
            message: "Unauthenticated."
          })
        }
        const nowMs = yield* Clock.currentTimeMillis
        const lookup = store.lookupPatPlaintext(token, nowMs)
        if (!lookup.ok) {
          yield* emitEvent(LoginFailed, { guard: "pat", reason: lookup.code })
          return yield* new AuthenticationError({
            code: lookup.code,
            guard: "pat",
            message:
              lookup.code === "token_expired"
                ? "Personal access token expired."
                : "Invalid personal access token."
          })
        }
        if (
          requiredAbility &&
          !lookup.record.abilities.includes("*") &&
          !lookup.record.abilities.includes(requiredAbility)
        ) {
          return yield* new AuthenticationError({
            code: "insufficient_ability",
            guard: "pat",
            message: `Personal access token lacks required ability "${requiredAbility}".`
          })
        }
        yield* emitEvent(TokenAuthenticated, {
          userId: lookup.actor.id,
          tokenId: lookup.record.id,
          guard: "pat"
        })
        return lookup.actor
      })

      return Auth.of({
        store,
        loginById: Effect.fn("Auth.loginById")(function* (userId, loginOpts) {
          const found = store.findUserById(userId)
          if (!found) {
            yield* emitEvent(LoginFailed, { guard: "session", reason: "user_not_found" })
            return yield* new AuthenticationError({
              code: "invalid_credentials",
              guard: "session",
              message: "Invalid credentials."
            })
          }
          const nowMs = yield* Clock.currentTimeMillis
          store.createDeviceSession(userId, nowMs, 24 * 60 * 60 * 1_000)
          if (loginOpts?.rememberFor !== undefined) {
            const remMs = Duration.toMillis(Duration.fromInputUnsafe(loginOpts.rememberFor))
            store.issueRememberToken(userId, nowMs, remMs)
          }
          yield* emitEvent(Authenticated, {
            userId,
            guard: "session",
            remembered: loginOpts?.rememberFor !== undefined
          })
          return { ...found, guard: "session" }
        }),
        logoutCurrentDevice: Effect.fn("Auth.logoutCurrentDevice")(function* () {
          yield* emitEvent(CurrentDeviceLogout, {
            userId: "current",
            sessionId: "current"
          })
        }),
        logoutAllDevices: Effect.fn("Auth.logoutAllDevices")(function* () {
          yield* emitEvent(Logout, {
            userId: "current",
            allDevices: true
          })
        }),
        authenticateBearerPat
      })
    })
}

// ---- Composable Request `Guard`s (`Guard.or`, `Guard.orSession`, `Guard.optional`) ----

export type GuardName = "session" | "pat" | "passkey" | `pat:${string}`

export type GuardInput = GuardName | MiddlewareDefinition<AuthenticationError, never>

type GuardStepSpec =
  | { readonly kind: "builtin"; readonly spec: GuardName; readonly label: string }
  | {
      readonly kind: "middleware"
      readonly mw: MiddlewareDefinition<AuthenticationError, never>
      readonly label: string
    }

export function resolveSingleGuardAttempt(
  ctx: RequestContext,
  spec: GuardName
): Effect.Effect<AuthActorSummary, AuthenticationError> {
  return Effect.gen(function* () {
    const authOpt = yield* Effect.serviceOption(Auth)
    if (Option.isNone(authOpt)) {
      if (spec === "session" && ctx.user !== null) {
        return ctx.user
      }
      return yield* new AuthenticationError({
        code: "unauthenticated",
        guard: spec,
        message: "Unauthenticated."
      })
    }
    const auth = authOpt.value

    if (spec === "session") {
      if (ctx.user !== null && ctx.auth.guard === "session") {
        return ctx.user
      }
      const nowMs = yield* Clock.currentTimeMillis
      const sessCookie = ctx.request.cookie(SESSION_COOKIE_NAME)
      if (Option.isSome(sessCookie)) {
        const row = auth.store.getValidDeviceSession(sessCookie.value, nowMs)
        if (row) {
          const u = auth.store.findUserById(row.userId)
          if (u) {
            return { ...u, guard: "session" }
          }
        }
      }
      const remCookie = ctx.request.cookie(REMEMBER_COOKIE_NAME)
      if (Option.isSome(remCookie)) {
        const remRow = auth.store.verifyRememberCookie(remCookie.value, nowMs)
        if (remRow) {
          const u = auth.store.findUserById(remRow.userId)
          if (u) {
            return { ...u, guard: "session" }
          }
        }
      }
      return yield* new AuthenticationError({
        code: "unauthenticated",
        guard: "session",
        message: "Unauthenticated."
      })
    }

    if (spec === "pat" || spec.startsWith("pat:")) {
      const requiredAbility = spec.startsWith("pat:") ? spec.slice(4) : undefined
      return yield* auth.authenticateBearerPat(
        ctx.request.header("authorization"),
        requiredAbility
      )
    }

    if (ctx.user !== null && ctx.auth.guard === "passkey") {
      return ctx.user
    }
    return yield* new AuthenticationError({
      code: "unauthenticated",
      guard: "passkey",
      message: "Unauthenticated."
    })
  })
}

function extractGuardSteps(input: GuardInput): ReadonlyArray<GuardStepSpec> {
  if (typeof input === "string") {
    return [{ kind: "builtin", spec: input, label: input }]
  }
  if ("_guardSteps" in input && Array.isArray(input._guardSteps)) {
    return input._guardSteps as ReadonlyArray<GuardStepSpec>
  }
  return [{ kind: "middleware", mw: input, label: input.name }]
}

function buildGuardMiddleware(
  label: string,
  steps: ReadonlyArray<GuardStepSpec>,
  optional: boolean
): MiddlewareDefinition<AuthenticationError, never> {
  const mw = Middleware.define<AuthenticationError, never>({
    name: label,
    handle: (ctx, next) =>
      Effect.gen(function* () {
        let lastErr: AuthenticationError | undefined
        for (const step of steps) {
          if (step.kind === "builtin") {
            const res = yield* Effect.result(resolveSingleGuardAttempt(ctx, step.spec))
            if (Result.isSuccess(res)) {
              const authedCtx = ctx.withAuth(res.success, res.success.guard ?? step.spec)
              return yield* next(authedCtx) as Effect.Effect<EffuseResponse, AuthenticationError>
            }
            lastErr = res.failure
          } else {
            let capturedCtx: RequestContext | undefined
            const customRes = yield* Effect.result(
              step.mw.handle(ctx, (authedCtx) =>
                Effect.sync(() => {
                  capturedCtx = authedCtx
                  return EffuseResponse.noContent()
                })
              )
            )
            if (Result.isSuccess(customRes)) {
              if (capturedCtx !== undefined) {
                return yield* next(capturedCtx) as Effect.Effect<
                  EffuseResponse,
                  AuthenticationError
                >
              }
              return customRes.success
            }
            lastErr = customRes.failure
          }
        }
        if (optional) {
          return yield* next(ctx) as Effect.Effect<EffuseResponse, AuthenticationError>
        }
        return yield* (
          lastErr ??
            new AuthenticationError({
              code: "unauthenticated",
              message: "Unauthenticated."
            })
        )
      })
  })
  return Object.assign(mw, { _guardSteps: steps })
}

export const Guard = {
  session: buildGuardMiddleware(
    "auth:session",
    [{ kind: "builtin", spec: "session", label: "session" }],
    false
  ),
  pat: buildGuardMiddleware(
    "auth:pat",
    [{ kind: "builtin", spec: "pat", label: "pat" }],
    false
  ),
  passkey: buildGuardMiddleware(
    "auth:passkey",
    [{ kind: "builtin", spec: "passkey", label: "passkey" }],
    false
  ),

  patWithAbility: (ability: string): MiddlewareDefinition<AuthenticationError, never> =>
    buildGuardMiddleware(
      `auth:pat:${ability}`,
      [{ kind: "builtin", spec: `pat:${ability}`, label: `pat:${ability}` }],
      false
    ),

  or: (...inputs: ReadonlyArray<GuardInput>): MiddlewareDefinition<AuthenticationError, never> => {
    const combined: Array<GuardStepSpec> = []
    const seenLabels = new Set<string>()
    for (const inp of inputs) {
      for (const s of extractGuardSteps(inp)) {
        if (!seenLabels.has(s.label)) {
          seenLabels.add(s.label)
          combined.push(s)
        }
      }
    }
    return buildGuardMiddleware(
      `auth:${combined.map((s) => s.label).join("|")}`,
      combined,
      false
    )
  },

  orSession: (primary: GuardInput): MiddlewareDefinition<AuthenticationError, never> => {
    const steps = [...extractGuardSteps(primary)]
    if (!steps.some((s) => s.kind === "builtin" && s.spec === "session")) {
      steps.push({ kind: "builtin", spec: "session", label: "session" })
    }
    return buildGuardMiddleware(
      `auth:${steps.map((s) => s.label).join("|")}`,
      steps,
      false
    )
  },

  optional: (
    input: GuardInput = "session"
  ): MiddlewareDefinition<AuthenticationError, never> => {
    const steps = extractGuardSteps(input)
    return buildGuardMiddleware(
      `auth.optional:${steps.map((s) => s.label).join("|")}`,
      steps,
      true
    )
  }
} as const

export {
  Authenticated,
  CurrentDeviceLogout,
  LoginFailed,
  Logout,
  TokenAuthenticated
}
