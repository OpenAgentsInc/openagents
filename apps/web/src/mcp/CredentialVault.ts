import { randomBytes, randomUUID } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { Clock, Context, Data, Effect, Layer, Option, Redacted } from "effect"
import { loadMcpCredentialVaultEnvConfig } from "../server/ServerEnvConfig.ts"
import {
  ConvexAdminClient,
  resolveConvexAdminEnv,
  type ConvexAdminClientApi,
  type ConvexAdminClientConfig,
  type ConvexAdminError
} from "../server/ConvexAdminClient.ts"
import {
  buildVaultKeyRing as buildKeyRing,
  decryptVaultDocWithVersion as decryptDocWithVersion,
  decryptVaultJsonWithRing as decryptJsonWithRing,
  DEFAULT_KEY_VERSION,
  encryptVaultJson as encryptJson,
  parseFallbackSecrets,
  reencryptTokenOnActiveKeyIfNeeded,
  sha256Hex,
  type VaultKeyRing
} from "./CredentialVaultCrypto.ts"
import { canonicalizeResourceUri, type InsecureEndpointError } from "./OAuthPolicy.ts"

/**
 * Pure Effect encrypted, issuer-keyed MCP Credential Vault & Project Connector Registry.
 *
 * Security & MCP `2026-07-28` (`SEP-2352`) invariants:
 *  - OAuth tokens & DCR client registrations are strictly keyed by
 *    `(accountId, projectId, asIssuer, resourceUri)` so AS issuer migrations never
 *    replay stale-issuer tokens and tokens never leak across accounts, projects, or servers.
 *  - Every secret (access token, refresh token, static bearer token, client secret) is
 *    AES-256-GCM encrypted at rest with AAD bound to the exact composite key.
 *  - Public connector summaries NEVER expose plaintext tokens or ciphertexts.
 *  - Pending OAuth PKCE transactions are single-use and TTL-bounded (default 10m).
 */

export class VaultError extends Data.TaggedError("VaultError")<{
  readonly reason: "crypto" | "not_found" | "expired" | "invalid_input" | "persistence"
  readonly message: string
}> {}

export type ConnectorAuthMode = "oauth" | "bearer" | "none"
export type ConnectorProtocolPreference = "2026-07-28" | "auto"

export interface McpConnectorInput {
  readonly id?: string | undefined
  readonly name: string
  readonly url: string
  readonly enabled?: boolean | undefined
  readonly authMode?: ConnectorAuthMode | undefined
  readonly bearerToken?: string | undefined
  readonly clientId?: string | undefined
  readonly scopes?: ReadonlyArray<string> | undefined
  readonly protocolPreference?: ConnectorProtocolPreference | undefined
  readonly deferTools?: boolean | undefined
  readonly customHeaders?: Readonly<Record<string, string>> | undefined
  readonly roleToolAllowlist?: Readonly<Record<string, ReadonlyArray<string>>> | undefined
}

export interface McpConnectorRecord {
  readonly id: string
  readonly accountId: string
  readonly projectId: string
  readonly name: string
  readonly url: string
  readonly enabled: boolean
  readonly authMode: ConnectorAuthMode
  readonly encryptedBearerToken?: string | undefined
  readonly clientId?: string | undefined
  readonly scopes: ReadonlyArray<string>
  readonly protocolPreference: ConnectorProtocolPreference
  readonly deferTools: boolean
  readonly customHeaders: Readonly<Record<string, string>>
  readonly roleToolAllowlist?: Readonly<Record<string, ReadonlyArray<string>>> | undefined
  readonly lastIssuer?: string | undefined
  readonly createdAtMs: number
  readonly updatedAtMs: number
}

export interface McpConnectorPublicView {
  readonly id: string
  readonly projectId: string
  readonly name: string
  readonly url: string
  readonly enabled: boolean
  readonly authMode: ConnectorAuthMode
  readonly hasBearerToken: boolean
  readonly hasOAuthToken: boolean
  readonly oauthIssuer?: string | undefined
  readonly oauthScopes: ReadonlyArray<string>
  readonly oauthExpiresAtMs?: number | undefined
  readonly clientId?: string | undefined
  readonly scopes: ReadonlyArray<string>
  readonly protocolPreference: ConnectorProtocolPreference
  readonly deferTools: boolean
  readonly roleToolAllowlist?: Readonly<Record<string, ReadonlyArray<string>>> | undefined
  readonly createdAtMs: number
  readonly updatedAtMs: number
}

export interface CredentialKey {
  readonly accountId: string
  readonly projectId: string
  readonly asIssuer: string
  readonly resourceUri: string
}

export interface VaultedTokenRecord {
  readonly accessToken: string
  readonly refreshToken?: string | undefined
  readonly tokenType: string
  readonly scopes: ReadonlyArray<string>
  readonly expiresAtMs?: number | undefined
  readonly clientId?: string | undefined
  readonly updatedAtMs: number
}

export interface VaultedClientRegistration {
  readonly clientId: string
  readonly clientSecret?: string | undefined
  readonly registrationSource: "static" | "cimd" | "dcr"
  readonly redirectUri: string
  readonly registeredAtMs: number
}

export interface PendingOAuthTransaction {
  readonly state: string
  readonly accountId: string
  readonly projectId: string
  readonly connectorId: string
  readonly resourceUri: string
  readonly asIssuer: string
  readonly authorizationEndpoint: string
  readonly tokenEndpoint: string
  readonly clientId: string
  readonly clientSecret?: string | undefined
  readonly redirectUri: string
  readonly codeVerifier: string
  readonly requestedScopes: ReadonlyArray<string>
  readonly expectIssParam: boolean
  readonly returnTo: string
  readonly createdAtMs: number
  readonly expiresAtMs: number
}

interface EncryptedTokenEntry {
  readonly key: CredentialKey
  readonly ciphertext: string
  readonly scopes: ReadonlyArray<string>
  readonly expiresAtMs?: number | undefined
  readonly updatedAtMs: number
}

interface EncryptedClientEntry {
  readonly key: CredentialKey
  readonly ciphertext: string
  readonly registrationSource: "static" | "cimd" | "dcr"
  readonly registeredAtMs: number
}

interface PersistedMcpConnectorRecord extends Omit<McpConnectorRecord, "customHeaders"> {
  readonly customHeaders?: Readonly<Record<string, string>> | undefined
  readonly encryptedCustomHeaders?: string | undefined
}

interface PersistedVaultSnapshot {
  readonly version: 1
  readonly connectors: ReadonlyArray<PersistedMcpConnectorRecord>
  readonly tokens: ReadonlyArray<EncryptedTokenEntry>
  readonly clients: ReadonlyArray<EncryptedClientEntry>
}

export interface McpCredentialVaultApi {
  readonly mode: "convex" | "memory"
  readonly upsertConnector: (
    accountId: string,
    projectId: string,
    input: McpConnectorInput
  ) => Effect.Effect<McpConnectorPublicView, VaultError | InsecureEndpointError>
  readonly listConnectors: (
    accountId: string,
    projectId: string
  ) => Effect.Effect<ReadonlyArray<McpConnectorPublicView>, VaultError>
  readonly getConnector: (
    accountId: string,
    projectId: string,
    connectorId: string
  ) => Effect.Effect<McpConnectorRecord | null, VaultError>
  readonly getConnectorBearerToken: (
    connector: McpConnectorRecord
  ) => Effect.Effect<string | undefined, VaultError>
  readonly setConnectorLastIssuer: (
    accountId: string,
    projectId: string,
    connectorId: string,
    asIssuer: string
  ) => Effect.Effect<void, VaultError>
  readonly deleteConnector: (
    accountId: string,
    projectId: string,
    connectorId: string
  ) => Effect.Effect<boolean, VaultError>
  readonly putToken: (
    key: CredentialKey,
    record: Omit<VaultedTokenRecord, "updatedAtMs">
  ) => Effect.Effect<void, VaultError>
  readonly getToken: (
    key: CredentialKey
  ) => Effect.Effect<VaultedTokenRecord | null, VaultError>
  readonly deleteToken: (key: CredentialKey) => Effect.Effect<boolean, VaultError>
  readonly putClientRegistration: (
    key: CredentialKey,
    reg: Omit<VaultedClientRegistration, "registeredAtMs">
  ) => Effect.Effect<void, VaultError>
  readonly getClientRegistration: (
    key: CredentialKey
  ) => Effect.Effect<VaultedClientRegistration | null, VaultError>
  readonly putPendingAuth: (
    tx: Omit<PendingOAuthTransaction, "createdAtMs" | "expiresAtMs">,
    ttlMs?: number | undefined
  ) => Effect.Effect<PendingOAuthTransaction, VaultError>
  readonly consumePendingAuth: (
    state: string
  ) => Effect.Effect<PendingOAuthTransaction, VaultError>
}

const MIN_PENDING_TTL_MS = 10_000
const DEFAULT_PENDING_TTL_MS = 10 * 60_000
const MAX_PENDING_TTL_MS = 24 * 60 * 60 * 1000
const LOCAL_DEV_MCP_VAULT_SECRET = "oa-local-dev-mcp-vault-secret-not-for-prod"

const normalizePendingTtlMs = (ttlMs: number | undefined): number => {
  if (typeof ttlMs !== "number" || !Number.isFinite(ttlMs)) {
    return DEFAULT_PENDING_TTL_MS
  }
  return Math.min(MAX_PENDING_TTL_MS, Math.max(MIN_PENDING_TTL_MS, Math.floor(ttlMs)))
}

const sanitizeOptionalFiniteNumber = (value: number | undefined): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined

type McpCredentialKind = "oauth_token" | "client_registration" | "pkce_state" | "connector"

interface ConvexMcpCredentialDoc {
  readonly _id: string
  readonly lookupKey: string
  readonly kind: McpCredentialKind
  readonly accountId: string
  readonly projectId: string
  readonly connectorId: string
  readonly issuer: string
  readonly resourceUri: string
  readonly tokenEnc: string
  readonly keyVersion: string
  readonly expiresAtMs?: number | undefined
  readonly updatedMs: number
}

const normalizeScopePart = (value: string): string => value.trim()

const normalizeKeyPart = (value: string): string => value.trim().replace(/\/+$/, "")

const normalizeCredKeyParts = (key: CredentialKey) => ({
  accountId: normalizeScopePart(key.accountId),
  projectId: normalizeScopePart(key.projectId),
  issuer: normalizeKeyPart(key.asIssuer),
  issuerLower: normalizeKeyPart(key.asIssuer).toLowerCase(),
  resourceUri: normalizeKeyPart(key.resourceUri)
})

const makeCredStorageKey = (key: CredentialKey): string => {
  const norm = normalizeCredKeyParts(key)
  return JSON.stringify([norm.accountId, norm.projectId, norm.issuerLower, norm.resourceUri])
}

const makeConnectorStorageKey = (accountId: string, projectId: string, connectorId: string): string =>
  JSON.stringify([
    normalizeScopePart(accountId),
    normalizeScopePart(projectId),
    normalizeScopePart(connectorId)
  ])

const makeTokenLookupKey = (key: CredentialKey): string => {
  const norm = normalizeCredKeyParts(key)
  return JSON.stringify([
    "oauth_token",
    norm.accountId,
    norm.projectId,
    norm.issuerLower,
    norm.resourceUri
  ])
}

const makeClientLookupKey = (key: CredentialKey): string => {
  const norm = normalizeCredKeyParts(key)
  return JSON.stringify([
    "client_registration",
    norm.accountId,
    norm.projectId,
    norm.issuerLower,
    norm.resourceUri
  ])
}

const makePkceLookupKey = (state: string): string =>
  JSON.stringify(["pkce_state", sha256Hex(state)])

const makeConnectorLookupKey = (
  accountId: string,
  projectId: string,
  connectorId: string
): string =>
  JSON.stringify([
    "connector",
    normalizeScopePart(accountId),
    normalizeScopePart(projectId),
    normalizeScopePart(connectorId)
  ])

const makeConnectorAad = (accountId: string, projectId: string, connectorId: string): string =>
  JSON.stringify([
    "connector",
    normalizeScopePart(accountId),
    normalizeScopePart(projectId),
    normalizeScopePart(connectorId)
  ])

const makeBearerAad = (accountId: string, projectId: string, connectorId: string): string =>
  JSON.stringify([
    "bearer",
    normalizeScopePart(accountId),
    normalizeScopePart(projectId),
    normalizeScopePart(connectorId)
  ])

const makeCustomHeadersAad = (accountId: string, projectId: string, connectorId: string): string =>
  JSON.stringify([
    "custom_headers",
    normalizeScopePart(accountId),
    normalizeScopePart(projectId),
    normalizeScopePart(connectorId)
  ])

const makeTokenAad = (key: CredentialKey): string => {
  const norm = normalizeCredKeyParts(key)
  return JSON.stringify([
    "token",
    norm.accountId,
    norm.projectId,
    norm.issuerLower,
    norm.resourceUri
  ])
}

const makeClientAad = (key: CredentialKey): string => {
  const norm = normalizeCredKeyParts(key)
  return JSON.stringify([
    "client",
    norm.accountId,
    norm.projectId,
    norm.issuerLower,
    norm.resourceUri
  ])
}

const makePkceAad = (state: string): string => JSON.stringify(["pkce", state])

const ensureBearerTokenOnActiveKey = (
  keyRing: VaultKeyRing,
  accountId: string,
  projectId: string,
  connectorId: string,
  encryptedBearerToken: string
): Effect.Effect<string, VaultError> =>
  Effect.suspend(() => {
    try {
      return Effect.succeed(
        reencryptTokenOnActiveKeyIfNeeded(
          keyRing,
          makeBearerAad(accountId, projectId, connectorId),
          encryptedBearerToken
        )
      )
    } catch {
      return Effect.fail(
        new VaultError({
          reason: "crypto",
          message: "Failed to decrypt connector bearer token"
        })
      )
    }
  })

const mapConvexVaultError =
  (op: string) =>
  (err: ConvexAdminError): VaultError =>
    new VaultError({
      reason: "persistence",
      message: `Convex MCP vault ${op} failed (${err.status})`
    })

const slugifyConnectorId = (raw: string): string => {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
  return cleaned.length > 0 ? cleaned : randomUUID()
}

export interface McpCredentialVaultConfig {
  readonly secret: string
  readonly keyVersion?: string | undefined
  readonly fallbackSecrets?: Readonly<Record<string, string>> | undefined
  readonly persistPath?: string | undefined
  readonly missingProdSecret?: boolean | undefined
}

export interface McpCredentialVaultConvexConfig {
  readonly client: ConvexAdminClientApi
  readonly secret: string
  readonly keyVersion?: string | undefined
  readonly fallbackSecrets?: Readonly<Record<string, string>> | undefined
  readonly missingProdSecret?: boolean | undefined
}

export class McpCredentialVault extends Context.Service<
  McpCredentialVault,
  McpCredentialVaultApi
>()("openagents/mcp/CredentialVault") {
  static readonly make = (config: McpCredentialVaultConfig): McpCredentialVaultApi => {
    const keyRing = buildKeyRing(config.secret, config.keyVersion, config.fallbackSecrets)
    const connectors = new Map<string, McpConnectorRecord>()
    const tokens = new Map<string, EncryptedTokenEntry>()
    const clients = new Map<string, EncryptedClientEntry>()
    const pendingAuth = new Map<string, PendingOAuthTransaction>()

    const assertCryptoSecret = (): Effect.Effect<void, VaultError> =>
      config.missingProdSecret === true
        ? Effect.fail(
            new VaultError({
              reason: "crypto",
              message: "OA_MCP_VAULT_SECRET or OA_SESSION_SECRET must be configured in production"
            })
          )
        : Effect.void

    const persistPath = config.persistPath?.trim() || undefined

    // Hydrate persisted encrypted snapshot if configured
    if (persistPath && fs.existsSync(persistPath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(persistPath, "utf8")) as Partial<PersistedVaultSnapshot>
        if (raw.version === 1) {
          for (const persisted of raw.connectors ?? []) {
            const { encryptedCustomHeaders, customHeaders: legacyHeaders, ...rest } = persisted
            let resolvedHeaders: Readonly<Record<string, string>> = {}
            if (typeof encryptedCustomHeaders === "string" && encryptedCustomHeaders.length > 0) {
              try {
                const dec = decryptJsonWithRing<unknown>(
                  keyRing,
                  makeCustomHeadersAad(persisted.accountId, persisted.projectId, persisted.id),
                  encryptedCustomHeaders
                )
                if (dec !== null && typeof dec === "object" && !Array.isArray(dec)) {
                  const clean: Record<string, string> = {}
                  for (const [k, v] of Object.entries(dec as Record<string, unknown>)) {
                    if (typeof v === "string") clean[k] = v
                  }
                  resolvedHeaders = clean
                } else {
                  continue
                }
              } catch {
                // Skip connector whose encrypted custom headers cannot be authenticated with this key ring
                continue
              }
            } else if (
              legacyHeaders !== undefined &&
              typeof legacyHeaders === "object" &&
              legacyHeaders !== null &&
              !Array.isArray(legacyHeaders)
            ) {
              // Backward-compatible read for legacy disk snapshots containing plaintext customHeaders
              resolvedHeaders = legacyHeaders
            }
            const hydrated: McpConnectorRecord = {
              ...rest,
              customHeaders: resolvedHeaders
            }
            connectors.set(
              makeConnectorStorageKey(hydrated.accountId, hydrated.projectId, hydrated.id),
              hydrated
            )
          }
          for (const t of raw.tokens ?? []) {
            tokens.set(makeCredStorageKey(t.key), t)
          }
          for (const cl of raw.clients ?? []) {
            clients.set(makeCredStorageKey(cl.key), cl)
          }
        }
      } catch {
        // Ignore corrupted/empty vault file on startup
      }
    }

    const flushToDisk = () => {
      if (!persistPath) return
      try {
        const dir = path.dirname(persistPath)
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
        const persistedConnectors: Array<PersistedMcpConnectorRecord> = []
        for (const c of connectors.values()) {
          const { customHeaders, ...rest } = c
          const hasCustomHeaders = Object.keys(customHeaders).length > 0
          persistedConnectors.push({
            ...rest,
            ...(hasCustomHeaders
              ? {
                  encryptedCustomHeaders: encryptJson(
                    keyRing,
                    makeCustomHeadersAad(c.accountId, c.projectId, c.id),
                    customHeaders
                  )
                }
              : {})
          })
        }
        const snapshot: PersistedVaultSnapshot = {
          version: 1,
          connectors: persistedConnectors,
          tokens: Array.from(tokens.values()),
          clients: Array.from(clients.values())
        }
        const tmp = `${persistPath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`
        fs.writeFileSync(tmp, JSON.stringify(snapshot, null, 2), { mode: 0o600 })
        fs.renameSync(tmp, persistPath)
      } catch {
        // Best-effort persistence
      }
    }

    const findLatestTokenForConnector = (c: McpConnectorRecord): EncryptedTokenEntry | undefined => {
      if (c.lastIssuer) {
        const exact = tokens.get(
          makeCredStorageKey({
            accountId: c.accountId,
            projectId: c.projectId,
            asIssuer: c.lastIssuer,
            resourceUri: c.url
          })
        )
        if (exact) return exact
      }
      let latest: EncryptedTokenEntry | undefined
      for (const entry of tokens.values()) {
        if (
          entry.key.accountId === c.accountId &&
          entry.key.projectId === c.projectId &&
          normalizeKeyPart(entry.key.resourceUri) === normalizeKeyPart(c.url)
        ) {
          if (!latest || entry.updatedAtMs > latest.updatedAtMs) {
            latest = entry
          }
        }
      }
      return latest
    }

    const toPublicView = (c: McpConnectorRecord): McpConnectorPublicView => {
      const tok = findLatestTokenForConnector(c)
      return {
        id: c.id,
        projectId: c.projectId,
        name: c.name,
        url: c.url,
        enabled: c.enabled,
        authMode: c.authMode,
        hasBearerToken: Boolean(c.encryptedBearerToken),
        hasOAuthToken: Boolean(tok),
        ...(tok ? { oauthIssuer: tok.key.asIssuer } : c.lastIssuer ? { oauthIssuer: c.lastIssuer } : {}),
        oauthScopes: tok ? [...tok.scopes] : [],
        ...(tok?.expiresAtMs !== undefined ? { oauthExpiresAtMs: tok.expiresAtMs } : {}),
        ...(c.clientId !== undefined ? { clientId: c.clientId } : {}),
        scopes: [...c.scopes],
        protocolPreference: c.protocolPreference,
        deferTools: c.deferTools,
        ...(c.roleToolAllowlist ? { roleToolAllowlist: c.roleToolAllowlist } : {}),
        createdAtMs: c.createdAtMs,
        updatedAtMs: c.updatedAtMs
      }
    }

    const pruneExpiredPending = (nowMs: number) => {
      for (const [state, tx] of pendingAuth) {
        if (!Number.isFinite(tx.expiresAtMs) || nowMs >= tx.expiresAtMs) pendingAuth.delete(state)
      }
    }

    return McpCredentialVault.of({
      mode: "memory",
      upsertConnector: (accountId, projectId, input) =>
        Effect.gen(function*() {
          const name = input.name.trim()
          if (name.length === 0) {
            return yield* Effect.fail(
              new VaultError({ reason: "invalid_input", message: "Connector name is required" })
            )
          }
          const canonicalUrl = yield* canonicalizeResourceUri(input.url)
          yield* assertCryptoSecret()
          const nowMs = yield* Clock.currentTimeMillis
          const normAccountId = normalizeScopePart(accountId)
          const normProjectId = normalizeScopePart(projectId)
          const id = input.id && input.id.trim().length > 0
            ? slugifyConnectorId(input.id)
            : randomUUID()
          const storageKey = makeConnectorStorageKey(normAccountId, normProjectId, id)
          const existing = connectors.get(storageKey)

          const authMode: ConnectorAuthMode =
            input.authMode ?? existing?.authMode ?? (input.bearerToken ? "bearer" : "oauth")

          let encryptedBearerToken = existing?.encryptedBearerToken
          if (input.bearerToken !== undefined) {
            const trimmedTok = input.bearerToken.trim()
            if (trimmedTok.length === 0) {
              encryptedBearerToken = undefined
            } else {
              const aad = makeBearerAad(normAccountId, normProjectId, id)
              try {
                encryptedBearerToken = encryptJson(keyRing, aad, { bearerToken: trimmedTok })
              } catch {
                return yield* Effect.fail(
                  new VaultError({
                    reason: "crypto",
                    message: "Failed to encrypt connector bearer token"
                  })
                )
              }
            }
          } else if (encryptedBearerToken !== undefined) {
            encryptedBearerToken = yield* ensureBearerTokenOnActiveKey(
              keyRing,
              normAccountId,
              normProjectId,
              id,
              encryptedBearerToken
            )
          }

          const record: McpConnectorRecord = {
            id,
            accountId: normAccountId,
            projectId: normProjectId,
            name,
            url: canonicalUrl,
            enabled: input.enabled ?? existing?.enabled ?? true,
            authMode,
            ...(encryptedBearerToken !== undefined ? { encryptedBearerToken } : {}),
            ...(input.clientId !== undefined
              ? { clientId: input.clientId.trim() || undefined }
              : existing?.clientId !== undefined
                ? { clientId: existing.clientId }
                : {}),
            scopes: input.scopes ? [...input.scopes] : existing?.scopes ?? [],
            protocolPreference: input.protocolPreference ?? existing?.protocolPreference ?? "2026-07-28",
            deferTools: input.deferTools ?? existing?.deferTools ?? false,
            customHeaders: input.customHeaders ?? existing?.customHeaders ?? {},
            ...(input.roleToolAllowlist !== undefined
              ? { roleToolAllowlist: input.roleToolAllowlist }
              : existing?.roleToolAllowlist !== undefined
                ? { roleToolAllowlist: existing.roleToolAllowlist }
                : {}),
            ...(existing?.lastIssuer !== undefined ? { lastIssuer: existing.lastIssuer } : {}),
            createdAtMs: existing?.createdAtMs ?? nowMs,
            updatedAtMs: nowMs
          }

          connectors.set(storageKey, record)
          flushToDisk()
          return toPublicView(record)
        }),

      listConnectors: (accountId, projectId) =>
        Effect.sync(() => {
          const normAccountId = normalizeScopePart(accountId)
          const normProjectId = normalizeScopePart(projectId)
          const out: Array<McpConnectorPublicView> = []
          for (const c of connectors.values()) {
            if (
              normalizeScopePart(c.accountId) === normAccountId &&
              normalizeScopePart(c.projectId) === normProjectId
            ) {
              out.push(toPublicView(c))
            }
          }
          return out.sort((a, b) => a.name.localeCompare(b.name))
        }),

      getConnector: (accountId, projectId, connectorId) =>
        Effect.sync(
          () => connectors.get(makeConnectorStorageKey(accountId, projectId, connectorId)) ?? null
        ),

      getConnectorBearerToken: (connector) =>
        Effect.gen(function*() {
          if (!connector.encryptedBearerToken) return undefined
          yield* assertCryptoSecret()
          try {
            const aad = makeBearerAad(connector.accountId, connector.projectId, connector.id)
            const dec = decryptJsonWithRing<{ readonly bearerToken: string }>(
              keyRing,
              aad,
              connector.encryptedBearerToken
            )
            return dec.bearerToken
          } catch {
            return yield* Effect.fail(
              new VaultError({
                reason: "crypto",
                message: "Failed to decrypt connector bearer token"
              })
            )
          }
        }),

      setConnectorLastIssuer: (accountId, projectId, connectorId, asIssuer) =>
        Effect.gen(function*() {
          const nowMs = yield* Clock.currentTimeMillis
          const normAccountId = normalizeScopePart(accountId)
          const normProjectId = normalizeScopePart(projectId)
          const normConnectorId = normalizeScopePart(connectorId)
          const storageKey = makeConnectorStorageKey(normAccountId, normProjectId, normConnectorId)
          const existing = connectors.get(storageKey)
          if (!existing) return
          const rotatedBearerToken =
            existing.encryptedBearerToken !== undefined
              ? yield* ensureBearerTokenOnActiveKey(
                  keyRing,
                  normAccountId,
                  normProjectId,
                  normConnectorId,
                  existing.encryptedBearerToken
                )
              : undefined
          connectors.set(storageKey, {
            ...existing,
            ...(rotatedBearerToken !== undefined ? { encryptedBearerToken: rotatedBearerToken } : {}),
            lastIssuer: normalizeKeyPart(asIssuer),
            updatedAtMs: nowMs
          })
          flushToDisk()
        }),

      deleteConnector: (accountId, projectId, connectorId) =>
        Effect.sync(() => {
          const normAccountId = normalizeScopePart(accountId)
          const normProjectId = normalizeScopePart(projectId)
          const normConnectorId = normalizeScopePart(connectorId)
          const storageKey = makeConnectorStorageKey(normAccountId, normProjectId, normConnectorId)
          const existing = connectors.get(storageKey)
          if (!existing) return false
          connectors.delete(storageKey)
          // Purge all issuer-keyed tokens and client registrations belonging to this connector's resourceUri
          const normResource = normalizeKeyPart(existing.url)
          for (const [k, entry] of tokens) {
            if (
              normalizeScopePart(entry.key.accountId) === normAccountId &&
              normalizeScopePart(entry.key.projectId) === normProjectId &&
              normalizeKeyPart(entry.key.resourceUri) === normResource
            ) {
              tokens.delete(k)
            }
          }
          for (const [k, entry] of clients) {
            if (
              normalizeScopePart(entry.key.accountId) === normAccountId &&
              normalizeScopePart(entry.key.projectId) === normProjectId &&
              normalizeKeyPart(entry.key.resourceUri) === normResource
            ) {
              clients.delete(k)
            }
          }
          flushToDisk()
          return true
        }),

      putToken: (key, record) =>
        Effect.gen(function*() {
          yield* assertCryptoSecret()
          const nowMs = yield* Clock.currentTimeMillis
          const storageKey = makeCredStorageKey(key)
          const validExpiresAtMs = sanitizeOptionalFiniteNumber(record.expiresAtMs)
          const { expiresAtMs: _ignoredExpiresAtMs, ...restRecord } = record
          const payload: VaultedTokenRecord = {
            ...restRecord,
            ...(validExpiresAtMs !== undefined ? { expiresAtMs: validExpiresAtMs } : {}),
            updatedAtMs: nowMs
          }
          let ciphertext: string
          try {
            ciphertext = encryptJson(keyRing, makeTokenAad(key), payload)
          } catch {
            return yield* Effect.fail(
              new VaultError({
                reason: "crypto",
                message: "Failed to encrypt MCP OAuth token"
              })
            )
          }
          tokens.set(storageKey, {
            key: {
              accountId: normalizeScopePart(key.accountId),
              projectId: normalizeScopePart(key.projectId),
              asIssuer: normalizeKeyPart(key.asIssuer),
              resourceUri: normalizeKeyPart(key.resourceUri)
            },
            ciphertext,
            scopes: [...record.scopes],
            ...(validExpiresAtMs !== undefined ? { expiresAtMs: validExpiresAtMs } : {}),
            updatedAtMs: nowMs
          })
          flushToDisk()
        }),

      getToken: (key) =>
        Effect.gen(function*() {
          yield* assertCryptoSecret()
          const storageKey = makeCredStorageKey(key)
          const entry = tokens.get(storageKey)
          if (!entry) return null
          try {
            const dec = decryptJsonWithRing<VaultedTokenRecord>(
              keyRing,
              makeTokenAad(key),
              entry.ciphertext
            )
            return dec
          } catch {
            return yield* Effect.fail(
              new VaultError({
                reason: "crypto",
                message: "Failed to decrypt MCP OAuth token"
              })
            )
          }
        }),

      deleteToken: (key) =>
        Effect.sync(() => {
          const removed = tokens.delete(makeCredStorageKey(key))
          if (removed) flushToDisk()
          return removed
        }),

      putClientRegistration: (key, reg) =>
        Effect.gen(function*() {
          yield* assertCryptoSecret()
          const nowMs = yield* Clock.currentTimeMillis
          const storageKey = makeCredStorageKey(key)
          const full: VaultedClientRegistration = {
            ...reg,
            registeredAtMs: nowMs
          }
          let ciphertext: string
          try {
            ciphertext = encryptJson(keyRing, makeClientAad(key), full)
          } catch {
            return yield* Effect.fail(
              new VaultError({
                reason: "crypto",
                message: "Failed to encrypt MCP client registration"
              })
            )
          }
          clients.set(storageKey, {
            key: {
              accountId: normalizeScopePart(key.accountId),
              projectId: normalizeScopePart(key.projectId),
              asIssuer: normalizeKeyPart(key.asIssuer),
              resourceUri: normalizeKeyPart(key.resourceUri)
            },
            ciphertext,
            registrationSource: reg.registrationSource,
            registeredAtMs: nowMs
          })
          flushToDisk()
        }),

      getClientRegistration: (key) =>
        Effect.gen(function*() {
          yield* assertCryptoSecret()
          const storageKey = makeCredStorageKey(key)
          const entry = clients.get(storageKey)
          if (!entry) return null
          try {
            const dec = decryptJsonWithRing<VaultedClientRegistration>(
              keyRing,
              makeClientAad(key),
              entry.ciphertext
            )
            return dec
          } catch {
            return yield* Effect.fail(
              new VaultError({
                reason: "crypto",
                message: "Failed to decrypt MCP client registration"
              })
            )
          }
        }),

      putPendingAuth: (tx, ttlMs) =>
        Effect.gen(function*() {
          const nowMs = yield* Clock.currentTimeMillis
          pruneExpiredPending(nowMs)
          const full: PendingOAuthTransaction = {
            ...tx,
            createdAtMs: nowMs,
            expiresAtMs: nowMs + normalizePendingTtlMs(ttlMs)
          }
          pendingAuth.set(tx.state, full)
          return full
        }),

      consumePendingAuth: (state) =>
        Effect.gen(function*() {
          const nowMs = yield* Clock.currentTimeMillis
          pruneExpiredPending(nowMs)
          const tx = pendingAuth.get(state)
          if (!tx) {
            return yield* Effect.fail(
              new VaultError({
                reason: "not_found",
                message: "Unknown or already-consumed OAuth state parameter"
              })
            )
          }
          pendingAuth.delete(state)
          if (!Number.isFinite(tx.expiresAtMs) || nowMs >= tx.expiresAtMs) {
            return yield* Effect.fail(
              new VaultError({
                reason: "expired",
                message: "OAuth authorization transaction has expired"
              })
            )
          }
          return tx
        })
    })
  }

  static readonly makeConvex = (config: McpCredentialVaultConvexConfig): McpCredentialVaultApi => {
    const keyRing = buildKeyRing(config.secret, config.keyVersion, config.fallbackSecrets)
    const { client } = config

    const assertCryptoSecret = (): Effect.Effect<void, VaultError> =>
      config.missingProdSecret === true
        ? Effect.fail(
            new VaultError({
              reason: "crypto",
              message: "OA_MCP_VAULT_SECRET or OA_SESSION_SECRET must be configured in production"
            })
          )
        : Effect.void

    const encryptValue = (
      aad: string,
      value: unknown,
      label: string
    ): Effect.Effect<string, VaultError> =>
      Effect.suspend(() => {
        try {
          return Effect.succeed(encryptJson(keyRing, aad, value))
        } catch {
          return Effect.fail(
            new VaultError({
              reason: "crypto",
              message: `Failed to encrypt ${label}`
            })
          )
        }
      })

    const decryptDoc = <T>(
      doc: ConvexMcpCredentialDoc,
      aad: string,
      label: string
    ): Effect.Effect<T, VaultError> =>
      Effect.suspend(() => {
        try {
          return Effect.succeed(
            decryptDocWithVersion<T>(keyRing, doc.keyVersion, aad, doc.tokenEnc)
          )
        } catch (err) {
          const unsupported =
            err instanceof Error && err.message === "Unsupported vault key version"
          return Effect.fail(
            new VaultError({
              reason: "crypto",
              message: unsupported
                ? "Unsupported vault key version"
                : `Failed to decrypt ${label}`
            })
          )
        }
      })

    const decryptConnectorDoc = (
      doc: ConvexMcpCredentialDoc,
      expected: {
        readonly accountId: string
        readonly projectId: string
        readonly connectorId: string
      }
    ): Effect.Effect<McpConnectorRecord, VaultError> => {
      const expectedAccountId = normalizeScopePart(expected.accountId)
      const expectedProjectId = normalizeScopePart(expected.projectId)
      const expectedConnectorId = normalizeScopePart(expected.connectorId)
      const expectedLookupKey = makeConnectorLookupKey(
        expectedAccountId,
        expectedProjectId,
        expectedConnectorId
      )
      if (
        doc.kind !== "connector" ||
        doc.lookupKey !== expectedLookupKey ||
        doc.accountId !== expectedAccountId ||
        doc.projectId !== expectedProjectId ||
        doc.connectorId !== expectedConnectorId
      ) {
        return Effect.fail(
          new VaultError({
            reason: "crypto",
            message: "Failed to decrypt MCP connector"
          })
        )
      }
      return decryptDoc<McpConnectorRecord>(
        doc,
        makeConnectorAad(expectedAccountId, expectedProjectId, expectedConnectorId),
        "MCP connector"
      ).pipe(
        Effect.flatMap((record) =>
          normalizeScopePart(record.accountId) === expectedAccountId &&
          normalizeScopePart(record.projectId) === expectedProjectId &&
          normalizeScopePart(record.id) === expectedConnectorId
            ? Effect.succeed(record)
            : Effect.fail(
                new VaultError({
                  reason: "crypto",
                  message: "Failed to decrypt MCP connector"
                })
              )
        )
      )
    }

    const decryptTokenDoc = (
      doc: ConvexMcpCredentialDoc,
      expected: CredentialKey
    ): Effect.Effect<VaultedTokenRecord, VaultError> => {
      const norm = normalizeCredKeyParts(expected)
      const expectedLookupKey = makeTokenLookupKey(expected)
      if (
        doc.kind !== "oauth_token" ||
        doc.lookupKey !== expectedLookupKey ||
        doc.accountId !== norm.accountId ||
        doc.projectId !== norm.projectId ||
        normalizeKeyPart(doc.issuer).toLowerCase() !== norm.issuerLower ||
        normalizeKeyPart(doc.resourceUri) !== norm.resourceUri
      ) {
        return Effect.fail(
          new VaultError({
            reason: "crypto",
            message: "Failed to decrypt MCP OAuth token"
          })
        )
      }
      return decryptDoc<VaultedTokenRecord>(doc, makeTokenAad(expected), "MCP OAuth token")
    }

    const decryptClientDoc = (
      doc: ConvexMcpCredentialDoc,
      expected: CredentialKey
    ): Effect.Effect<VaultedClientRegistration, VaultError> => {
      const norm = normalizeCredKeyParts(expected)
      const expectedLookupKey = makeClientLookupKey(expected)
      if (
        doc.kind !== "client_registration" ||
        doc.lookupKey !== expectedLookupKey ||
        doc.accountId !== norm.accountId ||
        doc.projectId !== norm.projectId ||
        normalizeKeyPart(doc.issuer).toLowerCase() !== norm.issuerLower ||
        normalizeKeyPart(doc.resourceUri) !== norm.resourceUri
      ) {
        return Effect.fail(
          new VaultError({
            reason: "crypto",
            message: "Failed to decrypt MCP client registration"
          })
        )
      }
      return decryptDoc<VaultedClientRegistration>(
        doc,
        makeClientAad(expected),
        "MCP client registration"
      )
    }

    const decryptPendingAuthDoc = (
      doc: ConvexMcpCredentialDoc,
      expectedState: string
    ): Effect.Effect<PendingOAuthTransaction, VaultError> => {
      const expectedLookupKey = makePkceLookupKey(expectedState)
      if (doc.kind !== "pkce_state" || doc.lookupKey !== expectedLookupKey) {
        return Effect.fail(
          new VaultError({
            reason: "crypto",
            message: "Failed to decrypt pending OAuth transaction"
          })
        )
      }
      return decryptDoc<PendingOAuthTransaction>(
        doc,
        makePkceAad(expectedState),
        "pending OAuth transaction"
      ).pipe(
        Effect.flatMap((tx) =>
          tx.state === expectedState &&
          normalizeScopePart(tx.accountId) === doc.accountId &&
          normalizeScopePart(tx.projectId) === doc.projectId &&
          normalizeScopePart(tx.connectorId) === doc.connectorId
            ? Effect.succeed(tx)
            : Effect.fail(
                new VaultError({
                  reason: "crypto",
                  message: "Failed to decrypt pending OAuth transaction"
                })
              )
        )
      )
    }

    const findLatestTokenDocForConnector = (
      c: McpConnectorRecord,
      tokenDocs: ReadonlyArray<ConvexMcpCredentialDoc>
    ): ConvexMcpCredentialDoc | undefined => {
      const normUrl = normalizeKeyPart(c.url)
      if (c.lastIssuer) {
        const normIssuerLower = normalizeKeyPart(c.lastIssuer).toLowerCase()
        const exact = tokenDocs.find(
          (doc) =>
            doc.kind === "oauth_token" &&
            doc.accountId === c.accountId &&
            doc.projectId === c.projectId &&
            normalizeKeyPart(doc.resourceUri) === normUrl &&
            normalizeKeyPart(doc.issuer).toLowerCase() === normIssuerLower
        )
        if (exact) return exact
      }
      let latest: ConvexMcpCredentialDoc | undefined
      for (const doc of tokenDocs) {
        if (
          doc.kind === "oauth_token" &&
          doc.accountId === c.accountId &&
          doc.projectId === c.projectId &&
          normalizeKeyPart(doc.resourceUri) === normUrl
        ) {
          if (!latest || doc.updatedMs > latest.updatedMs) {
            latest = doc
          }
        }
      }
      return latest
    }

    const toPublicViewFromDocs = (
      c: McpConnectorRecord,
      tokenDocs: ReadonlyArray<ConvexMcpCredentialDoc>
    ): Effect.Effect<McpConnectorPublicView, VaultError> =>
      Effect.gen(function*() {
        const tokDoc = findLatestTokenDocForConnector(c, tokenDocs)
        const tok = tokDoc
          ? yield* decryptTokenDoc(tokDoc, {
              accountId: c.accountId,
              projectId: c.projectId,
              asIssuer: tokDoc.issuer,
              resourceUri: c.url
            })
          : null
        return {
          id: c.id,
          projectId: c.projectId,
          name: c.name,
          url: c.url,
          enabled: c.enabled,
          authMode: c.authMode,
          hasBearerToken: Boolean(c.encryptedBearerToken),
          hasOAuthToken: Boolean(tokDoc),
          ...(tokDoc
            ? { oauthIssuer: tokDoc.issuer }
            : c.lastIssuer
              ? { oauthIssuer: c.lastIssuer }
              : {}),
          oauthScopes: tok ? [...tok.scopes] : [],
          ...(tok?.expiresAtMs !== undefined ? { oauthExpiresAtMs: tok.expiresAtMs } : {}),
          ...(c.clientId !== undefined ? { clientId: c.clientId } : {}),
          scopes: [...c.scopes],
          protocolPreference: c.protocolPreference,
          deferTools: c.deferTools,
          ...(c.roleToolAllowlist ? { roleToolAllowlist: c.roleToolAllowlist } : {}),
          createdAtMs: c.createdAtMs,
          updatedAtMs: c.updatedAtMs
        }
      })

    return McpCredentialVault.of({
      mode: "convex",

      upsertConnector: (accountId, projectId, input) =>
        Effect.gen(function*() {
          const name = input.name.trim()
          if (name.length === 0) {
            return yield* Effect.fail(
              new VaultError({ reason: "invalid_input", message: "Connector name is required" })
            )
          }
          const canonicalUrl = yield* canonicalizeResourceUri(input.url)
          yield* assertCryptoSecret()
          const nowMs = yield* Clock.currentTimeMillis
          const normAccountId = normalizeScopePart(accountId)
          const normProjectId = normalizeScopePart(projectId)
          const hasExplicitId = Boolean(input.id && input.id.trim().length > 0)
          const id = hasExplicitId ? slugifyConnectorId(input.id!) : randomUUID()
          const lookupKey = makeConnectorLookupKey(normAccountId, normProjectId, id)

          let existing: McpConnectorRecord | null = null
          if (hasExplicitId) {
            const existingDoc = yield* client
              .query<ConvexMcpCredentialDoc | null>("mcpCredentials:getCredentialInternal", {
                lookupKey
              })
              .pipe(Effect.mapError(mapConvexVaultError("getConnector")))
            if (existingDoc !== null) {
              existing = yield* decryptConnectorDoc(existingDoc, {
                accountId: normAccountId,
                projectId: normProjectId,
                connectorId: id
              })
            }
          }

          const authMode: ConnectorAuthMode =
            input.authMode ?? existing?.authMode ?? (input.bearerToken ? "bearer" : "oauth")

          let encryptedBearerToken = existing?.encryptedBearerToken
          if (input.bearerToken !== undefined) {
            const trimmedTok = input.bearerToken.trim()
            if (trimmedTok.length === 0) {
              encryptedBearerToken = undefined
            } else {
              const aad = makeBearerAad(normAccountId, normProjectId, id)
              encryptedBearerToken = yield* encryptValue(
                aad,
                { bearerToken: trimmedTok },
                "connector bearer token"
              )
            }
          } else if (encryptedBearerToken !== undefined) {
            encryptedBearerToken = yield* ensureBearerTokenOnActiveKey(
              keyRing,
              normAccountId,
              normProjectId,
              id,
              encryptedBearerToken
            )
          }

          const record: McpConnectorRecord = {
            id,
            accountId: normAccountId,
            projectId: normProjectId,
            name,
            url: canonicalUrl,
            enabled: input.enabled ?? existing?.enabled ?? true,
            authMode,
            ...(encryptedBearerToken !== undefined ? { encryptedBearerToken } : {}),
            ...(input.clientId !== undefined
              ? { clientId: input.clientId.trim() || undefined }
              : existing?.clientId !== undefined
                ? { clientId: existing.clientId }
                : {}),
            scopes: input.scopes ? [...input.scopes] : existing?.scopes ?? [],
            protocolPreference:
              input.protocolPreference ?? existing?.protocolPreference ?? "2026-07-28",
            deferTools: input.deferTools ?? existing?.deferTools ?? false,
            customHeaders: input.customHeaders ?? existing?.customHeaders ?? {},
            ...(input.roleToolAllowlist !== undefined
              ? { roleToolAllowlist: input.roleToolAllowlist }
              : existing?.roleToolAllowlist !== undefined
                ? { roleToolAllowlist: existing.roleToolAllowlist }
                : {}),
            ...(existing?.lastIssuer !== undefined ? { lastIssuer: existing.lastIssuer } : {}),
            createdAtMs: existing?.createdAtMs ?? nowMs,
            updatedAtMs: nowMs
          }

          const tokenEnc = yield* encryptValue(
            makeConnectorAad(normAccountId, normProjectId, id),
            record,
            "MCP connector"
          )

          yield* client
            .mutation("mcpCredentials:upsertCredentialInternal", {
              lookupKey,
              kind: "connector",
              accountId: normAccountId,
              projectId: normProjectId,
              connectorId: id,
              issuer: record.lastIssuer ? normalizeKeyPart(record.lastIssuer) : "",
              resourceUri: canonicalUrl,
              tokenEnc,
              keyVersion: keyRing.activeVersion,
              updatedMs: nowMs
            })
            .pipe(Effect.mapError(mapConvexVaultError("upsertConnector")))

          const tokenDocs = yield* client
            .query<ReadonlyArray<ConvexMcpCredentialDoc>>(
              "mcpCredentials:listTokensByResourceInternal",
              {
                accountId: normAccountId,
                projectId: normProjectId,
                resourceUri: canonicalUrl
              }
            )
            .pipe(Effect.mapError(mapConvexVaultError("listTokensByResource")))

          return yield* toPublicViewFromDocs(record, tokenDocs)
        }),

      listConnectors: (accountId, projectId) =>
        Effect.gen(function*() {
          yield* assertCryptoSecret()
          const normAccountId = normalizeScopePart(accountId)
          const normProjectId = normalizeScopePart(projectId)
          const res = yield* client
            .query<{
              readonly connectors: ReadonlyArray<ConvexMcpCredentialDoc>
              readonly tokens: ReadonlyArray<ConvexMcpCredentialDoc>
            }>("mcpCredentials:listProjectConnectorsAndTokensInternal", {
              accountId: normAccountId,
              projectId: normProjectId
            })
            .pipe(Effect.mapError(mapConvexVaultError("listConnectors")))

          const out: Array<McpConnectorPublicView> = []
          for (const doc of res.connectors) {
            const normConnectorId = normalizeScopePart(doc.connectorId)
            if (normConnectorId.length === 0) {
              return yield* Effect.fail(
                new VaultError({
                  reason: "crypto",
                  message: "Failed to decrypt MCP connector"
                })
              )
            }
            const record = yield* decryptConnectorDoc(doc, {
              accountId: normAccountId,
              projectId: normProjectId,
              connectorId: normConnectorId
            })
            out.push(yield* toPublicViewFromDocs(record, res.tokens))
          }
          return out.sort((a, b) => a.name.localeCompare(b.name))
        }),

      getConnector: (accountId, projectId, connectorId) =>
        Effect.gen(function*() {
          yield* assertCryptoSecret()
          const normAccountId = normalizeScopePart(accountId)
          const normProjectId = normalizeScopePart(projectId)
          const normConnectorId = normalizeScopePart(connectorId)
          const doc = yield* client
            .query<ConvexMcpCredentialDoc | null>("mcpCredentials:getCredentialInternal", {
              lookupKey: makeConnectorLookupKey(normAccountId, normProjectId, normConnectorId)
            })
            .pipe(Effect.mapError(mapConvexVaultError("getConnector")))
          if (!doc) return null
          return yield* decryptConnectorDoc(doc, {
            accountId: normAccountId,
            projectId: normProjectId,
            connectorId: normConnectorId
          })
        }),

      getConnectorBearerToken: (connector) =>
        Effect.gen(function*() {
          if (!connector.encryptedBearerToken) return undefined
          yield* assertCryptoSecret()
          try {
            const aad = makeBearerAad(connector.accountId, connector.projectId, connector.id)
            const dec = decryptJsonWithRing<{ readonly bearerToken: string }>(
              keyRing,
              aad,
              connector.encryptedBearerToken
            )
            return dec.bearerToken
          } catch {
            return yield* Effect.fail(
              new VaultError({
                reason: "crypto",
                message: "Failed to decrypt connector bearer token"
              })
            )
          }
        }),

      setConnectorLastIssuer: (accountId, projectId, connectorId, asIssuer) =>
        Effect.gen(function*() {
          yield* assertCryptoSecret()
          const nowMs = yield* Clock.currentTimeMillis
          const normAccountId = normalizeScopePart(accountId)
          const normProjectId = normalizeScopePart(projectId)
          const normConnectorId = normalizeScopePart(connectorId)
          const lookupKey = makeConnectorLookupKey(normAccountId, normProjectId, normConnectorId)
          const doc = yield* client
            .query<ConvexMcpCredentialDoc | null>("mcpCredentials:getCredentialInternal", {
              lookupKey
            })
            .pipe(Effect.mapError(mapConvexVaultError("getConnector")))
          if (!doc) return
          const existing = yield* decryptConnectorDoc(doc, {
            accountId: normAccountId,
            projectId: normProjectId,
            connectorId: normConnectorId
          })
          const rotatedBearerToken =
            existing.encryptedBearerToken !== undefined
              ? yield* ensureBearerTokenOnActiveKey(
                  keyRing,
                  normAccountId,
                  normProjectId,
                  normConnectorId,
                  existing.encryptedBearerToken
                )
              : undefined
          const cleanIssuer = normalizeKeyPart(asIssuer)
          const updated: McpConnectorRecord = {
            ...existing,
            ...(rotatedBearerToken !== undefined ? { encryptedBearerToken: rotatedBearerToken } : {}),
            lastIssuer: cleanIssuer,
            updatedAtMs: nowMs
          }
          const tokenEnc = yield* encryptValue(
            makeConnectorAad(normAccountId, normProjectId, normConnectorId),
            updated,
            "MCP connector"
          )
          yield* client
            .mutation("mcpCredentials:upsertCredentialInternal", {
              lookupKey,
              kind: "connector",
              accountId: normAccountId,
              projectId: normProjectId,
              connectorId: normConnectorId,
              issuer: cleanIssuer,
              resourceUri: normalizeKeyPart(updated.url),
              tokenEnc,
              keyVersion: keyRing.activeVersion,
              updatedMs: nowMs
            })
            .pipe(Effect.mapError(mapConvexVaultError("setConnectorLastIssuer")))
        }),

      deleteConnector: (accountId, projectId, connectorId) =>
        Effect.gen(function*() {
          const normAccountId = normalizeScopePart(accountId)
          const normProjectId = normalizeScopePart(projectId)
          const normConnectorId = normalizeScopePart(connectorId)
          const res = yield* client
            .mutation<{ readonly deleted: boolean; readonly purgedCount: number }>(
              "mcpCredentials:deleteConnectorCascadeInternal",
              {
                lookupKey: makeConnectorLookupKey(normAccountId, normProjectId, normConnectorId),
                accountId: normAccountId,
                projectId: normProjectId
              }
            )
            .pipe(Effect.mapError(mapConvexVaultError("deleteConnector")))
          return res.deleted
        }),

      putToken: (key, record) =>
        Effect.gen(function*() {
          yield* assertCryptoSecret()
          const nowMs = yield* Clock.currentTimeMillis
          const lookupKey = makeTokenLookupKey(key)
          const validExpiresAtMs = sanitizeOptionalFiniteNumber(record.expiresAtMs)
          const { expiresAtMs: _ignoredExpiresAtMs, ...restRecord } = record
          const payload: VaultedTokenRecord = {
            ...restRecord,
            ...(validExpiresAtMs !== undefined ? { expiresAtMs: validExpiresAtMs } : {}),
            updatedAtMs: nowMs
          }
          const tokenEnc = yield* encryptValue(makeTokenAad(key), payload, "MCP OAuth token")
          yield* client
            .mutation("mcpCredentials:upsertCredentialInternal", {
              lookupKey,
              kind: "oauth_token",
              accountId: normalizeScopePart(key.accountId),
              projectId: normalizeScopePart(key.projectId),
              connectorId: "",
              issuer: normalizeKeyPart(key.asIssuer),
              resourceUri: normalizeKeyPart(key.resourceUri),
              tokenEnc,
              keyVersion: keyRing.activeVersion,
              ...(validExpiresAtMs !== undefined ? { expiresAtMs: validExpiresAtMs } : {}),
              updatedMs: nowMs
            })
            .pipe(Effect.mapError(mapConvexVaultError("putToken")))
        }),

      getToken: (key) =>
        Effect.gen(function*() {
          yield* assertCryptoSecret()
          const doc = yield* client
            .query<ConvexMcpCredentialDoc | null>("mcpCredentials:getCredentialInternal", {
              lookupKey: makeTokenLookupKey(key)
            })
            .pipe(Effect.mapError(mapConvexVaultError("getToken")))
          if (!doc) return null
          return yield* decryptTokenDoc(doc, key)
        }),

      deleteToken: (key) =>
        client
          .mutation<{ readonly deleted: boolean }>("mcpCredentials:deleteCredentialInternal", {
            lookupKey: makeTokenLookupKey(key)
          })
          .pipe(
            Effect.map((res) => res.deleted),
            Effect.mapError(mapConvexVaultError("deleteToken"))
          ),

      putClientRegistration: (key, reg) =>
        Effect.gen(function*() {
          yield* assertCryptoSecret()
          const nowMs = yield* Clock.currentTimeMillis
          const lookupKey = makeClientLookupKey(key)
          const full: VaultedClientRegistration = {
            ...reg,
            registeredAtMs: nowMs
          }
          const tokenEnc = yield* encryptValue(
            makeClientAad(key),
            full,
            "MCP client registration"
          )
          yield* client
            .mutation("mcpCredentials:upsertCredentialInternal", {
              lookupKey,
              kind: "client_registration",
              accountId: normalizeScopePart(key.accountId),
              projectId: normalizeScopePart(key.projectId),
              connectorId: "",
              issuer: normalizeKeyPart(key.asIssuer),
              resourceUri: normalizeKeyPart(key.resourceUri),
              tokenEnc,
              keyVersion: keyRing.activeVersion,
              updatedMs: nowMs
            })
            .pipe(Effect.mapError(mapConvexVaultError("putClientRegistration")))
        }),

      getClientRegistration: (key) =>
        Effect.gen(function*() {
          yield* assertCryptoSecret()
          const doc = yield* client
            .query<ConvexMcpCredentialDoc | null>("mcpCredentials:getCredentialInternal", {
              lookupKey: makeClientLookupKey(key)
            })
            .pipe(Effect.mapError(mapConvexVaultError("getClientRegistration")))
          if (!doc) return null
          return yield* decryptClientDoc(doc, key)
        }),

      putPendingAuth: (tx, ttlMs) =>
        Effect.gen(function*() {
          yield* assertCryptoSecret()
          const nowMs = yield* Clock.currentTimeMillis
          const full: PendingOAuthTransaction = {
            ...tx,
            createdAtMs: nowMs,
            expiresAtMs: nowMs + normalizePendingTtlMs(ttlMs)
          }
          const lookupKey = makePkceLookupKey(tx.state)
          const tokenEnc = yield* encryptValue(
            makePkceAad(tx.state),
            full,
            "pending OAuth transaction"
          )
          yield* client
            .mutation("mcpCredentials:upsertCredentialInternal", {
              lookupKey,
              kind: "pkce_state",
              accountId: normalizeScopePart(tx.accountId),
              projectId: normalizeScopePart(tx.projectId),
              connectorId: normalizeScopePart(tx.connectorId),
              issuer: normalizeKeyPart(tx.asIssuer),
              resourceUri: normalizeKeyPart(tx.resourceUri),
              tokenEnc,
              keyVersion: keyRing.activeVersion,
              expiresAtMs: full.expiresAtMs,
              updatedMs: nowMs
            })
            .pipe(Effect.mapError(mapConvexVaultError("putPendingAuth")))
          return full
        }),

      consumePendingAuth: (state) =>
        Effect.gen(function*() {
          yield* assertCryptoSecret()
          if (state.length === 0) {
            return yield* Effect.fail(
              new VaultError({
                reason: "not_found",
                message: "Unknown or already-consumed OAuth state parameter"
              })
            )
          }
          const doc = yield* client
            .mutation<ConvexMcpCredentialDoc | null>("mcpCredentials:consumePendingAuthInternal", {
              lookupKey: makePkceLookupKey(state)
            })
            .pipe(Effect.mapError(mapConvexVaultError("consumePendingAuth")))
          if (!doc) {
            return yield* Effect.fail(
              new VaultError({
                reason: "not_found",
                message: "Unknown or already-consumed OAuth state parameter"
              })
            )
          }
          const tx = yield* decryptPendingAuthDoc(doc, state)
          const nowMs = yield* Clock.currentTimeMillis
          if (!Number.isFinite(tx.expiresAtMs) || nowMs >= tx.expiresAtMs) {
            return yield* Effect.fail(
              new VaultError({
                reason: "expired",
                message: "OAuth authorization transaction has expired"
              })
            )
          }
          return tx
        })
    })
  }

  static readonly layerMemory = (secret = "openagents-mcp-vault-dev-secret-key") =>
    Layer.succeed(McpCredentialVault, McpCredentialVault.make({ secret }))

  static readonly layerConvex = (
    config: ConvexAdminClientConfig & Omit<McpCredentialVaultConvexConfig, "client">
  ): Layer.Layer<McpCredentialVault> =>
    Layer.sync(McpCredentialVault, () =>
      McpCredentialVault.makeConvex({
        client: ConvexAdminClient.make(config),
        secret: config.secret,
        keyVersion: config.keyVersion,
        fallbackSecrets: config.fallbackSecrets,
        missingProdSecret: config.missingProdSecret
      })
    )

  static readonly layerFromEnv: Layer.Layer<McpCredentialVault> = Layer.unwrap(
    Effect.sync(() => {
      const convex = resolveConvexAdminEnv()
      const envCfg = loadMcpCredentialVaultEnvConfig()
      const configuredSecret = Option.getOrElse(
        Option.map(envCfg.vaultSecret, Redacted.value),
        () => ""
      )
      const keyVersion = Option.getOrElse(envCfg.keyVersion, () => DEFAULT_KEY_VERSION)
      const fallbackSecrets = parseFallbackSecrets(
        Option.getOrUndefined(Option.map(envCfg.previousSecrets, Redacted.value))
      )
      const missingProdSecret = configuredSecret.length === 0 && envCfg.isProduction

      if (convex !== null) {
        return McpCredentialVault.layerConvex({
          ...convex,
          secret: configuredSecret || LOCAL_DEV_MCP_VAULT_SECRET,
          keyVersion,
          ...(fallbackSecrets !== undefined ? { fallbackSecrets } : {}),
          missingProdSecret
        })
      }

      const persistPath = Option.getOrUndefined(envCfg.persistPath)
      return Layer.succeed(
        McpCredentialVault,
        McpCredentialVault.make({
          secret: configuredSecret || randomBytes(32).toString("hex"),
          keyVersion,
          ...(fallbackSecrets !== undefined ? { fallbackSecrets } : {}),
          ...(persistPath !== undefined ? { persistPath } : {}),
          missingProdSecret
        })
      )
    })
  )
}
