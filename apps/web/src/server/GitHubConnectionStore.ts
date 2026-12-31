import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto"
import { Db, type DbError, LiveQueryInvalidator } from "@openagentsinc/server-core/server"
import { Context, Data, Effect, Layer, Option, Redacted } from "effect"
import { isProductionEnvironment } from "./Auth.ts"
import { makeGitHubVaultRepo } from "./domains/d7-d8-agents-vaults-ops/d7VaultsAndWebhooksRepo.ts"
import {
  createLazyMemoryEffuseDeps,
  type EffuseDomainDeps,
  type LegacyRpcClientLike,
  type LegacyRpcConfigLike,
  type LegacyRpcErrorLike,
  makeStructuralHttpRpcClient,
  resolveEffuseDbFromEnvOrContext
} from "./domains/d7-d8-agents-vaults-ops/dbRuntime.ts"
import {
  buildProviderVaultKeyRingFromEnv,
  decryptAndLazyRotateProviderSecret,
  encryptProviderSecret,
  makeProviderVaultKeyRing,
  type ProviderVaultKeyRing
} from "./ProviderVaultCrypto.ts"

export class GitHubConnectionError extends Data.TaggedError("GitHubConnectionError")<{
  readonly status: number
  readonly message: string
}> {
  constructor(message: string, status = 500) {
    super({ message, status })
  }
}

export interface StoredGitHubConnection {
  readonly token: Redacted.Redacted<string>
  readonly login: string
  readonly name: string
  readonly email: string
  readonly scopes: ReadonlyArray<string>
}

export interface SaveGitHubConnectionInput {
  readonly token: string
  readonly login: string
  readonly name: string
  readonly email: string
  readonly scopes: ReadonlyArray<string>
}

export interface GitHubOAuthExchangeResult {
  readonly accessToken: string
  readonly scopes: ReadonlyArray<string>
}

export interface GitHubConnectionStoreApi {
  readonly mode: "effuse" | "convex" | "memory"
  readonly oauthConfigured: boolean
  readonly clientId: string
  readonly buildAuthorizeUrl: (opts: {
    readonly state: string
    readonly scopes?: ReadonlyArray<string> | undefined
  }) => Effect.Effect<string, GitHubConnectionError>
  readonly exchangeCode: (opts: {
    readonly code: string
  }) => Effect.Effect<GitHubOAuthExchangeResult, GitHubConnectionError>
  readonly fetchProfile: (opts: {
    readonly accessToken: string
    readonly fallbackName?: string | undefined
    readonly fallbackEmail?: string | undefined
  }) => Effect.Effect<{
    readonly id?: string | undefined
    readonly createdAtMs?: number | null | undefined
    readonly login: string
    readonly name: string
    readonly email: string
  }>
  readonly save: (
    account: string,
    input: SaveGitHubConnectionInput
  ) => Effect.Effect<void, GitHubConnectionError>
  readonly get: (
    account: string
  ) => Effect.Effect<StoredGitHubConnection | null, GitHubConnectionError>
  readonly remove: (account: string) => Effect.Effect<void, GitHubConnectionError>
}

const DEFAULT_GITHUB_SCOPES: ReadonlyArray<string> = ["repo", "read:user", "user:email"]
const DEV_FALLBACK_GITHUB_ENC_KEY = "oa-local-dev-github-enc-key-not-for-prod"
const GITHUB_VAULT_ENVELOPE_PREFIX = "pv2:"
const GITHUB_VAULT_PROVIDER_ACCOUNT_ID = "github"

interface StoredGitHubEnvelope {
  readonly token: string
  readonly name: string
  readonly email: string
}

const deriveAesKey = (secret: string): Buffer =>
  createHash("sha256").update(`openagents.github.v1:${secret}`).digest()

export const encryptGitHubToken = (plaintext: string, secret: string): string => {
  const key = deriveAesKey(secret)
  const iv = randomBytes(12)
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 })
  const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()])
  const tag = cipher.getAuthTag()
  return `v1:${iv.toString("base64url")}:${tag.toString("base64url")}:${enc.toString("base64url")}`
}

export const decryptGitHubToken = (ciphertext: string, secret: string): string | null => {
  const parts = ciphertext.split(":")
  if (parts.length !== 4 || parts[0] !== "v1") return null
  try {
    const key = deriveAesKey(secret)
    const iv = Buffer.from(parts[1]!, "base64url")
    const tag = Buffer.from(parts[2]!, "base64url")
    const data = Buffer.from(parts[3]!, "base64url")
    if (iv.length !== 12 || tag.length !== 16) return null
    const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: 16 })
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8")
  } catch (err) {
    void err
    return null
  }
}

const encryptGitHubEnvelope = (
  keyRing: ProviderVaultKeyRing,
  accountId: string,
  envelope: StoredGitHubEnvelope
): { readonly tokenEnc: string; readonly keyVersion: string } => {
  const enc = encryptProviderSecret(
    keyRing,
    { accountId, providerAccountId: GITHUB_VAULT_PROVIDER_ACCOUNT_ID },
    envelope
  )
  return {
    tokenEnc: `${GITHUB_VAULT_ENVELOPE_PREFIX}${enc.secretEnc}`,
    keyVersion: `${GITHUB_VAULT_ENVELOPE_PREFIX}${enc.keyVersion}`
  }
}

const decryptGitHubEnvelope = (
  keyRing: ProviderVaultKeyRing,
  accountId: string,
  tokenEnc: string,
  keyVersion: string,
  legacySecret?: string | undefined
): {
  readonly envelope: StoredGitHubEnvelope
  readonly needsMigration: boolean
} | null => {
  if (tokenEnc.startsWith(GITHUB_VAULT_ENVELOPE_PREFIX)) {
    try {
      const { value, rotated } = decryptAndLazyRotateProviderSecret<Partial<StoredGitHubEnvelope>>(
        keyRing,
        { accountId, providerAccountId: GITHUB_VAULT_PROVIDER_ACCOUNT_ID },
        tokenEnc.slice(GITHUB_VAULT_ENVELOPE_PREFIX.length)
      )
      if (typeof value?.token !== "string" || value.token.length === 0) return null
      return {
        envelope: {
          token: value.token,
          name: typeof value.name === "string" ? value.name : "",
          email: typeof value.email === "string" ? value.email : ""
        },
        needsMigration: rotated !== undefined
      }
    } catch (err) {
      void err
      return null
    }
  }

  const cleanLegacy = (legacySecret ?? "").trim()
  if (cleanLegacy.length === 0) return null
  const decrypted = decryptGitHubToken(tokenEnc, cleanLegacy)
  if (!decrypted) return null
  if (keyVersion === "v2-json") {
    try {
      const parsed = JSON.parse(decrypted) as Partial<StoredGitHubEnvelope>
      if (typeof parsed.token !== "string" || parsed.token.length === 0) return null
      return {
        envelope: {
          token: parsed.token,
          name: typeof parsed.name === "string" ? parsed.name : "",
          email: typeof parsed.email === "string" ? parsed.email : ""
        },
        needsMigration: true
      }
    } catch (err) {
      void err
      return null
    }
  }
  return {
    envelope: {
      token: decrypted,
      name: "",
      email: ""
    },
    needsMigration: true
  }
}

export const resolveGitHubEncryptionConfig = (
  env: Readonly<Record<string, string | undefined>> = process.env,
  explicit?: {
    readonly keyRing?: ProviderVaultKeyRing | undefined
    readonly encryptionKey?: string | undefined
  }
): {
  readonly keyRing: ProviderVaultKeyRing
  readonly legacyEncryptionKey: string
} => {
  let legacyKey = (
    explicit?.encryptionKey ??
    env["GITHUB_TOKEN_ENCRYPTION_KEY"] ??
    env["OA_SESSION_SECRET"] ??
    ""
  ).trim()

  const rawJson = (env["GITHUB_OAUTH_JSON"] ?? "").trim()
  if (!legacyKey && rawJson.length > 0) {
    try {
      const parsed = JSON.parse(rawJson) as Record<string, unknown>
      if (typeof parsed["token_encryption_key"] === "string") {
        legacyKey = parsed["token_encryption_key"].trim()
      }
    } catch (err) {
      void err
    }
  }

  if (explicit?.keyRing) {
    return {
      keyRing: explicit.keyRing,
      legacyEncryptionKey: legacyKey
    }
  }

  const hasVaultEnv =
    (env["OA_ENCRYPTION_KEYS"] ?? "").trim().length > 0 ||
    (env["OA_PROVIDER_VAULT_KEY"] ?? "").trim().length > 0 ||
    (env["OA_PROVIDER_VAULT_KEYS_JSON"] ?? "").trim().length > 0

  if (explicit?.encryptionKey && explicit.encryptionKey.trim().length > 0) {
    const clean = explicit.encryptionKey.trim()
    return {
      keyRing: makeProviderVaultKeyRing({
        activeVersion: "v1",
        keys: { v1: clean },
        ephemeral: false
      }),
      legacyEncryptionKey: clean
    }
  }

  if (hasVaultEnv) {
    return {
      keyRing: buildProviderVaultKeyRingFromEnv(env),
      legacyEncryptionKey: legacyKey
    }
  }

  if (legacyKey.length > 0) {
    return {
      keyRing: makeProviderVaultKeyRing({
        activeVersion: "v1",
        keys: { v1: legacyKey },
        ephemeral: false
      }),
      legacyEncryptionKey: legacyKey
    }
  }

  if (isProductionEnvironment(env)) {
    throw new GitHubConnectionError(
      "GitHub token encryption key is required in production (set OA_ENCRYPTION_KEYS, OA_PROVIDER_VAULT_KEY, GITHUB_TOKEN_ENCRYPTION_KEY, or OA_SESSION_SECRET).",
      500
    )
  }

  return {
    keyRing: makeProviderVaultKeyRing({
      activeVersion: "v1",
      keys: { v1: DEV_FALLBACK_GITHUB_ENC_KEY },
      ephemeral: true
    }),
    legacyEncryptionKey: DEV_FALLBACK_GITHUB_ENC_KEY
  }
}

export const parseGitHubEnvConfig = (
  env: Readonly<Record<string, string | undefined>> = process.env
): {
  readonly clientId: string
  readonly clientSecret: string
  readonly keyRing: ProviderVaultKeyRing
  readonly legacyEncryptionKey: string
} => {
  let clientId = (env["GITHUB_OAUTH_CLIENT_ID"] ?? "").trim()
  let clientSecret = (env["GITHUB_OAUTH_CLIENT_SECRET"] ?? "").trim()

  const rawJson = (env["GITHUB_OAUTH_JSON"] ?? "").trim()
  if (rawJson.length > 0) {
    try {
      const parsed = JSON.parse(rawJson) as Record<string, unknown>
      if (!clientId && typeof parsed["client_id"] === "string") {
        clientId = parsed["client_id"].trim()
      }
      if (!clientSecret && typeof parsed["client_secret"] === "string") {
        clientSecret = parsed["client_secret"].trim()
      }
    } catch (err) {
      void err
    }
  }

  const cryptoCfg = resolveGitHubEncryptionConfig(env)

  return {
    clientId,
    clientSecret,
    keyRing: cryptoCfg.keyRing,
    legacyEncryptionKey: cryptoCfg.legacyEncryptionKey
  }
}

const makeOAuthHelpers = (config: {
  readonly clientId: string
  readonly clientSecret: string
  readonly fetchImpl?: typeof fetch | undefined
}) => {
  const fetchFn = config.fetchImpl ?? fetch
  const oauthConfigured = config.clientId.length > 0 && config.clientSecret.length > 0

  return {
    oauthConfigured,
    clientId: config.clientId,

    buildAuthorizeUrl: ({
      state,
      scopes
    }: {
      readonly state: string
      readonly scopes?: ReadonlyArray<string> | undefined
    }): Effect.Effect<string, GitHubConnectionError> => {
      if (!oauthConfigured) {
        return Effect.fail(new GitHubConnectionError("GitHub OAuth is not configured.", 503))
      }
      const u = new URL("https://github.com/login/oauth/authorize")
      u.searchParams.set("client_id", config.clientId)
      u.searchParams.set(
        "scope",
        (scopes && scopes.length > 0 ? scopes : DEFAULT_GITHUB_SCOPES).join(" ")
      )
      u.searchParams.set("state", state)
      return Effect.succeed(u.toString())
    },

    exchangeCode: ({
      code
    }: {
      readonly code: string
    }): Effect.Effect<GitHubOAuthExchangeResult, GitHubConnectionError> => {
      if (!oauthConfigured) {
        return Effect.fail(new GitHubConnectionError("GitHub OAuth is not configured.", 503))
      }
      return Effect.tryPromise({
        try: async () => {
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), 10_000)
          try {
            const res = await fetchFn("https://github.com/login/oauth/access_token", {
              method: "POST",
              headers: {
                accept: "application/json",
                "content-type": "application/json",
                "user-agent": "openagents.com"
              },
              body: JSON.stringify({
                client_id: config.clientId,
                client_secret: config.clientSecret,
                code
              }),
              signal: controller.signal
            })
            const data = (await res.json()) as Record<string, unknown>
            if (
              !res.ok ||
              typeof data["access_token"] !== "string" ||
              data["access_token"].length === 0
            ) {
              const errMsg =
                (typeof data["error_description"] === "string" && data["error_description"]) ||
                (typeof data["error"] === "string" && data["error"]) ||
                `GitHub token exchange failed (${res.status})`
              throw new GitHubConnectionError(errMsg, 502)
            }
            const rawScope = typeof data["scope"] === "string" ? data["scope"] : ""
            const scopes = rawScope
              .split(/[,\s]+/)
              .map((s) => s.trim())
              .filter((s) => s.length > 0)
            return {
              accessToken: data["access_token"],
              scopes: scopes.length > 0 ? scopes : [...DEFAULT_GITHUB_SCOPES]
            }
          } finally {
            clearTimeout(timer)
          }
        },
        catch: (err) =>
          err instanceof GitHubConnectionError
            ? err
            : new GitHubConnectionError(
                err instanceof Error ? err.message : String(err),
                502
              )
      })
    },

    fetchProfile: ({
      accessToken,
      fallbackName,
      fallbackEmail
    }: {
      readonly accessToken: string
      readonly fallbackName?: string | undefined
      readonly fallbackEmail?: string | undefined
    }): Effect.Effect<{
      readonly id: string
      readonly createdAtMs: number | null
      readonly login: string
      readonly name: string
      readonly email: string
    }> =>
      Effect.tryPromise({
        try: async () => {
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), 5_000)
          try {
            const res = await fetchFn("https://api.github.com/user", {
              headers: {
                authorization: `Bearer ${accessToken}`,
                accept: "application/vnd.github+json",
                "user-agent": "openagents.com"
              },
              signal: controller.signal
            })
            if (!res.ok) {
              return {
                id: "",
                createdAtMs: null,
                login: "",
                name: fallbackName || "OpenAgents User",
                email: fallbackEmail || "user@openagents.com"
              }
            }
            const data = (await res.json()) as Record<string, unknown>
            const rawId = data["id"]
            const id =
              typeof rawId === "number" && Number.isFinite(rawId)
                ? String(Math.trunc(rawId))
                : typeof rawId === "string"
                  ? rawId.trim()
                  : ""
            const rawCreated =
              typeof data["created_at"] === "string" ? data["created_at"].trim() : ""
            const parsedCreated = rawCreated.length > 0 ? Date.parse(rawCreated) : Number.NaN
            const createdAtMs =
              Number.isFinite(parsedCreated) && parsedCreated > 0 ? parsedCreated : null
            const login = typeof data["login"] === "string" ? data["login"].trim() : ""
            const name =
              (typeof data["name"] === "string" && data["name"].trim().length > 0
                ? data["name"].trim()
                : login) ||
              fallbackName ||
              "OpenAgents User"
            const publicEmail =
              typeof data["email"] === "string" && data["email"].trim().length > 0
                ? data["email"].trim()
                : ""
            let resolvedEmail = publicEmail
            if (resolvedEmail.length === 0) {
              try {
                const emailRes = await fetchFn("https://api.github.com/user/emails", {
                  headers: {
                    authorization: `Bearer ${accessToken}`,
                    accept: "application/vnd.github+json",
                    "user-agent": "openagents.com"
                  },
                  signal: controller.signal
                })
                if (emailRes.ok) {
                  const emailsJson = (await emailRes.json()) as unknown
                  if (Array.isArray(emailsJson)) {
                    const records = emailsJson.filter(
                      (entry): entry is Record<string, unknown> =>
                        typeof entry === "object" && entry !== null && !Array.isArray(entry)
                    )
                    const primaryVerified = records.find(
                      (e) =>
                        e["primary"] === true &&
                        e["verified"] === true &&
                        typeof e["email"] === "string" &&
                        e["email"].trim().length > 0
                    )
                    const anyVerified = records.find(
                      (e) =>
                        e["verified"] === true &&
                        typeof e["email"] === "string" &&
                        e["email"].trim().length > 0
                    )
                    const chosen = primaryVerified ?? anyVerified
                    if (chosen && typeof chosen["email"] === "string") {
                      resolvedEmail = chosen["email"].trim()
                    }
                  }
                }
              } catch (err) {
                void err
              }
            }
            const email =
              resolvedEmail ||
              fallbackEmail ||
              (login ? `${login}@users.noreply.github.com` : "user@openagents.com")
            return { id, createdAtMs, login, name, email }
          } finally {
            clearTimeout(timer)
          }
        },
        catch: () => new GitHubConnectionError("profile fetch failed", 502)
      }).pipe(
        Effect.orElseSucceed(() => ({
          id: "",
          createdAtMs: null,
          login: "",
          name: fallbackName || "OpenAgents User",
          email: fallbackEmail || "user@openagents.com"
        }))
      )
  }
}

export interface GitHubConnectionEffuseOptions {
  readonly clientId?: string | undefined
  readonly clientSecret?: string | undefined
  readonly encryptionKey?: string | undefined
  readonly keyRing?: ProviderVaultKeyRing | undefined
  readonly legacyEncryptionKey?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly modeOverride?: "effuse" | "memory" | undefined
}

const mapDbErr = (err: DbError): GitHubConnectionError =>
  new GitHubConnectionError(err.message, 503)

export class GitHubConnectionStore extends Context.Service<
  GitHubConnectionStore,
  GitHubConnectionStoreApi
>()("openagents/GitHubConnectionStore") {
  static readonly makeEffuseDb = (
    deps: EffuseDomainDeps & GitHubConnectionEffuseOptions
  ): GitHubConnectionStoreApi => {
    const repo = makeGitHubVaultRepo({
      db: deps.db,
      liveQueryInvalidator: deps.liveQueryInvalidator
    })
    const cryptoCfg = resolveGitHubEncryptionConfig(deps.env ?? process.env, {
      keyRing: deps.keyRing,
      encryptionKey: deps.encryptionKey
    })
    const keyRing = cryptoCfg.keyRing
    const legacyKey = deps.legacyEncryptionKey ?? cryptoCfg.legacyEncryptionKey
    const helpers = makeOAuthHelpers({
      clientId: deps.clientId ?? "",
      clientSecret: deps.clientSecret ?? "",
      fetchImpl: deps.fetchImpl
    })

    return GitHubConnectionStore.of({
      mode: deps.modeOverride ?? "effuse",
      ...helpers,
      save: (account, input) => {
        const encrypted = encryptGitHubEnvelope(keyRing, account, {
          token: input.token,
          name: input.name,
          email: input.email
        })
        return repo
          .setConnection({
            accountId: account,
            connected: true,
            login: input.login,
            scopes: input.scopes,
            needsReauth: false,
            tokenEnc: encrypted.tokenEnc,
            keyVersion: encrypted.keyVersion,
            nowMs: Date.now()
          })
          .pipe(Effect.mapError(mapDbErr))
      },
      get: (account) =>
        repo.getTokenAndStatus(account).pipe(
          Effect.mapError(mapDbErr),
          Effect.flatMap(({ tokenDoc, statusDoc }) => {
            if (!tokenDoc) return Effect.succeed(null)
            const decoded = decryptGitHubEnvelope(
              keyRing,
              account,
              tokenDoc.tokenEnc,
              tokenDoc.keyVersion,
              legacyKey
            )
            if (!decoded) return Effect.succeed(null)
            const login = statusDoc?.login ?? ""
            const scopes = statusDoc ? [...statusDoc.scopes] : []
            const resolvedName = decoded.envelope.name || login || "OpenAgents User"
            const resolvedEmail =
              decoded.envelope.email || (login ? `${login}@users.noreply.github.com` : "")
            const result: StoredGitHubConnection = {
              token: Redacted.make(decoded.envelope.token),
              login,
              name: resolvedName,
              email: resolvedEmail,
              scopes
            }
            if (!decoded.needsMigration) {
              return Effect.succeed(result)
            }
            const migrated = encryptGitHubEnvelope(keyRing, account, {
              token: decoded.envelope.token,
              name: resolvedName,
              email: resolvedEmail
            })
            return repo
              .setConnection({
                accountId: account,
                connected: true,
                login,
                scopes,
                needsReauth: statusDoc?.needsReauth ?? false,
                tokenEnc: migrated.tokenEnc,
                keyVersion: migrated.keyVersion,
                nowMs: Date.now()
              })
              .pipe(
                Effect.as(result),
                Effect.orElseSucceed(() => result)
              )
          })
        ),
      remove: (account) => repo.disconnect(account).pipe(Effect.asVoid, Effect.mapError(mapDbErr))
    })
  }

  static readonly layerEffuseDb = (
    opts?: GitHubConnectionEffuseOptions
  ): Layer.Layer<GitHubConnectionStore, never, Db> =>
    Layer.effect(
      GitHubConnectionStore,
      Effect.gen(function* () {
        const db = yield* Db
        const invOpt = yield* Effect.serviceOption(LiveQueryInvalidator)
        return GitHubConnectionStore.makeEffuseDb({
          ...opts,
          db,
          liveQueryInvalidator: Option.getOrUndefined(invOpt)
        })
      })
    )

  static readonly makeMemory = (opts?: {
    readonly clientId?: string | undefined
    readonly clientSecret?: string | undefined
    readonly encryptionKey?: string | undefined
    readonly keyRing?: ProviderVaultKeyRing | undefined
    readonly legacyEncryptionKey?: string | undefined
    readonly fetchImpl?: typeof fetch | undefined
  }): GitHubConnectionStoreApi => {
    const lazy = createLazyMemoryEffuseDeps()
    const keyRing =
      opts?.keyRing ??
      makeProviderVaultKeyRing({
        activeVersion: "v1",
        keys: { v1: opts?.encryptionKey || "oa-memory-github-enc-key" },
        ephemeral: !opts?.encryptionKey
      })
    const legacyKey =
      opts?.legacyEncryptionKey ?? opts?.encryptionKey ?? "oa-memory-github-enc-key"
    return GitHubConnectionStore.makeEffuseDb({
      db: lazy.db,
      blobRegistry: lazy.blobRegistry,
      modeOverride: "memory",
      clientId: opts?.clientId,
      clientSecret: opts?.clientSecret,
      keyRing,
      legacyEncryptionKey: legacyKey,
      fetchImpl: opts?.fetchImpl
    })
  }

  static readonly layerMemory = Layer.sync(GitHubConnectionStore, () =>
    GitHubConnectionStore.makeMemory()
  )

  /** @deprecated Legacy RPC shim retained for unmigrated mock tests (`EncryptionSecurityHardening.test.ts`). */
  static readonly makeConvex = (config: {
    readonly client: LegacyRpcClientLike
    readonly clientId?: string | undefined
    readonly clientSecret?: string | undefined
    readonly encryptionKey?: string | undefined
    readonly keyRing?: ProviderVaultKeyRing | undefined
    readonly legacyEncryptionKey?: string | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
  }): GitHubConnectionStoreApi => {
    interface ConvexGitHubTokenDoc {
      readonly accountId: string
      readonly tokenEnc: string
      readonly keyVersion: string
    }
    interface ConvexGitHubStatusDoc {
      readonly accountId: string
      readonly connected: boolean
      readonly login?: string | undefined
      readonly scopes: ReadonlyArray<string>
      readonly needsReauth: boolean
    }

    const cryptoCfg = resolveGitHubEncryptionConfig(config.env ?? process.env, {
      keyRing: config.keyRing,
      encryptionKey: config.encryptionKey
    })
    const keyRing = cryptoCfg.keyRing
    const legacyKey = config.legacyEncryptionKey ?? cryptoCfg.legacyEncryptionKey
    const helpers = makeOAuthHelpers({
      clientId: config.clientId ?? "",
      clientSecret: config.clientSecret ?? "",
      fetchImpl: config.fetchImpl
    })
    const mapConvexErr = (err: LegacyRpcErrorLike) =>
      new GitHubConnectionError(err.message, err.status)

    return GitHubConnectionStore.of({
      mode: "convex",
      ...helpers,
      save: (account, input) => {
        const encrypted = encryptGitHubEnvelope(keyRing, account, {
          token: input.token,
          name: input.name,
          email: input.email
        })
        return config.client
          .mutation("github:setConnectionInternal", {
            accountId: account,
            connected: true,
            ...(input.login.length > 0 ? { login: input.login } : {}),
            scopes: [...input.scopes],
            needsReauth: false,
            tokenEnc: encrypted.tokenEnc,
            keyVersion: encrypted.keyVersion
          })
          .pipe(Effect.asVoid, Effect.mapError(mapConvexErr))
      },
      get: (account) =>
        Effect.all([
          config.client.query<ConvexGitHubTokenDoc | null>("github:getTokenInternal", {
            accountId: account
          }),
          config.client.query<ConvexGitHubStatusDoc | null>("snapshots:getGitHubStatusInternal", {
            accountId: account
          })
        ]).pipe(
          Effect.mapError(mapConvexErr),
          Effect.flatMap(([tokenDoc, statusDoc]): Effect.Effect<StoredGitHubConnection | null> => {
            if (!tokenDoc) return Effect.succeed(null)
            const decoded = decryptGitHubEnvelope(
              keyRing,
              account,
              tokenDoc.tokenEnc,
              tokenDoc.keyVersion,
              legacyKey
            )
            if (!decoded) return Effect.succeed(null)
            const login = statusDoc?.login ?? ""
            const scopes = statusDoc ? [...statusDoc.scopes] : []
            const resolvedName = decoded.envelope.name || login || "OpenAgents User"
            const resolvedEmail =
              decoded.envelope.email || (login ? `${login}@users.noreply.github.com` : "")
            const result: StoredGitHubConnection = {
              token: Redacted.make(decoded.envelope.token),
              login,
              name: resolvedName,
              email: resolvedEmail,
              scopes
            }
            if (!decoded.needsMigration) {
              return Effect.succeed(result)
            }
            const migrated = encryptGitHubEnvelope(keyRing, account, {
              token: decoded.envelope.token,
              name: resolvedName,
              email: resolvedEmail
            })
            return config.client
              .mutation("github:setConnectionInternal", {
                accountId: account,
                connected: true,
                ...(login.length > 0 ? { login } : {}),
                scopes,
                needsReauth: statusDoc?.needsReauth ?? false,
                tokenEnc: migrated.tokenEnc,
                keyVersion: migrated.keyVersion
              })
              .pipe(
                Effect.as(result),
                Effect.orElseSucceed(() => result)
              )
          })
        ),
      remove: (account) =>
        config.client
          .mutation("snapshots:disconnectGitHubInternal", { accountId: account })
          .pipe(Effect.asVoid, Effect.mapError(mapConvexErr))
    })
  }

  /** @deprecated Legacy RPC layer shim; production uses `layerEffuseDb` / `layerFromEnv`. */
  static readonly layerConvex = (
    config: LegacyRpcConfigLike & {
      readonly clientId?: string | undefined
      readonly clientSecret?: string | undefined
      readonly encryptionKey?: string | undefined
      readonly keyRing?: ProviderVaultKeyRing | undefined
      readonly legacyEncryptionKey?: string | undefined
      readonly env?: Readonly<Record<string, string | undefined>> | undefined
    }
  ): Layer.Layer<GitHubConnectionStore> =>
    Layer.sync(GitHubConnectionStore, () =>
      GitHubConnectionStore.makeConvex({
        client: makeStructuralHttpRpcClient(config),
        clientId: config.clientId,
        clientSecret: config.clientSecret,
        encryptionKey: config.encryptionKey,
        keyRing: config.keyRing,
        legacyEncryptionKey: config.legacyEncryptionKey,
        fetchImpl: config.fetchImpl,
        env: config.env
      })
    )

  static readonly layerFromEnv = Layer.effect(
    GitHubConnectionStore,
    Effect.gen(function* () {
      const cfg = parseGitHubEnvConfig()
      const resolved = yield* resolveEffuseDbFromEnvOrContext()
      return GitHubConnectionStore.makeEffuseDb({
        db: resolved.db,
        blobRegistry: resolved.blobRegistry,
        liveQueryInvalidator: resolved.liveQueryInvalidator,
        modeOverride: resolved.mode,
        ...cfg
      })
    })
  )
}
