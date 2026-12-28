/**
 * Live `SetupAuthControlAdapter` implementation (`#15120`, Epic `#15128`).
 *
 * Orchestrates OpenAgents Cloud PKCE, Google/Apple OAuth, RFC 8628 Device Flow,
 * 6-digit Magic Email codes, `oa_live_*` API keys, and `0600` BYOK credentials
 * behind the pure `SetupAuthControlAdapter` protocol seam.
 */
import { randomBytes } from "node:crypto"
import fs from "node:fs"
import httpNode from "node:http"
import type http from "node:http"
import os from "node:os"
import path from "node:path"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  type AuthAttemptSnapshot,
  type AuthAttemptStatus,
  type AuthByokRequest,
  type AuthCloudKeyRequest,
  type AuthCloudStartRequest,
  type AuthCloudStartResponse,
  type AuthCustomProbeRequest,
  type AuthFlowMethod,
  type AuthLogoutRequest,
  type AuthMagicStartRequest,
  type AuthMagicStartResponse,
  type AuthMagicVerifyRequest,
  type AuthMagicVerifyResponse,
  SetupAuthControlError,
  type SetupActiveMode,
  type SetupAuthControlAdapter,
  type SetupCloudStatus,
  type SetupPreferencesPatch,
  type SetupRuntimeCheckResponse
} from "../protocol/setupAuthSchemas.ts"
import { normalizeProviderId } from "../psionic-engine/providers/customProviderRegistry.ts"
import {
  AuthMeJson,
  OAUTH_DONE_HTML,
  WORKOS_AUTHORIZE_ORIGIN,
  WorkosConfigJson,
  constantTimeEqualString,
  decodeAndValidateAuthTokenPayload,
  extractAuthApiError,
  fetchAuthText,
  generatePkcePair,
  httpAuthFailureMessage,
  loginWithApiKey,
  logoutOpenAgents,
  normalizeOAuthProvider,
  openUrlInBrowser,
  resolveDefaultAuthFetch,
  resolveOpenAgentsGrantHorizon,
  resolveOpenAgentsOrigin,
  saveStoredOpenAgentsAuth,
  startMagicEmailLogin,
  validateOpenAgentsInferenceOrigin,
  type KeychainStdinRunner,
  type OpenAgentsStoredAuth
} from "./openagentsAuthCore.ts"
import {
  BUILTIN_BYOK_SPECS,
  OPENAGENTS_DEFAULT_CLOUD_MODELS,
  PSIONIC_BYOK_KEYCHAIN_SERVICE,
  buildAuthProviderDescriptors,
  derivePreferencesSnapshot,
  executeCloudRuntimeCheck,
  executeProviderRuntimeCheck,
  isCloudProviderAlias,
  isLocalProviderAlias,
  listConfiguredByokProvidersSync,
  probeOpenAiCustomEndpointEffect,
  readByokVaultMap,
  readRawPreferencesRecord,
  removeCustomProviderSecureSync,
  resolveActiveCloudAuthRaw,
  resolveByokVaultPath,
  resolvePreferencesPath,
  resolveProvidersFilePath,
  scrubAuthSecrets,
  statFileToken,
  upsertCustomProviderSecureSync,
  writeByokVaultMap,
  writePreferencesPatchSync,
  type CachedCloudAccountSummary,
  type DetectedAcpDelegateDescriptor
} from "./setupAuthStorage.ts"

export { PSIONIC_BYOK_KEYCHAIN_SERVICE, scrubAuthSecrets, type DetectedAcpDelegateDescriptor }

const MAX_AUTH_ATTEMPTS = 64
const DEFAULT_DEVICE_POLL_INTERVAL_MS = 2_000

const DeviceStartResponse = Schema.Struct({
  device_code: Schema.String,
  user_code: Schema.String,
  verification_uri: Schema.String,
  verification_uri_complete: Schema.optionalKey(Schema.String),
  expires_in: Schema.optionalKey(Schema.Number),
  interval: Schema.optionalKey(Schema.Number)
})
const DeviceStartJson = Schema.fromJsonString(DeviceStartResponse)

const DevicePollResponse = Schema.Struct({
  access_token: Schema.optionalKey(Schema.String),
  refresh_token: Schema.optionalKey(Schema.String),
  account_id: Schema.optionalKey(Schema.String),
  account: Schema.optionalKey(Schema.String),
  expires_in: Schema.optionalKey(Schema.Number),
  grant_expires_in: Schema.optionalKey(Schema.Number),
  grant_expires_at_ms: Schema.optionalKey(Schema.Number),
  api_base_url: Schema.optionalKey(Schema.String),
  origin: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String),
  error_description: Schema.optionalKey(Schema.String)
})
const DevicePollJson = Schema.fromJsonString(DevicePollResponse)

export interface LiveSetupAuthAdapterOptions {
  readonly homeDir?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly openBrowser?: boolean | undefined
  readonly keychainMirror?: boolean | KeychainStdinRunner | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly nowMs?: (() => number) | undefined
  readonly devicePollIntervalMs?: number | undefined
  readonly oauthTimeoutMs?: number | undefined
  readonly isLocalConfigured?: (() => boolean) | undefined
  readonly detectAcpDelegates?: (() => ReadonlyArray<DetectedAcpDelegateDescriptor>) | undefined
  readonly onAttemptUpdated?: ((attempt: AuthAttemptSnapshot) => Effect.Effect<void>) | undefined
  readonly onAuthMutated?: (() => Effect.Effect<void>) | undefined
}

interface InternalAuthAttemptRecord {
  snapshot: AuthAttemptSnapshot
  magicEmail?: string | undefined
  deviceCode?: string | undefined
  fiber?: Fiber.Fiber<void, never> | undefined
  callbackServer?: http.Server | undefined
}

export function createLiveSetupAuthControlAdapter(
  options: LiveSetupAuthAdapterOptions = {}
): SetupAuthControlAdapter & {
  readonly disposeAttemptsEffect: () => Effect.Effect<void>
} {
  const getHomeDir = (): string => options.homeDir ?? os.homedir()
  const getEnv = (): Readonly<Record<string, string | undefined>> =>
    options.env ?? (typeof process === "object" ? process.env : {})
  const getFetch = (): typeof fetch => options.fetchImpl ?? resolveDefaultAuthFetch(getEnv())
  const getNowMs = (): number => (options.nowMs ? options.nowMs() : Date.now())

  const attempts = new Map<string, InternalAuthAttemptRecord>()
  let cachedCloudSummary: CachedCloudAccountSummary | undefined

  const pruneAttemptsIfNeeded = (): void => {
    if (attempts.size < MAX_AUTH_ATTEMPTS) return
    for (const [id, entry] of attempts.entries()) {
      const terminal =
        entry.snapshot.status === "success" ||
        entry.snapshot.status === "error" ||
        entry.snapshot.status === "cancelled"
      if (terminal || entry.snapshot.expiresAtMs <= getNowMs()) {
        attempts.delete(id)
        if (attempts.size < MAX_AUTH_ATTEMPTS) return
      }
    }
    const oldestKey = attempts.keys().next().value
    if (oldestKey !== undefined) {
      attempts.delete(oldestKey)
    }
  }

  const makeAttemptId = (): string => `attempt_${randomBytes(12).toString("hex")}`

  const sanitizeSnapshot = (snap: AuthAttemptSnapshot): AuthAttemptSnapshot => ({
    ...snap,
    ...(snap.errorMessage !== undefined && snap.errorMessage !== null
      ? { errorMessage: scrubAuthSecrets(snap.errorMessage) }
      : {})
  })

  const notifyAttemptUpdated = (snap: AuthAttemptSnapshot): Effect.Effect<void> =>
    options.onAttemptUpdated ? options.onAttemptUpdated(sanitizeSnapshot(snap)) : Effect.void

  const notifyAuthMutated = (): Effect.Effect<void> =>
    options.onAuthMutated ? options.onAuthMutated() : Effect.void

  const readPreferences = Effect.fn("SetupAuthAdapter.readPreferences")(function* () {
    return yield* Effect.try({
      try: () => {
        const { record, mtimeMs } = readRawPreferencesRecord(getHomeDir())
        return derivePreferencesSnapshot(record, mtimeMs)
      },
      catch: (err) =>
        new SetupAuthControlError({
          code: "preferences_read_failed",
          message: scrubAuthSecrets(err instanceof Error ? err.message : String(err)),
          status: 500
        })
    })
  })

  const writePreferencesPatch = Effect.fn("SetupAuthAdapter.writePreferencesPatch")(function* (
    patch: SetupPreferencesPatch
  ) {
    return yield* Effect.try({
      try: () => writePreferencesPatchSync(getHomeDir(), patch),
      catch: (err) =>
        new SetupAuthControlError({
          code: "preferences_write_failed",
          message: scrubAuthSecrets(err instanceof Error ? err.message : String(err)),
          status: 500
        })
    })
  })

  const getCloudStatus = Effect.fn("SetupAuthAdapter.getCloudStatus")(function* () {
    return yield* Effect.sync((): SetupCloudStatus => {
      const nowMs = getNowMs()
      const env = getEnv()
      const stored = resolveActiveCloudAuthRaw(getHomeDir(), env)
      if (!stored) {
        return {
          signedIn: false,
          email: null,
          balanceUsdMicros: null,
          starterCreditEligible: true,
          grantExpiresAtMs: null,
          grantExpiringSoon: false
        }
      }
      const originValid = validateOpenAgentsInferenceOrigin(stored.origin, env)
      if (!originValid.ok) {
        return {
          signedIn: false,
          email: null,
          balanceUsdMicros: null,
          starterCreditEligible: false,
          grantExpiresAtMs: null,
          grantExpiringSoon: false
        }
      }
      const horizon = resolveOpenAgentsGrantHorizon(stored, nowMs)
      const acctKey = `${originValid.origin}::${stored.accountId}`
      const summary =
        cachedCloudSummary && cachedCloudSummary.accountKey === acctKey
          ? cachedCloudSummary
          : undefined
      const email = summary?.email ?? (stored.email.trim().length > 0 ? stored.email.trim() : null)
      return {
        signedIn: true,
        email,
        balanceUsdMicros: summary?.balanceUsdMicros ?? null,
        starterCreditEligible: summary?.starterCreditEligible ?? false,
        grantExpiresAtMs: horizon.grantExpiresAtMs,
        grantExpiringSoon: horizon.grantExpiringSoon
      }
    })
  })

  const listConfiguredByokProviders = Effect.fn(
    "SetupAuthAdapter.listConfiguredByokProviders"
  )(function* () {
    return yield* Effect.sync(() => listConfiguredByokProvidersSync(getHomeDir(), getEnv()))
  })

  const listProviders = Effect.fn("SetupAuthAdapter.listProviders")(function* () {
    const cloudStatus = yield* getCloudStatus()
    const configuredByok = yield* listConfiguredByokProviders()
    return buildAuthProviderDescriptors({
      cloudSignedIn: cloudStatus.signedIn,
      configuredByok,
      localConfigured: options.isLocalConfigured ? options.isLocalConfigured() : false,
      delegates: options.detectAcpDelegates ? options.detectAcpDelegates() : []
    })
  })

  const checkCloudRuntime = Effect.fn("SetupAuthAdapter.checkCloudRuntime")(function* (input?: {
    readonly model?: string | undefined
  }) {
    return yield* Effect.tryPromise({
      try: () =>
        executeCloudRuntimeCheck({
          homeDir: getHomeDir(),
          env: getEnv(),
          fetchImpl: getFetch(),
          nowMs: getNowMs(),
          ...(input?.model !== undefined ? { requestedModel: input.model } : {}),
          ...(options.keychainMirror !== undefined
            ? { keychainMirror: options.keychainMirror }
            : {}),
          ...(options.platform !== undefined ? { platform: options.platform } : {}),
          onSummaryUpdated: (summary) => {
            cachedCloudSummary = summary
          }
        }),
      catch: (err) =>
        new SetupAuthControlError({
          code: "cloud_runtime_check_failed",
          message: scrubAuthSecrets(err instanceof Error ? err.message : String(err)),
          status: 500
        })
    })
  })

  const checkProviderRuntime = Effect.fn("SetupAuthAdapter.checkProviderRuntime")(function* (input: {
    readonly provider: string
    readonly model?: string | undefined
  }) {
    const cleanId = normalizeProviderId(input.provider)
    if (isCloudProviderAlias(cleanId)) {
      return yield* checkCloudRuntime({ model: input.model })
    }
    return yield* Effect.tryPromise({
      try: () =>
        executeProviderRuntimeCheck({
          cleanId,
          ...(input.model !== undefined ? { requestedModel: input.model } : {}),
          homeDir: getHomeDir(),
          env: getEnv(),
          fetchImpl: getFetch()
        }),
      catch: (err) =>
        new SetupAuthControlError({
          code: "provider_runtime_check_failed",
          message: scrubAuthSecrets(err instanceof Error ? err.message : String(err)),
          status: 500
        })
    })
  })

  const updateAttemptStatus = (
    record: InternalAuthAttemptRecord,
    patch: Partial<AuthAttemptSnapshot>
  ): Effect.Effect<AuthAttemptSnapshot> =>
    Effect.gen(function* () {
      const updated: AuthAttemptSnapshot = sanitizeSnapshot({
        ...record.snapshot,
        ...patch,
        updatedAtMs: getNowMs()
      })
      record.snapshot = updated
      yield* notifyAttemptUpdated(updated)
      return updated
    })

  const applyPostAuthPreferencesIfAllowed = (
    keepExistingDefault: boolean,
    mode: SetupActiveMode,
    provider: string,
    model: string | null
  ): Effect.Effect<void, SetupAuthControlError> =>
    Effect.gen(function* () {
      if (keepExistingDefault) return
      yield* writePreferencesPatch({
        mode,
        provider,
        ...(model ? { model } : {}),
        onboardingCompleted: true,
        firstRunSkipped: false
      })
    })

  const finalizeCloudLoginAttempt = (
    record: InternalAuthAttemptRecord,
    auth: OpenAgentsStoredAuth,
    rawFlags?: {
      readonly starterCreditEligible?: boolean | undefined
      readonly needsThirdPartyLink?: boolean | undefined
      readonly balanceUsdMicros?: number | undefined
    }
  ): Effect.Effect<{
    readonly snapshot: AuthAttemptSnapshot
    readonly starterCreditEligible: boolean
    readonly needsThirdPartyLink: boolean
  }> =>
    Effect.gen(function* () {
      yield* updateAttemptStatus(record, { status: "verifying" })
      const fetchImpl = getFetch()

      const verifyOutcome = yield* Effect.tryPromise({
        try: async () => {
          const meRes = await fetchAuthText(
            `${auth.origin}/api/auth/me`,
            {
              method: "GET",
              headers: {
                accept: "application/json",
                authorization: `Bearer ${auth.accessToken}`
              }
            },
            fetchImpl,
            6_000
          )
          let email = auth.email.trim() || null
          let accountId = auth.accountId.trim() || null
          let balanceUsdMicros: number | null =
            typeof rawFlags?.balanceUsdMicros === "number" ? rawFlags.balanceUsdMicros : null
          let authProvider: string | null = null
          let githubConnected = false

          if (meRes.status >= 200 && meRes.status < 300) {
            const decoded = Schema.decodeOption(AuthMeJson)(meRes.text)
            if (Option.isSome(decoded)) {
              const me = decoded.value
              email = me.principal?.email ?? me.user?.email ?? me.email ?? email
              accountId = me.principal?.accountId ?? me.account ?? me.accountId ?? accountId
              const micros = me.credits?.balanceUsdMicros ?? me.usd_credits_micros
              if (typeof micros === "number" && Number.isFinite(micros)) {
                balanceUsdMicros = micros
              }
              authProvider = me.principal?.authProvider ?? null
              githubConnected = me.github?.connected === true && Boolean(me.github?.login?.trim())
            }
          }

          const isMagicOnly =
            record.snapshot.method === "magic_code" &&
            authProvider !== "google" &&
            authProvider !== "apple" &&
            authProvider !== "github" &&
            !githubConnected &&
            (balanceUsdMicros === null || balanceUsdMicros <= 0)

          const needsThirdPartyLink = rawFlags?.needsThirdPartyLink ?? isMagicOnly
          const starterCreditEligible =
            rawFlags?.starterCreditEligible ?? (needsThirdPartyLink || balanceUsdMicros === 0)

          cachedCloudSummary = {
            accountKey: `${auth.origin}::${accountId ?? auth.accountId}`,
            email,
            balanceUsdMicros,
            starterCreditEligible
          }

          return {
            email,
            accountId,
            balanceUsdMicros,
            starterCreditEligible,
            needsThirdPartyLink
          }
        },
        catch: () => ({
          email: auth.email || null,
          accountId: auth.accountId || null,
          balanceUsdMicros: null,
          starterCreditEligible: false,
          needsThirdPartyLink: false
        })
      }).pipe(Effect.catch((fallback) => Effect.succeed(fallback)))

      const defaultModel = "google/gemini-4-neon"
      yield* applyPostAuthPreferencesIfAllowed(
        record.snapshot.keepExistingDefault,
        "cloud",
        "openagents-cloud",
        defaultModel
      ).pipe(Effect.ignore)

      const finalSnap = yield* updateAttemptStatus(record, {
        status: "success",
        email: verifyOutcome.email,
        accountId: verifyOutcome.accountId,
        balanceUsdMicros: verifyOutcome.balanceUsdMicros,
        starterCreditEligible: verifyOutcome.starterCreditEligible,
        needsThirdPartyLink: verifyOutcome.needsThirdPartyLink,
        availableModels: OPENAGENTS_DEFAULT_CLOUD_MODELS,
        selectedModel: defaultModel,
        errorCode: null,
        errorMessage: null
      })

      yield* notifyAuthMutated()
      return {
        snapshot: finalSnap,
        starterCreditEligible: verifyOutcome.starterCreditEligible,
        needsThirdPartyLink: verifyOutcome.needsThirdPartyLink
      }
    })

  const startCloudAuth = Effect.fn("SetupAuthAdapter.startCloudAuth")(function* (
    input: AuthCloudStartRequest
  ) {
    const env = getEnv()
    const homeDir = getHomeDir()
    const fetchImpl = getFetch()
    const nowMs = getNowMs()
    const origin = resolveOpenAgentsOrigin(env)
    const originCheck = validateOpenAgentsInferenceOrigin(origin, env)
    if (!originCheck.ok) {
      return yield* new SetupAuthControlError({
        code: "untrusted_inference_host",
        message: scrubAuthSecrets(originCheck.message),
        status: 400
      })
    }

    pruneAttemptsIfNeeded()
    const attemptId = makeAttemptId()
    const keepExistingDefault = input.keepExistingDefault === true

    if (input.method === "device_code") {
      const startRes = yield* Effect.tryPromise({
        try: () =>
          fetchAuthText(
            `${originCheck.origin}/api/auth/device/start`,
            {
              method: "POST",
              headers: { "content-type": "application/json", accept: "application/json" },
              body: JSON.stringify({ client_name: "Psionic Code" })
            },
            fetchImpl,
            10_000
          ),
        catch: (err) =>
          new SetupAuthControlError({
            code: "device_start_failed",
            message: scrubAuthSecrets(err instanceof Error ? err.message : String(err)),
            status: 502
          })
      })

      const decodedStart = Schema.decodeOption(DeviceStartJson)(startRes.text)
      if (startRes.status < 200 || startRes.status >= 300 || Option.isNone(decodedStart)) {
        return yield* new SetupAuthControlError({
          code: "device_start_failed",
          message: scrubAuthSecrets(
            extractAuthApiError(
              startRes.text,
              httpAuthFailureMessage("Could not start device login", startRes)
            )
          ),
          status: startRes.status >= 400 ? startRes.status : 502
        })
      }

      const started = decodedStart.value
      const uriCheck = validateOpenAgentsInferenceOrigin(started.verification_uri, env)
      if (!uriCheck.ok) {
        return yield* new SetupAuthControlError({
          code: "untrusted_inference_host",
          message: scrubAuthSecrets(uriCheck.message),
          status: 502
        })
      }
      if (started.verification_uri_complete) {
        const completeUriHost = started.verification_uri_complete.split("?", 1)[0] ?? ""
        const completeCheck = validateOpenAgentsInferenceOrigin(completeUriHost, env)
        if (!completeCheck.ok) {
          return yield* new SetupAuthControlError({
            code: "untrusted_inference_host",
            message: scrubAuthSecrets(completeCheck.message),
            status: 502
          })
        }
      }

      const expiresAtMs = nowMs + (started.expires_in ?? 900) * 1000
      const authUrl = started.verification_uri_complete ?? started.verification_uri
      const initialSnapshot: AuthAttemptSnapshot = {
        attemptId,
        method: "device_code",
        status: "polling_device",
        createdAtMs: nowMs,
        updatedAtMs: nowMs,
        expiresAtMs,
        keepExistingDefault,
        authUrl,
        userCode: started.user_code,
        verificationUri: started.verification_uri
      }
      const record: InternalAuthAttemptRecord = {
        snapshot: initialSnapshot,
        deviceCode: started.device_code
      }
      attempts.set(attemptId, record)
      yield* notifyAttemptUpdated(initialSnapshot)

      const basePollIntervalMs =
        options.devicePollIntervalMs ??
        Math.max(250, (started.interval ?? DEFAULT_DEVICE_POLL_INTERVAL_MS / 1000) * 1000)

      const pollLoop: Effect.Effect<void> = Effect.gen(function* () {
        let intervalMs = basePollIntervalMs
        while (getNowMs() < expiresAtMs && record.snapshot.status === "polling_device") {
          yield* Effect.sleep(Duration.millis(intervalMs))
          if (record.snapshot.status !== "polling_device") return

          const pollRes = yield* Effect.tryPromise({
            try: () =>
              fetchAuthText(
                `${originCheck.origin}/api/auth/device/poll`,
                {
                  method: "POST",
                  headers: { "content-type": "application/json", accept: "application/json" },
                  body: JSON.stringify({ device_code: started.device_code })
                },
                fetchImpl,
                8_000
              ),
            catch: () => ({ status: 0, text: "" })
          }).pipe(Effect.orElseSucceed(() => ({ status: 0, text: "" })))

          const parsedPoll = Schema.decodeOption(DevicePollJson)(pollRes.text)
          if (pollRes.status >= 200 && pollRes.status < 300 && Option.isSome(parsedPoll)) {
            const tok = parsedPoll.value.access_token?.trim()
            if (tok) {
              yield* updateAttemptStatus(record, { status: "exchanging" })
              const candidateBase =
                parsedPoll.value.api_base_url ?? parsedPoll.value.origin ?? originCheck.origin
              const hostValid = validateOpenAgentsInferenceOrigin(candidateBase, env)
              if (!hostValid.ok) {
                yield* updateAttemptStatus(record, {
                  status: "error",
                  errorCode: "untrusted_inference_host",
                  errorMessage: hostValid.message
                })
                return
              }
              const saveNow = getNowMs()
              const storedAuth: OpenAgentsStoredAuth = {
                origin: hostValid.origin,
                accountId:
                  parsedPoll.value.account_id?.trim() ??
                  parsedPoll.value.account?.trim() ??
                  "device",
                email: "",
                label: "OpenAgents Device Session",
                accessToken: tok,
                ...(parsedPoll.value.refresh_token?.trim()
                  ? { refreshToken: parsedPoll.value.refresh_token.trim() }
                  : {}),
                expiresAtMs: saveNow + (parsedPoll.value.expires_in ?? 3600) * 1000,
                obtainedAtMs: saveNow,
                ...(typeof parsedPoll.value.grant_expires_at_ms === "number"
                  ? { grantExpiresAtMs: parsedPoll.value.grant_expires_at_ms }
                  : typeof parsedPoll.value.grant_expires_in === "number"
                    ? { grantExpiresAtMs: saveNow + parsedPoll.value.grant_expires_in * 1000 }
                    : {}),
                authKind: parsedPoll.value.refresh_token ? "workos" : "api-key"
              }
              saveStoredOpenAgentsAuth(storedAuth, homeDir, {
                nowMs: saveNow,
                ...(options.keychainMirror !== undefined
                  ? { keychainMirror: options.keychainMirror }
                  : {}),
                ...(options.platform !== undefined ? { platform: options.platform } : {})
              })
              yield* finalizeCloudLoginAttempt(record, storedAuth)
              return
            }
          }

          if (Option.isSome(parsedPoll)) {
            const errCode = parsedPoll.value.error
            if (errCode === "slow_down") {
              intervalMs = Math.min(intervalMs + 2_000, 15_000)
              continue
            }
            if (errCode === "access_denied" || errCode === "expired_token") {
              yield* updateAttemptStatus(record, {
                status: "error",
                errorCode: errCode,
                errorMessage:
                  parsedPoll.value.error_description ?? `Device authorization failed (${errCode}).`
              })
              return
            }
          }
        }

        if (record.snapshot.status === "polling_device") {
          yield* updateAttemptStatus(record, {
            status: "error",
            errorCode: "expired_token",
            errorMessage: "Device authorization code expired."
          })
        }
      })

      const fiber = yield* Effect.forkDetach(pollLoop)
      record.fiber = fiber

      const response: AuthCloudStartResponse = {
        attemptId,
        status: "polling_device",
        authUrl,
        userCode: started.user_code,
        verificationUri: started.verification_uri,
        ...(started.verification_uri_complete
          ? { verificationUriComplete: started.verification_uri_complete }
          : {}),
        expiresAtMs
      }
      return response
    }

    const cfgRes = yield* Effect.tryPromise({
      try: () =>
        fetchAuthText(
          `${originCheck.origin}/api/auth/workos/config`,
          { method: "GET", headers: { accept: "application/json" } },
          fetchImpl,
          10_000
        ),
      catch: (err) =>
        new SetupAuthControlError({
          code: "oauth_config_failed",
          message: scrubAuthSecrets(err instanceof Error ? err.message : String(err)),
          status: 502
        })
    })
    const cfg = Schema.decodeOption(WorkosConfigJson)(cfgRes.text)
    if (
      cfgRes.status < 200 ||
      cfgRes.status >= 300 ||
      Option.isNone(cfg) ||
      cfg.value.enabled !== true ||
      !cfg.value.client_id
    ) {
      return yield* new SetupAuthControlError({
        code: "oauth_config_unavailable",
        message: scrubAuthSecrets(
          httpAuthFailureMessage("OpenAgents OAuth login is unavailable", cfgRes)
        ),
        status: cfgRes.status >= 400 ? cfgRes.status : 503
      })
    }

    const { verifier, challenge, nonce } = generatePkcePair()
    let callbackResolver: ((url: URL) => void) | undefined
    let bufferedCallback: URL | undefined

    const bound = yield* Effect.callback<
      { readonly server: http.Server; readonly port: number },
      SetupAuthControlError
    >((resume) => {
      let port = 0
      const srv = httpNode.createServer((req, res) => {
        const reqUrl = new URL(req.url ?? "/", `http://127.0.0.1:${port}`)
        if (reqUrl.pathname === "/favicon.ico") {
          res.writeHead(204, { "cache-control": "no-store" })
          res.end()
          return
        }
        const isCallbackPath =
          reqUrl.pathname === "/auth/callback" || reqUrl.pathname === "/callback"
        const hasCodeOrError =
          Boolean(reqUrl.searchParams.get("code")?.trim()) ||
          Boolean(reqUrl.searchParams.get("error")?.trim())
        if (!isCallbackPath || !hasCodeOrError) {
          res.writeHead(400, { "content-type": "text/plain; charset=utf-8" })
          res.end("Ignored non-callback request.")
          return
        }
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store"
        })
        res.end(OAUTH_DONE_HTML)
        if (callbackResolver) {
          callbackResolver(reqUrl)
        } else {
          bufferedCallback = reqUrl
        }
      })
      srv.once("error", (err) => {
        resume(
          Effect.fail(
            new SetupAuthControlError({
              code: "callback_bind_failed",
              message: `Could not bind loopback OAuth callback server: ${err.message}`,
              status: 500
            })
          )
        )
      })
      srv.listen(0, "127.0.0.1", () => {
        const addr = srv.address()
        if (!addr || typeof addr === "string") {
          srv.close()
          resume(
            Effect.fail(
              new SetupAuthControlError({
                code: "callback_bind_failed",
                message: "Could not resolve loopback OAuth callback port.",
                status: 500
              })
            )
          )
          return
        }
        port = addr.port
        resume(Effect.succeed({ server: srv, port }))
      })
    })

    const state = `oa_loopback:${bound.port}:${nonce}`
    const redirectUri = `${originCheck.origin}/api/auth/workos/callback`
    const providerParam =
      input.method === "google"
        ? normalizeOAuthProvider("google")
        : input.method === "apple"
          ? normalizeOAuthProvider("apple")
          : normalizeOAuthProvider("authkit")

    const authorizeUrl = new URL(`${WORKOS_AUTHORIZE_ORIGIN}/user_management/authorize`)
    authorizeUrl.searchParams.set("client_id", cfg.value.client_id)
    authorizeUrl.searchParams.set("redirect_uri", redirectUri)
    authorizeUrl.searchParams.set("response_type", "code")
    authorizeUrl.searchParams.set("code_challenge", challenge)
    authorizeUrl.searchParams.set("code_challenge_method", "S256")
    authorizeUrl.searchParams.set("state", state)
    authorizeUrl.searchParams.set("provider", providerParam)

    const authUrl = authorizeUrl.toString()
    if (options.openBrowser === true) {
      openUrlInBrowser(authUrl, env)
    }

    const timeoutMs = options.oauthTimeoutMs ?? 5 * 60 * 1000
    const expiresAtMs = nowMs + timeoutMs
    const initialSnapshot: AuthAttemptSnapshot = {
      attemptId,
      method: input.method as AuthFlowMethod,
      status: "awaiting_browser",
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
      expiresAtMs,
      keepExistingDefault,
      authUrl
    }
    const record: InternalAuthAttemptRecord = {
      snapshot: initialSnapshot,
      callbackServer: bound.server
    }
    attempts.set(attemptId, record)
    yield* notifyAttemptUpdated(initialSnapshot)

    const pkceWorker: Effect.Effect<void> = Effect.gen(function* () {
      const callbackUrl = yield* Effect.callback<URL>((resume) => {
        if (bufferedCallback) {
          resume(Effect.succeed(bufferedCallback))
          return
        }
        callbackResolver = (url) => {
          resume(Effect.succeed(url))
        }
      }).pipe(
        Effect.timeoutOrElse({
          duration: Duration.millis(timeoutMs),
          orElse: () => Effect.succeed(null as URL | null)
        }),
        Effect.ensuring(
          Effect.sync(() => {
            bound.server.close()
          })
        )
      )

      if (!callbackUrl) {
        if (record.snapshot.status === "awaiting_browser") {
          yield* updateAttemptStatus(record, {
            status: "error",
            errorCode: "oauth_timeout",
            errorMessage: "Browser login timed out before approval."
          })
        }
        return
      }

      const errParam = callbackUrl.searchParams.get("error")
      if (errParam) {
        yield* updateAttemptStatus(record, {
          status: "error",
          errorCode: errParam,
          errorMessage:
            callbackUrl.searchParams.get("error_description") ?? `Login denied: ${errParam}`
        })
        return
      }

      const gotState = callbackUrl.searchParams.get("state") ?? ""
      if (!constantTimeEqualString(gotState, state)) {
        yield* updateAttemptStatus(record, {
          status: "error",
          errorCode: "state_mismatch",
          errorMessage: "OAuth callback state mismatch."
        })
        return
      }

      const code = callbackUrl.searchParams.get("code")?.trim() ?? ""
      if (!code) {
        yield* updateAttemptStatus(record, {
          status: "error",
          errorCode: "missing_code",
          errorMessage: "OAuth callback did not contain an authorization code."
        })
        return
      }

      yield* updateAttemptStatus(record, { status: "exchanging" })
      const exRes = yield* Effect.tryPromise({
        try: () =>
          fetchAuthText(
            `${originCheck.origin}/api/auth/workos/exchange`,
            {
              method: "POST",
              headers: { "content-type": "application/json", accept: "application/json" },
              body: JSON.stringify({
                client: "app",
                code,
                code_verifier: verifier,
                redirect_uri: redirectUri
              })
            },
            fetchImpl,
            15_000
          ),
        catch: () => ({ status: 0, text: "" })
      }).pipe(Effect.orElseSucceed(() => ({ status: 0, text: "" })))

      if (exRes.status < 200 || exRes.status >= 300) {
        yield* updateAttemptStatus(record, {
          status: "error",
          errorCode: "exchange_failed",
          errorMessage: extractAuthApiError(
            exRes.text,
            httpAuthFailureMessage("OAuth code exchange failed", exRes)
          )
        })
        return
      }

      const decoded = decodeAndValidateAuthTokenPayload(exRes.text, originCheck.origin, "", {
        env,
        nowMs: getNowMs()
      })
      if (!decoded.ok) {
        yield* updateAttemptStatus(record, {
          status: "error",
          errorCode: decoded.code,
          errorMessage: decoded.message
        })
        return
      }

      saveStoredOpenAgentsAuth(decoded.auth, homeDir, {
        nowMs: getNowMs(),
        ...(options.keychainMirror !== undefined
          ? { keychainMirror: options.keychainMirror }
          : {}),
        ...(options.platform !== undefined ? { platform: options.platform } : {})
      })
      yield* finalizeCloudLoginAttempt(record, decoded.auth, {
        starterCreditEligible: decoded.raw.starter_credit_eligible,
        needsThirdPartyLink: decoded.raw.needs_third_party_link,
        balanceUsdMicros: decoded.raw.usd_credits_micros
      })
    })

    const fiber = yield* Effect.forkDetach(pkceWorker)
    record.fiber = fiber

    return {
      attemptId,
      status: "awaiting_browser" as AuthAttemptStatus,
      authUrl,
      expiresAtMs
    }
  })

  const getCloudAuthAttempt = Effect.fn("SetupAuthAdapter.getCloudAuthAttempt")(function* (
    attemptId: string
  ) {
    return yield* Effect.sync(() => {
      const rec = attempts.get(attemptId.trim())
      if (!rec) return null
      return sanitizeSnapshot(rec.snapshot)
    })
  })

  const startMagicEmailAuth = Effect.fn("SetupAuthAdapter.startMagicEmailAuth")(function* (
    input: AuthMagicStartRequest
  ) {
    const cleanEmail = input.email.trim()
    if (!cleanEmail || !cleanEmail.includes("@")) {
      return yield* new SetupAuthControlError({
        code: "invalid_email",
        message: "Enter a valid email address.",
        status: 400
      })
    }
    const env = getEnv()
    const fetchImpl = getFetch()
    const nowMs = getNowMs()
    const origin = resolveOpenAgentsOrigin(env)
    const originCheck = validateOpenAgentsInferenceOrigin(origin, env)
    if (!originCheck.ok) {
      return yield* new SetupAuthControlError({
        code: "untrusted_inference_host",
        message: scrubAuthSecrets(originCheck.message),
        status: 400
      })
    }

    yield* startMagicEmailLogin(cleanEmail, { env, fetchImpl }).pipe(
      Effect.mapError(
        (err) =>
          new SetupAuthControlError({
            code: "magic_start_failed",
            message: scrubAuthSecrets(err.message),
            status: err.status ?? 502
          })
      )
    )

    pruneAttemptsIfNeeded()
    const attemptId = makeAttemptId()
    const expiresAtMs = nowMs + 10 * 60 * 1000
    const snapshot: AuthAttemptSnapshot = {
      attemptId,
      method: "magic_code",
      status: "awaiting_magic_code",
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
      expiresAtMs,
      keepExistingDefault: input.keepExistingDefault === true,
      email: cleanEmail
    }
    attempts.set(attemptId, {
      snapshot,
      magicEmail: cleanEmail
    })
    yield* notifyAttemptUpdated(snapshot)

    const response: AuthMagicStartResponse = {
      attemptId,
      status: "awaiting_magic_code",
      expiresAtMs
    }
    return response
  })

  const verifyMagicEmailAuth = Effect.fn("SetupAuthAdapter.verifyMagicEmailAuth")(function* (
    input: AuthMagicVerifyRequest
  ) {
    const record = attempts.get(input.attemptId.trim())
    if (!record || !record.magicEmail) {
      return yield* new SetupAuthControlError({
        code: "attempt_not_found",
        message: "Magic login attempt was not found or expired.",
        status: 404
      })
    }
    const nowMs = getNowMs()
    if (record.snapshot.expiresAtMs <= nowMs) {
      yield* updateAttemptStatus(record, {
        status: "error",
        errorCode: "magic_code_expired",
        errorMessage: "Magic verification code expired."
      })
      return yield* new SetupAuthControlError({
        code: "magic_code_expired",
        message: "Magic verification code expired. Request a new code.",
        status: 400
      })
    }

    const digits = input.code.replace(/\D/g, "")
    if (digits.length !== 6) {
      return yield* new SetupAuthControlError({
        code: "invalid_magic_code",
        message: "Enter the 6-digit verification code from your email.",
        status: 400
      })
    }

    yield* updateAttemptStatus(record, { status: "exchanging" })
    const env = getEnv()
    const homeDir = getHomeDir()
    const fetchImpl = getFetch()
    const email = record.magicEmail
    const origin = resolveOpenAgentsOrigin(env)

    const verifyRes = yield* Effect.tryPromise({
      try: () =>
        fetchAuthText(
          `${origin}/api/auth/workos/magic/verify`,
          {
            method: "POST",
            headers: { "content-type": "application/json", accept: "application/json" },
            body: JSON.stringify({ email, code: digits })
          },
          fetchImpl,
          15_000
        ),
      catch: (err) =>
        new SetupAuthControlError({
          code: "magic_verify_failed",
          message: scrubAuthSecrets(err instanceof Error ? err.message : String(err), [
            input.code,
            digits
          ]),
          status: 502
        })
    })

    if (verifyRes.status < 200 || verifyRes.status >= 300) {
      const errMsg = scrubAuthSecrets(
        extractAuthApiError(
          verifyRes.text,
          httpAuthFailureMessage("Invalid or expired login code", verifyRes)
        ),
        [input.code, digits]
      )
      yield* updateAttemptStatus(record, {
        status: "error",
        errorCode: "magic_verify_failed",
        errorMessage: errMsg
      })
      return yield* new SetupAuthControlError({
        code: "magic_verify_failed",
        message: errMsg,
        status: verifyRes.status >= 400 ? verifyRes.status : 400
      })
    }

    const decoded = decodeAndValidateAuthTokenPayload(verifyRes.text, origin, email, {
      env,
      nowMs: getNowMs()
    })
    if (!decoded.ok) {
      const safeErr = scrubAuthSecrets(decoded.message, [input.code, digits])
      yield* updateAttemptStatus(record, {
        status: "error",
        errorCode: decoded.code,
        errorMessage: safeErr
      })
      return yield* new SetupAuthControlError({
        code: decoded.code,
        message: safeErr,
        status: 502
      })
    }

    saveStoredOpenAgentsAuth(decoded.auth, homeDir, {
      nowMs: getNowMs(),
      ...(options.keychainMirror !== undefined ? { keychainMirror: options.keychainMirror } : {}),
      ...(options.platform !== undefined ? { platform: options.platform } : {})
    })

    const finalized = yield* finalizeCloudLoginAttempt(record, decoded.auth, {
      starterCreditEligible: decoded.raw.starter_credit_eligible,
      needsThirdPartyLink: decoded.raw.needs_third_party_link,
      balanceUsdMicros: decoded.raw.usd_credits_micros
    })

    return {
      attempt: finalized.snapshot,
      starterCreditEligible: finalized.starterCreditEligible,
      needsThirdPartyLink: finalized.needsThirdPartyLink
    } satisfies AuthMagicVerifyResponse
  })

  const saveCloudApiKey = Effect.fn("SetupAuthAdapter.saveCloudApiKey")(function* (
    input: AuthCloudKeyRequest
  ) {
    const trimmed = input.apiKey.trim()
    if (!trimmed) {
      return yield* new SetupAuthControlError({
        code: "empty_api_key",
        message: "API key cannot be empty.",
        status: 400
      })
    }

    const env = getEnv()
    const homeDir = getHomeDir()
    const fetchImpl = getFetch()

    const loginExit = yield* Effect.result(loginWithApiKey(trimmed, { env, homeDir, fetchImpl }))
    if (loginExit._tag === "Failure") {
      const err = loginExit.failure
      return {
        ok: false,
        provider: "openagents-cloud",
        model: null,
        source: "cloud",
        code:
          err.status === 401 || err.status === 403
            ? "cloud_token_expired"
            : "cloud_refresh_failed",
        message: scrubAuthSecrets(err.message, [trimmed]),
        detail: err.status ? `HTTP ${err.status}` : null,
        suggestedActions: ["use_api_key", "reauth_cloud"]
      } satisfies SetupRuntimeCheckResponse
    }

    if (options.keychainMirror !== undefined) {
      saveStoredOpenAgentsAuth(loginExit.success, homeDir, {
        nowMs: getNowMs(),
        keychainMirror: options.keychainMirror,
        ...(options.platform !== undefined ? { platform: options.platform } : {})
      })
    }

    const check = yield* checkCloudRuntime({})
    if (input.keepExistingDefault !== true) {
      yield* applyPostAuthPreferencesIfAllowed(
        false,
        "cloud",
        "openagents-cloud",
        "google/gemini-4-neon"
      )
    }
    yield* notifyAuthMutated()
    return check
  })

  const saveByokCredential = Effect.fn("SetupAuthAdapter.saveByokCredential")(function* (
    input: AuthByokRequest
  ) {
    const cleanId = normalizeProviderId(input.provider)
    if (!cleanId) {
      return yield* new SetupAuthControlError({
        code: "invalid_provider",
        message: "Provider id cannot be empty.",
        status: 400
      })
    }
    const cleanKey = input.apiKey.trim()
    const cleanBaseUrl = input.baseUrl?.trim().replace(/\/+$/, "")
    const cleanModel = input.model?.trim()

    if (!cleanKey && !cleanBaseUrl) {
      return yield* new SetupAuthControlError({
        code: "empty_api_key",
        message: "API key cannot be empty.",
        status: 400
      })
    }
    if (cleanBaseUrl && !/^https?:\/\//i.test(cleanBaseUrl)) {
      return yield* new SetupAuthControlError({
        code: "invalid_base_url",
        message: "Provider baseUrl must start with http:// or https://.",
        status: 400
      })
    }

    const homeDir = getHomeDir()
    const nowMs = getNowMs()

    yield* Effect.try({
      try: () => {
        const vault = readByokVaultMap(homeDir)
        vault[cleanId] = {
          apiKey: cleanKey,
          ...(cleanBaseUrl ? { baseUrl: cleanBaseUrl } : {}),
          ...(cleanModel ? { model: cleanModel } : {}),
          updatedAtMs: nowMs
        }
        writeByokVaultMap(homeDir, vault, {
          ...(options.keychainMirror !== undefined
            ? { keychainMirror: options.keychainMirror }
            : {}),
          ...(options.platform !== undefined ? { platform: options.platform } : {}),
          changedAccount: cleanId,
          changedSecret: cleanKey
        })

        if (cleanBaseUrl) {
          const builtin = BUILTIN_BYOK_SPECS.find((s) => s.id === cleanId)
          upsertCustomProviderSecureSync(
            {
              id: cleanId,
              name: builtin?.label ?? cleanId,
              protocol: builtin?.protocol === "anthropic" ? "anthropic" : "openai",
              baseUrl: cleanBaseUrl,
              ...(cleanKey ? { apiKey: cleanKey } : {}),
              ...(cleanModel ? { models: [{ id: cleanModel }] } : {}),
              discoverModels: !cleanModel,
              enabled: true
            },
            homeDir
          )
        }
      },
      catch: (err) =>
        new SetupAuthControlError({
          code: "vault_write_failed",
          message: scrubAuthSecrets(err instanceof Error ? err.message : String(err), [cleanKey]),
          status: 500
        })
    })

    const runtimeCheck = yield* checkProviderRuntime({
      provider: cleanId,
      ...(cleanModel ? { model: cleanModel } : {})
    })

    if (input.keepExistingDefault !== true) {
      const existing = yield* readPreferences()
      const selectedModel = cleanModel ?? runtimeCheck.model ?? existing.model ?? undefined
      if (runtimeCheck.ok) {
        yield* writePreferencesPatch({
          mode: "byok",
          provider: cleanId,
          ...(selectedModel ? { model: selectedModel } : {}),
          onboardingCompleted: true,
          firstRunSkipped: false
        })
      } else if (!existing.provider) {
        yield* writePreferencesPatch({
          mode: "byok",
          provider: cleanId,
          ...(selectedModel ? { model: selectedModel } : {})
        })
      }
    }

    yield* notifyAuthMutated()
    return runtimeCheck
  })

  const probeCustomEndpoint = Effect.fn("SetupAuthAdapter.probeCustomEndpoint")(function* (
    input: AuthCustomProbeRequest
  ) {
    return yield* probeOpenAiCustomEndpointEffect(input, getFetch())
  })

  const logout = Effect.fn("SetupAuthAdapter.logout")(function* (input: AuthLogoutRequest) {
    const homeDir = getHomeDir()
    const env = getEnv()
    const fetchImpl = getFetch()
    const target = input.provider?.trim().toLowerCase()
    const clearCloud = !target || target === "all" || isCloudProviderAlias(target)

    if (clearCloud) {
      yield* Effect.tryPromise({
        try: () => logoutOpenAgents({ env, homeDir, fetchImpl }),
        catch: (err) =>
          new SetupAuthControlError({
            code: "logout_failed",
            message: scrubAuthSecrets(err instanceof Error ? err.message : String(err)),
            status: 500
          })
      })
      cachedCloudSummary = undefined
    }

    if (target === "all") {
      yield* Effect.try({
        try: () => {
          fs.rmSync(resolveByokVaultPath(homeDir), { force: true })
        },
        catch: (err) =>
          new SetupAuthControlError({
            code: "logout_failed",
            message: scrubAuthSecrets(err instanceof Error ? err.message : String(err)),
            status: 500
          })
      })
    } else if (target && !isCloudProviderAlias(target) && !isLocalProviderAlias(target)) {
      const cleanProvider = normalizeProviderId(target)
      yield* Effect.try({
        try: () => {
          const vault = readByokVaultMap(homeDir)
          if (cleanProvider in vault) {
            delete vault[cleanProvider]
            writeByokVaultMap(homeDir, vault)
          }
          removeCustomProviderSecureSync(cleanProvider, homeDir)
        },
        catch: (err) =>
          new SetupAuthControlError({
            code: "logout_failed",
            message: scrubAuthSecrets(err instanceof Error ? err.message : String(err)),
            status: 500
          })
      })
    }

    const prefs = yield* readPreferences()
    const wasCloudPinned = prefs.mode === "cloud" || isCloudProviderAlias(prefs.provider)
    const wasTargetByokPinned =
      Boolean(target) &&
      prefs.provider !== null &&
      prefs.provider !== undefined &&
      normalizeProviderId(prefs.provider) === normalizeProviderId(target ?? "")

    if ((clearCloud && wasCloudPinned) || target === "all" || wasTargetByokPinned) {
      yield* writePreferencesPatch({
        mode: "none",
        provider: null,
        model: null,
        onboardingCompleted: false
      })
    }

    yield* notifyAuthMutated()
  })

  const disposeAttemptsEffect = (): Effect.Effect<void> =>
    Effect.gen(function* () {
      const activeFibers: Array<Fiber.Fiber<void, never>> = []
      for (const rec of attempts.values()) {
        if (rec.callbackServer) {
          try {
            rec.callbackServer.close()
          } catch (err) {
            void err
          }
        }
        if (rec.fiber) {
          activeFibers.push(rec.fiber)
        }
      }
      attempts.clear()
      for (const f of activeFibers) {
        yield* Fiber.interrupt(f).pipe(Effect.ignore)
      }
    })

  const getStateFingerprint = (): Effect.Effect<string> =>
    Effect.sync(() => {
      const homeDir = getHomeDir()
      const authPath = path.join(homeDir, ".openagents", "psionic-code", "auth.json")
      return [
        `auth=${statFileToken(authPath)}`,
        `prefs=${statFileToken(resolvePreferencesPath(homeDir))}`,
        `vault=${statFileToken(resolveByokVaultPath(homeDir))}`,
        `prov=${statFileToken(resolveProvidersFilePath(homeDir))}`
      ].join("|")
    })

  return {
    cloudEnabled: true,
    getStateFingerprint,
    readPreferences,
    writePreferencesPatch,
    getCloudStatus,
    listProviders,
    listConfiguredByokProviders,
    checkCloudRuntime,
    checkProviderRuntime,
    startCloudAuth,
    getCloudAuthAttempt,
    startMagicEmailAuth,
    verifyMagicEmailAuth,
    saveCloudApiKey,
    saveByokCredential,
    probeCustomEndpoint,
    logout,
    disposeAttemptsEffect
  }
}
