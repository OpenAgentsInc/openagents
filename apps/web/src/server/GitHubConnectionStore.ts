import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto"
import { Context, Effect, Layer, Redacted } from "effect"
import {
  ConvexAdminClient,
  type ConvexAdminClientApi,
  type ConvexAdminClientConfig,
  type ConvexAdminError,
  resolveConvexAdminEnv
} from "./ConvexAdminClient.ts"

export class GitHubConnectionError {
  readonly _tag = "GitHubConnectionError"
  readonly status: number
  readonly message: string
  constructor(message: string, status = 500) {
    this.message = message
    this.status = status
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
  readonly mode: "convex" | "memory"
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

const deriveAesKey = (secret: string): Buffer =>
  createHash("sha256").update(`openagents.github.v1:${secret}`).digest()

export const encryptGitHubToken = (plaintext: string, secret: string): string => {
  const key = deriveAesKey(secret)
  const iv = randomBytes(12)
  const cipher = createCipheriv("aes-256-gcm", key, iv)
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
    const decipher = createDecipheriv("aes-256-gcm", key, iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8")
  } catch {
    return null
  }
}

const parseGitHubEnvConfig = (): {
  readonly clientId: string
  readonly clientSecret: string
  readonly encryptionKey: string
} => {
  let clientId = (process.env["GITHUB_OAUTH_CLIENT_ID"] ?? "").trim()
  let clientSecret = (process.env["GITHUB_OAUTH_CLIENT_SECRET"] ?? "").trim()
  let encryptionKey = (
    process.env["GITHUB_TOKEN_ENCRYPTION_KEY"] ??
    process.env["OA_SESSION_SECRET"] ??
    ""
  ).trim()

  const rawJson = (process.env["GITHUB_OAUTH_JSON"] ?? "").trim()
  if (rawJson.length > 0) {
    try {
      const parsed = JSON.parse(rawJson) as Record<string, unknown>
      if (!clientId && typeof parsed["client_id"] === "string") {
        clientId = parsed["client_id"].trim()
      }
      if (!clientSecret && typeof parsed["client_secret"] === "string") {
        clientSecret = parsed["client_secret"].trim()
      }
      if (!encryptionKey && typeof parsed["token_encryption_key"] === "string") {
        encryptionKey = parsed["token_encryption_key"].trim()
      }
    } catch {
      // ignore invalid JSON
    }
  }

  return {
    clientId,
    clientSecret,
    encryptionKey: encryptionKey || "oa-local-dev-github-enc-key-not-for-prod"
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
      // Intentionally omit redirect_uri so GitHub always uses the exact Authorization
      // callback URL registered on the GitHub OAuth App (`/auth/github/callback`),
      // preventing redirect_uri mismatch errors.
      u.searchParams.set("scope", (scopes && scopes.length > 0 ? scopes : DEFAULT_GITHUB_SCOPES).join(" "))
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
            if (!res.ok || typeof data["access_token"] !== "string" || data["access_token"].length === 0) {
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
            const rawCreated = typeof data["created_at"] === "string" ? data["created_at"].trim() : ""
            const parsedCreated = rawCreated.length > 0 ? Date.parse(rawCreated) : Number.NaN
            const createdAtMs = Number.isFinite(parsedCreated) && parsedCreated > 0 ? parsedCreated : null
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
              } catch {
                // ignore optional /user/emails lookup failure and fall back cleanly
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
        catch: () =>
          new GitHubConnectionError("profile fetch failed", 502)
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

export class GitHubConnectionStore extends Context.Service<
  GitHubConnectionStore,
  GitHubConnectionStoreApi
>()("openagents/GitHubConnectionStore") {
  static readonly makeMemory = (opts?: {
    readonly clientId?: string | undefined
    readonly clientSecret?: string | undefined
    readonly encryptionKey?: string | undefined
    readonly fetchImpl?: typeof fetch | undefined
  }): GitHubConnectionStoreApi => {
    const byAccount = new Map<
      string,
      {
        readonly tokenEnc: string
        readonly login: string
        readonly name: string
        readonly email: string
        readonly scopes: ReadonlyArray<string>
      }
    >()
    const encKey = opts?.encryptionKey || "oa-memory-github-enc-key"
    const helpers = makeOAuthHelpers({
      clientId: opts?.clientId ?? "",
      clientSecret: opts?.clientSecret ?? "",
      fetchImpl: opts?.fetchImpl
    })

    return GitHubConnectionStore.of({
      mode: "memory",
      ...helpers,
      save: (account, input) =>
        Effect.sync(() => {
          byAccount.set(account, {
            tokenEnc: encryptGitHubToken(input.token, encKey),
            login: input.login,
            name: input.name,
            email: input.email,
            scopes: [...input.scopes]
          })
        }),
      get: (account) =>
        Effect.sync(() => {
          const row = byAccount.get(account)
          if (!row) return null
          const token = decryptGitHubToken(row.tokenEnc, encKey)
          if (!token) return null
          return {
            token: Redacted.make(token),
            login: row.login,
            name: row.name,
            email: row.email,
            scopes: [...row.scopes]
          }
        }),
      remove: (account) =>
        Effect.sync(() => {
          byAccount.delete(account)
        })
    })
  }

  static readonly layerMemory = Layer.sync(GitHubConnectionStore, () =>
    GitHubConnectionStore.makeMemory()
  )

  static readonly makeConvex = (config: {
    readonly client: ConvexAdminClientApi
    readonly clientId?: string | undefined
    readonly clientSecret?: string | undefined
    readonly encryptionKey?: string | undefined
    readonly fetchImpl?: typeof fetch | undefined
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

    const encKey = config.encryptionKey || "oa-local-dev-github-enc-key-not-for-prod"
    const helpers = makeOAuthHelpers({
      clientId: config.clientId ?? "",
      clientSecret: config.clientSecret ?? "",
      fetchImpl: config.fetchImpl
    })
    const mapConvexErr = (err: ConvexAdminError) =>
      new GitHubConnectionError(err.message, err.status)

    return GitHubConnectionStore.of({
      mode: "convex",
      ...helpers,
      save: (account, input) => {
        const envelope = JSON.stringify({
          token: input.token,
          name: input.name,
          email: input.email
        })
        const tokenEnc = encryptGitHubToken(envelope, encKey)
        return config.client
          .mutation("github:setConnectionInternal", {
            accountId: account,
            connected: true,
            ...(input.login.length > 0 ? { login: input.login } : {}),
            scopes: [...input.scopes],
            needsReauth: false,
            tokenEnc,
            keyVersion: "v2-json"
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
          Effect.map(([tokenDoc, statusDoc]): StoredGitHubConnection | null => {
            if (!tokenDoc) return null
            const decrypted = decryptGitHubToken(tokenDoc.tokenEnc, encKey)
            if (!decrypted) return null
            const login = statusDoc?.login ?? ""
            const scopes = statusDoc ? [...statusDoc.scopes] : []
            if (tokenDoc.keyVersion === "v2-json") {
              try {
                const parsed = JSON.parse(decrypted) as {
                  readonly token?: unknown
                  readonly name?: unknown
                  readonly email?: unknown
                }
                if (typeof parsed.token !== "string" || parsed.token.length === 0) {
                  return null
                }
                return {
                  token: Redacted.make(parsed.token),
                  login,
                  name: typeof parsed.name === "string" ? parsed.name : login,
                  email: typeof parsed.email === "string" ? parsed.email : "",
                  scopes
                }
              } catch {
                return null
              }
            }
            return {
              token: Redacted.make(decrypted),
              login,
              name: login || "OpenAgents User",
              email: login ? `${login}@users.noreply.github.com` : "",
              scopes
            }
          })
        ),
      remove: (account) =>
        config.client
          .mutation("snapshots:disconnectGitHubInternal", { accountId: account })
          .pipe(Effect.asVoid, Effect.mapError(mapConvexErr))
    })
  }

  static readonly layerConvex = (
    config: ConvexAdminClientConfig & {
      readonly clientId?: string | undefined
      readonly clientSecret?: string | undefined
      readonly encryptionKey?: string | undefined
    }
  ): Layer.Layer<GitHubConnectionStore> =>
    Layer.sync(GitHubConnectionStore, () =>
      GitHubConnectionStore.makeConvex({
        client: ConvexAdminClient.make(config),
        clientId: config.clientId,
        clientSecret: config.clientSecret,
        encryptionKey: config.encryptionKey,
        fetchImpl: config.fetchImpl
      })
    )

  static readonly layerFromEnv = Layer.unwrap(
    Effect.sync(() => {
      const cfg = parseGitHubEnvConfig()
      const convex = resolveConvexAdminEnv()
      if (convex !== null) {
        return GitHubConnectionStore.layerConvex({
          ...convex,
          ...cfg
        })
      }
      return Layer.succeed(GitHubConnectionStore, GitHubConnectionStore.makeMemory(cfg))
    })
  )
}
