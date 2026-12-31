import { randomBytes, randomUUID } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { Db, type DbApi, type DbError } from "@openagentsinc/server-core/server"
import { Clock, Context, Data, Deferred, Effect, Layer, Option, Redacted } from "effect"
import {
  makeMcpCredentialsRepo,
  type McpCredentialKind,
  type McpCredentialRowDoc
} from "../server/domains/d7-d8-agents-vaults-ops/d7VaultsAndWebhooksRepo.ts"
import {
  createLazyMemoryEffuseDeps,
  type LegacyRpcClientLike,
  type LegacyRpcConfigLike,
  type LegacyRpcErrorLike,
  makeStructuralHttpRpcClient,
  resolveEffuseDbFromEnvOrContext
} from "../server/domains/d7-d8-agents-vaults-ops/dbRuntime.ts"
import { loadMcpCredentialVaultEnvConfig } from "../server/ServerEnvConfig.ts"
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
  readonly mode: "effuse" | "convex" | "memory"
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

interface StoredCredentialDocShape {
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

const extractEnvelopeKeyVersion = (ciphertext: string, fallback: string): string => {
  const idx = ciphertext.indexOf(":")
  return idx > 0 ? ciphertext.slice(0, idx) : fallback
}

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
    } catch (err) {
      void err
      return Effect.fail(
        new VaultError({
          reason: "crypto",
          message: "Failed to decrypt connector bearer token"
        })
      )
    }
  })

const mapDbVaultError =
  (op: string) =>
  (_err: DbError): VaultError =>
    new VaultError({
      reason: "persistence",
      message: `MCP vault ${op} failed`
    })

const mapConvexVaultError =
  (op: string) =>
  (err: LegacyRpcErrorLike): VaultError =>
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

export interface McpCredentialVaultEffuseConfig extends McpCredentialVaultConfig {
  readonly db: DbApi
  readonly modeOverride?: "effuse" | "memory" | undefined
}

export interface McpCredentialVaultConvexConfig {
  readonly client: LegacyRpcClientLike
  readonly secret: string
  readonly keyVersion?: string | undefined
  readonly fallbackSecrets?: Readonly<Record<string, string>> | undefined
  readonly missingProdSecret?: boolean | undefined
}

const makeVaultCryptoOps = (
  keyRing: VaultKeyRing,
  missingProdSecret: boolean | undefined
) => {
  const assertCryptoSecret = (): Effect.Effect<void, VaultError> =>
    missingProdSecret === true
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
      } catch (err) {
        void err
        return Effect.fail(
          new VaultError({
            reason: "crypto",
            message: `Failed to encrypt ${label}`
          })
        )
      }
    })

  const decryptDoc = <T>(
    doc: StoredCredentialDocShape,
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
    doc: StoredCredentialDocShape,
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
    doc: StoredCredentialDocShape,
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
    doc: StoredCredentialDocShape,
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
    doc: StoredCredentialDocShape,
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

  const findLatestTokenDocForConnector = <D extends StoredCredentialDocShape>(
    c: McpConnectorRecord,
    tokenDocs: ReadonlyArray<D>
  ): D | undefined => {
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
    let latest: D | undefined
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
    tokenDocs: ReadonlyArray<StoredCredentialDocShape>
  ): Effect.Effect<McpConnectorPublicView, VaultError> =>
    Effect.gen(function* () {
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

  return {
    assertCryptoSecret,
    encryptValue,
    decryptConnectorDoc,
    decryptTokenDoc,
    decryptClientDoc,
    decryptPendingAuthDoc,
    toPublicViewFromDocs
  }
}

interface McpVaultBackend {
  readonly mode: "effuse" | "convex" | "memory"
  readonly beforeOp: Effect.Effect<void>
  readonly afterWrite: Effect.Effect<void>
  readonly getByLookupKey: (
    lookupKey: string
  ) => Effect.Effect<StoredCredentialDocShape | null, VaultError>
  readonly upsert: (input: {
    readonly lookupKey: string
    readonly kind: "connector" | "oauth_token" | "client_registration" | "pkce_state"
    readonly accountId: string
    readonly projectId: string
    readonly connectorId: string
    readonly issuer: string
    readonly resourceUri: string
    readonly tokenEnc: string
    readonly keyVersion: string
    readonly expiresAtMs?: number | undefined
    readonly updatedMs: number
  }) => Effect.Effect<void, VaultError>
  readonly listTokensForConnectorView: (
    accountId: string,
    projectId: string,
    canonicalUrl: string
  ) => Effect.Effect<ReadonlyArray<StoredCredentialDocShape>, VaultError>
  readonly listProjectConnectorsAndTokens: (
    accountId: string,
    projectId: string
  ) => Effect.Effect<
    {
      readonly connectors: ReadonlyArray<StoredCredentialDocShape>
      readonly tokens: ReadonlyArray<StoredCredentialDocShape>
    },
    VaultError
  >
  readonly deleteConnectorCascade: (
    accountId: string,
    projectId: string,
    connectorId: string
  ) => Effect.Effect<boolean, VaultError>
  readonly deleteByLookupKey: (lookupKey: string) => Effect.Effect<boolean, VaultError>
  readonly consumePendingAuth: (
    lookupKey: string
  ) => Effect.Effect<StoredCredentialDocShape | null, VaultError>
}

const buildMcpVaultFromBackend = (
  backend: McpVaultBackend,
  keyRing: VaultKeyRing,
  cryptoOps: ReturnType<typeof makeVaultCryptoOps>
): McpCredentialVaultApi =>
  McpCredentialVault.of({
    mode: backend.mode,

    upsertConnector: (accountId, projectId, input) =>
      Effect.gen(function* () {
        yield* backend.beforeOp
        const name = input.name.trim()
        if (name.length === 0) {
          return yield* Effect.fail(
            new VaultError({ reason: "invalid_input", message: "Connector name is required" })
          )
        }
        const canonicalUrl = yield* canonicalizeResourceUri(input.url)
        yield* cryptoOps.assertCryptoSecret()
        const nowMs = yield* Clock.currentTimeMillis
        const normAccountId = normalizeScopePart(accountId)
        const normProjectId = normalizeScopePart(projectId)
        const hasExplicitId = Boolean(input.id && input.id.trim().length > 0)
        const id = hasExplicitId ? slugifyConnectorId(input.id!) : randomUUID()
        const lookupKey = makeConnectorLookupKey(normAccountId, normProjectId, id)

        let existing: McpConnectorRecord | null = null
        if (hasExplicitId) {
          const existingDoc = yield* backend.getByLookupKey(lookupKey)
          if (existingDoc !== null) {
            existing = yield* cryptoOps.decryptConnectorDoc(existingDoc, {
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
            encryptedBearerToken = yield* cryptoOps.encryptValue(
              makeBearerAad(normAccountId, normProjectId, id),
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

        const tokenEnc = yield* cryptoOps.encryptValue(
          makeConnectorAad(normAccountId, normProjectId, id),
          record,
          "MCP connector"
        )

        yield* backend.upsert({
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
        yield* backend.afterWrite

        const tokenDocs = yield* backend.listTokensForConnectorView(
          normAccountId,
          normProjectId,
          canonicalUrl
        )
        return yield* cryptoOps.toPublicViewFromDocs(record, tokenDocs)
      }),

    listConnectors: (accountId, projectId) =>
      Effect.gen(function* () {
        yield* backend.beforeOp
        yield* cryptoOps.assertCryptoSecret()
        const normAccountId = normalizeScopePart(accountId)
        const normProjectId = normalizeScopePart(projectId)
        const { connectors, tokens } = yield* backend.listProjectConnectorsAndTokens(
          normAccountId,
          normProjectId
        )

        const out: Array<McpConnectorPublicView> = []
        for (const doc of connectors) {
          const normConnectorId = normalizeScopePart(doc.connectorId)
          if (normConnectorId.length === 0) {
            return yield* Effect.fail(
              new VaultError({ reason: "crypto", message: "Failed to decrypt MCP connector" })
            )
          }
          const record = yield* cryptoOps.decryptConnectorDoc(doc, {
            accountId: normAccountId,
            projectId: normProjectId,
            connectorId: normConnectorId
          })
          out.push(yield* cryptoOps.toPublicViewFromDocs(record, tokens))
        }
        return out.sort((a, b) => a.name.localeCompare(b.name))
      }),

    getConnector: (accountId, projectId, connectorId) =>
      Effect.gen(function* () {
        yield* backend.beforeOp
        yield* cryptoOps.assertCryptoSecret()
        const normAccountId = normalizeScopePart(accountId)
        const normProjectId = normalizeScopePart(projectId)
        const normConnectorId = normalizeScopePart(connectorId)
        const doc = yield* backend.getByLookupKey(
          makeConnectorLookupKey(normAccountId, normProjectId, normConnectorId)
        )
        if (!doc) return null
        return yield* cryptoOps.decryptConnectorDoc(doc, {
          accountId: normAccountId,
          projectId: normProjectId,
          connectorId: normConnectorId
        })
      }),

    getConnectorBearerToken: (connector) =>
      Effect.gen(function* () {
        if (!connector.encryptedBearerToken) return undefined
        yield* cryptoOps.assertCryptoSecret()
        try {
          const aad = makeBearerAad(connector.accountId, connector.projectId, connector.id)
          const dec = decryptJsonWithRing<{ readonly bearerToken: string }>(
            keyRing,
            aad,
            connector.encryptedBearerToken
          )
          return dec.bearerToken
        } catch (err) {
          void err
          return yield* Effect.fail(
            new VaultError({
              reason: "crypto",
              message: "Failed to decrypt connector bearer token"
            })
          )
        }
      }),

    setConnectorLastIssuer: (accountId, projectId, connectorId, asIssuer) =>
      Effect.gen(function* () {
        yield* backend.beforeOp
        yield* cryptoOps.assertCryptoSecret()
        const nowMs = yield* Clock.currentTimeMillis
        const normAccountId = normalizeScopePart(accountId)
        const normProjectId = normalizeScopePart(projectId)
        const normConnectorId = normalizeScopePart(connectorId)
        const lookupKey = makeConnectorLookupKey(normAccountId, normProjectId, normConnectorId)
        const doc = yield* backend.getByLookupKey(lookupKey)
        if (!doc) return
        const existing = yield* cryptoOps.decryptConnectorDoc(doc, {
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
        const tokenEnc = yield* cryptoOps.encryptValue(
          makeConnectorAad(normAccountId, normProjectId, normConnectorId),
          updated,
          "MCP connector"
        )
        yield* backend.upsert({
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
        yield* backend.afterWrite
      }),

    deleteConnector: (accountId, projectId, connectorId) =>
      Effect.gen(function* () {
        yield* backend.beforeOp
        const normAccountId = normalizeScopePart(accountId)
        const normProjectId = normalizeScopePart(projectId)
        const normConnectorId = normalizeScopePart(connectorId)
        const deleted = yield* backend.deleteConnectorCascade(
          normAccountId,
          normProjectId,
          normConnectorId
        )
        if (deleted) yield* backend.afterWrite
        return deleted
      }),

    putToken: (key, record) =>
      Effect.gen(function* () {
        yield* backend.beforeOp
        yield* cryptoOps.assertCryptoSecret()
        const nowMs = yield* Clock.currentTimeMillis
        const lookupKey = makeTokenLookupKey(key)
        const validExpiresAtMs = sanitizeOptionalFiniteNumber(record.expiresAtMs)
        const { expiresAtMs: _ignoredExpiresAtMs, ...restRecord } = record
        const payload: VaultedTokenRecord = {
          ...restRecord,
          ...(validExpiresAtMs !== undefined ? { expiresAtMs: validExpiresAtMs } : {}),
          updatedAtMs: nowMs
        }
        const tokenEnc = yield* cryptoOps.encryptValue(
          makeTokenAad(key),
          payload,
          "MCP OAuth token"
        )
        yield* backend.upsert({
          lookupKey,
          kind: "oauth_token",
          accountId: normalizeScopePart(key.accountId),
          projectId: normalizeScopePart(key.projectId),
          connectorId: "",
          issuer: normalizeKeyPart(key.asIssuer),
          resourceUri: normalizeKeyPart(key.resourceUri),
          tokenEnc,
          keyVersion: keyRing.activeVersion,
          expiresAtMs: validExpiresAtMs,
          updatedMs: nowMs
        })
        yield* backend.afterWrite
      }),

    getToken: (key) =>
      Effect.gen(function* () {
        yield* backend.beforeOp
        yield* cryptoOps.assertCryptoSecret()
        const doc = yield* backend.getByLookupKey(makeTokenLookupKey(key))
        if (!doc) return null
        return yield* cryptoOps.decryptTokenDoc(doc, key)
      }),

    deleteToken: (key) =>
      Effect.gen(function* () {
        yield* backend.beforeOp
        const deleted = yield* backend.deleteByLookupKey(makeTokenLookupKey(key))
        if (deleted) yield* backend.afterWrite
        return deleted
      }),

    putClientRegistration: (key, reg) =>
      Effect.gen(function* () {
        yield* backend.beforeOp
        yield* cryptoOps.assertCryptoSecret()
        const nowMs = yield* Clock.currentTimeMillis
        const lookupKey = makeClientLookupKey(key)
        const full: VaultedClientRegistration = { ...reg, registeredAtMs: nowMs }
        const tokenEnc = yield* cryptoOps.encryptValue(
          makeClientAad(key),
          full,
          "MCP client registration"
        )
        yield* backend.upsert({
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
        yield* backend.afterWrite
      }),

    getClientRegistration: (key) =>
      Effect.gen(function* () {
        yield* backend.beforeOp
        yield* cryptoOps.assertCryptoSecret()
        const doc = yield* backend.getByLookupKey(makeClientLookupKey(key))
        if (!doc) return null
        return yield* cryptoOps.decryptClientDoc(doc, key)
      }),

    putPendingAuth: (tx, ttlMs) =>
      Effect.gen(function* () {
        yield* backend.beforeOp
        yield* cryptoOps.assertCryptoSecret()
        const nowMs = yield* Clock.currentTimeMillis
        const full: PendingOAuthTransaction = {
          ...tx,
          createdAtMs: nowMs,
          expiresAtMs: nowMs + normalizePendingTtlMs(ttlMs)
        }
        const lookupKey = makePkceLookupKey(tx.state)
        const tokenEnc = yield* cryptoOps.encryptValue(
          makePkceAad(tx.state),
          full,
          "pending OAuth transaction"
        )
        yield* backend.upsert({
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
        return full
      }),

    consumePendingAuth: (state) =>
      Effect.gen(function* () {
        yield* backend.beforeOp
        yield* cryptoOps.assertCryptoSecret()
        if (state.length === 0) {
          return yield* Effect.fail(
            new VaultError({
              reason: "not_found",
              message: "Unknown or already-consumed OAuth state parameter"
            })
          )
        }
        const doc = yield* backend.consumePendingAuth(makePkceLookupKey(state))
        if (!doc) {
          return yield* Effect.fail(
            new VaultError({
              reason: "not_found",
              message: "Unknown or already-consumed OAuth state parameter"
            })
          )
        }
        const tx = yield* cryptoOps.decryptPendingAuthDoc(doc, state)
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

export class McpCredentialVault extends Context.Service<
  McpCredentialVault,
  McpCredentialVaultApi
>()("openagents/mcp/CredentialVault") {
  static readonly makeEffuseDb = (
    config: McpCredentialVaultEffuseConfig
  ): McpCredentialVaultApi => {
    const keyRing = buildKeyRing(config.secret, config.keyVersion, config.fallbackSecrets)
    const cryptoOps = makeVaultCryptoOps(keyRing, config.missingProdSecret)
    const repo = makeMcpCredentialsRepo({ db: config.db })
    const persistPath = config.persistPath?.trim() || undefined

    let hydrationState:
      | { readonly tag: "done" }
      | { readonly tag: "uninit" }
      | { readonly tag: "running"; readonly done: Deferred.Deferred<void> } = persistPath
      ? { tag: "uninit" }
      : { tag: "done" }

    const hydrateFromDiskOnce: Effect.Effect<void> = Effect.gen(function* () {
      if (!persistPath || hydrationState.tag === "done") return
      if (hydrationState.tag === "running") {
        yield* Deferred.await(hydrationState.done)
        return
      }
      const done = yield* Deferred.make<void>()
      hydrationState = { tag: "running", done }

      yield* Effect.gen(function* () {
        if (!fs.existsSync(persistPath)) return
        let raw: Partial<PersistedVaultSnapshot> | null = null
        try {
          raw = JSON.parse(fs.readFileSync(persistPath, "utf8")) as Partial<PersistedVaultSnapshot>
        } catch (err) {
          void err
          raw = null
        }
        if (!raw || raw.version !== 1) return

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
            } catch (err) {
              void err
              continue
            }
          } else if (
            legacyHeaders !== undefined &&
            typeof legacyHeaders === "object" &&
            legacyHeaders !== null &&
            !Array.isArray(legacyHeaders)
          ) {
            resolvedHeaders = legacyHeaders
          }

          const hydrated: McpConnectorRecord = { ...rest, customHeaders: resolvedHeaders }
          const normAcc = normalizeScopePart(hydrated.accountId)
          const normProj = normalizeScopePart(hydrated.projectId)
          const normConn = normalizeScopePart(hydrated.id)
          let tokenEnc: string
          try {
            tokenEnc = encryptJson(
              keyRing,
              makeConnectorAad(normAcc, normProj, normConn),
              hydrated
            )
          } catch (err) {
            void err
            continue
          }
          yield* repo
            .upsert({
              lookupKey: makeConnectorLookupKey(normAcc, normProj, normConn),
              kind: "connector",
              accountId: normAcc,
              projectId: normProj,
              connectorId: normConn,
              issuer: hydrated.lastIssuer ? normalizeKeyPart(hydrated.lastIssuer) : "",
              resourceUri: normalizeKeyPart(hydrated.url),
              tokenEnc,
              keyVersion: keyRing.activeVersion,
              updatedMs: hydrated.updatedAtMs
            })
            .pipe(Effect.ignore)
        }

        for (const t of raw.tokens ?? []) {
          const norm = normalizeCredKeyParts(t.key)
          yield* repo
            .upsert({
              lookupKey: makeTokenLookupKey(t.key),
              kind: "oauth_token",
              accountId: norm.accountId,
              projectId: norm.projectId,
              connectorId: "",
              issuer: norm.issuer,
              resourceUri: norm.resourceUri,
              tokenEnc: t.ciphertext,
              keyVersion: extractEnvelopeKeyVersion(t.ciphertext, keyRing.activeVersion),
              expiresAtMs: t.expiresAtMs,
              updatedMs: t.updatedAtMs
            })
            .pipe(Effect.ignore)
        }

        for (const cl of raw.clients ?? []) {
          const norm = normalizeCredKeyParts(cl.key)
          yield* repo
            .upsert({
              lookupKey: makeClientLookupKey(cl.key),
              kind: "client_registration",
              accountId: norm.accountId,
              projectId: norm.projectId,
              connectorId: "",
              issuer: norm.issuer,
              resourceUri: norm.resourceUri,
              tokenEnc: cl.ciphertext,
              keyVersion: extractEnvelopeKeyVersion(cl.ciphertext, keyRing.activeVersion),
              updatedMs: cl.registeredAtMs
            })
            .pipe(Effect.ignore)
        }
      }).pipe(
        Effect.ensuring(
          Effect.suspend(() => {
            hydrationState = { tag: "done" }
            return Deferred.succeed(done, undefined)
          })
        )
      )
    })

    const flushSqlSnapshotToDisk: Effect.Effect<void> = persistPath
      ? Effect.gen(function* () {
          const allRows = yield* repo
            .listAll()
            .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<McpCredentialRowDoc>))

          const persistedConnectors: Array<PersistedMcpConnectorRecord> = []
          const persistedTokens: Array<EncryptedTokenEntry> = []
          const persistedClients: Array<EncryptedClientEntry> = []

          for (const row of allRows) {
            if (row.kind === "connector") {
              const decOpt = yield* cryptoOps
                .decryptConnectorDoc(row, {
                  accountId: row.accountId,
                  projectId: row.projectId,
                  connectorId: row.connectorId
                })
                .pipe(Effect.option)
              if (Option.isSome(decOpt)) {
                const c = decOpt.value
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
            } else if (row.kind === "oauth_token") {
              const key: CredentialKey = {
                accountId: row.accountId,
                projectId: row.projectId,
                asIssuer: row.issuer,
                resourceUri: row.resourceUri
              }
              const decOpt = yield* cryptoOps.decryptTokenDoc(row, key).pipe(Effect.option)
              persistedTokens.push({
                key,
                ciphertext: row.tokenEnc,
                scopes: Option.isSome(decOpt) ? [...decOpt.value.scopes] : [],
                ...(row.expiresAtMs !== undefined ? { expiresAtMs: row.expiresAtMs } : {}),
                updatedAtMs: row.updatedMs
              })
            } else if (row.kind === "client_registration") {
              const key: CredentialKey = {
                accountId: row.accountId,
                projectId: row.projectId,
                asIssuer: row.issuer,
                resourceUri: row.resourceUri
              }
              const decOpt = yield* cryptoOps.decryptClientDoc(row, key).pipe(Effect.option)
              persistedClients.push({
                key,
                ciphertext: row.tokenEnc,
                registrationSource: Option.isSome(decOpt)
                  ? decOpt.value.registrationSource
                  : "dcr",
                registeredAtMs: Option.isSome(decOpt) ? decOpt.value.registeredAtMs : row.updatedMs
              })
            }
          }

          yield* Effect.sync(() => {
            try {
              const dir = path.dirname(persistPath)
              fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
              const snapshot: PersistedVaultSnapshot = {
                version: 1,
                connectors: persistedConnectors,
                tokens: persistedTokens,
                clients: persistedClients
              }
              const tmp = `${persistPath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`
              fs.writeFileSync(tmp, JSON.stringify(snapshot, null, 2), { mode: 0o600 })
              fs.renameSync(tmp, persistPath)
            } catch (err) {
              void err
            }
          })
        })
      : Effect.void

    return buildMcpVaultFromBackend(
      {
        mode: config.modeOverride ?? "effuse",
        beforeOp: hydrateFromDiskOnce,
        afterWrite: flushSqlSnapshotToDisk,
        getByLookupKey: (lookupKey) =>
          repo.getByLookupKey(lookupKey).pipe(Effect.mapError(mapDbVaultError("getCredential"))),
        upsert: (row) => repo.upsert(row).pipe(Effect.mapError(mapDbVaultError("upsertCredential"))),
        listTokensForConnectorView: (accountId, projectId) =>
          repo
            .listByAccountProjectKind(accountId, projectId, "oauth_token")
            .pipe(Effect.mapError(mapDbVaultError("listTokens"))),
        listProjectConnectorsAndTokens: (accountId, projectId) =>
          Effect.all({
            connectors: repo.listByAccountProjectKind(accountId, projectId, "connector"),
            tokens: repo.listByAccountProjectKind(accountId, projectId, "oauth_token")
          }).pipe(Effect.mapError(mapDbVaultError("listConnectors"))),
        deleteConnectorCascade: (accountId, projectId, connectorId) =>
          repo
            .deleteConnectorCascade({
              accountId,
              projectId,
              connectorId,
              connectorLookupKey: makeConnectorLookupKey(accountId, projectId, connectorId)
            })
            .pipe(
              Effect.map((r) => r.deleted),
              Effect.mapError(mapDbVaultError("deleteConnector"))
            ),
        deleteByLookupKey: (lookupKey) =>
          repo.deleteByLookupKey(lookupKey).pipe(Effect.mapError(mapDbVaultError("deleteToken"))),
        consumePendingAuth: (lookupKey) =>
          repo
            .consumePendingAuth(lookupKey)
            .pipe(Effect.mapError(mapDbVaultError("consumePendingAuth")))
      },
      keyRing,
      cryptoOps
    )
  }

  static readonly layerEffuseDb = (
    config: Omit<McpCredentialVaultEffuseConfig, "db">
  ): Layer.Layer<McpCredentialVault, never, Db> =>
    Layer.effect(
      McpCredentialVault,
      Effect.gen(function* () {
        const db = yield* Db
        return McpCredentialVault.makeEffuseDb({ ...config, db })
      })
    )

  static readonly make = (config: McpCredentialVaultConfig): McpCredentialVaultApi => {
    const lazy = createLazyMemoryEffuseDeps()
    return McpCredentialVault.makeEffuseDb({
      ...config,
      db: lazy.db,
      modeOverride: "memory"
    })
  }

  /** @deprecated Legacy RPC shim retained for unmigrated mock tests; production uses `makeEffuseDb`. */
  static readonly makeConvex = (config: McpCredentialVaultConvexConfig): McpCredentialVaultApi => {
    const keyRing = buildKeyRing(config.secret, config.keyVersion, config.fallbackSecrets)
    const cryptoOps = makeVaultCryptoOps(keyRing, config.missingProdSecret)
    const { client } = config

    return buildMcpVaultFromBackend(
      {
        mode: "convex",
        beforeOp: Effect.void,
        afterWrite: Effect.void,
        getByLookupKey: (lookupKey) =>
          client
            .query<StoredCredentialDocShape | null>("mcpCredentials:getCredentialInternal", {
              lookupKey
            })
            .pipe(Effect.mapError(mapConvexVaultError("getCredential"))),
        upsert: (row) =>
          client
            .mutation("mcpCredentials:upsertCredentialInternal", {
              lookupKey: row.lookupKey,
              kind: row.kind,
              accountId: row.accountId,
              projectId: row.projectId,
              connectorId: row.connectorId,
              issuer: row.issuer,
              resourceUri: row.resourceUri,
              tokenEnc: row.tokenEnc,
              keyVersion: row.keyVersion,
              ...(row.expiresAtMs !== undefined ? { expiresAtMs: row.expiresAtMs } : {}),
              updatedMs: row.updatedMs
            })
            .pipe(Effect.asVoid, Effect.mapError(mapConvexVaultError("upsertCredential"))),
        listTokensForConnectorView: (accountId, projectId, resourceUri) =>
          client
            .query<ReadonlyArray<StoredCredentialDocShape>>(
              "mcpCredentials:listTokensByResourceInternal",
              { accountId, projectId, resourceUri }
            )
            .pipe(Effect.mapError(mapConvexVaultError("listTokensByResource"))),
        listProjectConnectorsAndTokens: (accountId, projectId) =>
          client
            .query<{
              readonly connectors: ReadonlyArray<StoredCredentialDocShape>
              readonly tokens: ReadonlyArray<StoredCredentialDocShape>
            }>("mcpCredentials:listProjectConnectorsAndTokensInternal", {
              accountId,
              projectId
            })
            .pipe(Effect.mapError(mapConvexVaultError("listConnectors"))),
        deleteConnectorCascade: (accountId, projectId, connectorId) =>
          client
            .mutation<{ readonly deleted: boolean }>(
              "mcpCredentials:deleteConnectorCascadeInternal",
              {
                lookupKey: makeConnectorLookupKey(accountId, projectId, connectorId),
                accountId,
                projectId
              }
            )
            .pipe(
              Effect.map((r) => r.deleted),
              Effect.mapError(mapConvexVaultError("deleteConnector"))
            ),
        deleteByLookupKey: (lookupKey) =>
          client
            .mutation<{ readonly deleted: boolean }>("mcpCredentials:deleteCredentialInternal", {
              lookupKey
            })
            .pipe(
              Effect.map((r) => r.deleted),
              Effect.mapError(mapConvexVaultError("deleteToken"))
            ),
        consumePendingAuth: (lookupKey) =>
          client
            .mutation<StoredCredentialDocShape | null>(
              "mcpCredentials:consumePendingAuthInternal",
              { lookupKey }
            )
            .pipe(Effect.mapError(mapConvexVaultError("consumePendingAuth")))
      },
      keyRing,
      cryptoOps
    )
  }

  static readonly layerMemory = (secret = "openagents-mcp-vault-dev-secret-key") =>
    Layer.succeed(McpCredentialVault, McpCredentialVault.make({ secret }))

  /** @deprecated Legacy RPC layer shim; production uses `layerEffuseDb` / `layerFromEnv`. */
  static readonly layerConvex = (
    config: LegacyRpcConfigLike & Omit<McpCredentialVaultConvexConfig, "client">
  ): Layer.Layer<McpCredentialVault> =>
    Layer.sync(McpCredentialVault, () =>
      McpCredentialVault.makeConvex({
        client: makeStructuralHttpRpcClient(config),
        secret: config.secret,
        keyVersion: config.keyVersion,
        fallbackSecrets: config.fallbackSecrets,
        missingProdSecret: config.missingProdSecret
      })
    )

  static readonly layerFromEnv: Layer.Layer<McpCredentialVault> = Layer.effect(
    McpCredentialVault,
    Effect.gen(function* () {
      const resolved = yield* resolveEffuseDbFromEnvOrContext()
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
      const persistPath =
        resolved.mode === "memory" ? Option.getOrUndefined(envCfg.persistPath) : undefined

      return McpCredentialVault.makeEffuseDb({
        db: resolved.db,
        modeOverride: resolved.mode,
        secret:
          configuredSecret ||
          (resolved.mode === "effuse"
            ? LOCAL_DEV_MCP_VAULT_SECRET
            : randomBytes(32).toString("hex")),
        keyVersion,
        ...(fallbackSecrets !== undefined ? { fallbackSecrets } : {}),
        ...(persistPath !== undefined ? { persistPath } : {}),
        missingProdSecret
      })
    })
  )
}
