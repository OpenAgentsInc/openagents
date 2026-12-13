import { randomBytes } from "node:crypto"
import { Effect, Schema } from "effect"
import type {
  ConnectorAccessMode,
  ConnectorScope,
  ConnectorVisibility
} from "@openagentsinc/shared/scoped-connectors.ts"
import {
  decryptProviderSecret,
  encryptProviderSecret,
  type ProviderVaultKeyRing
} from "../../ProviderVaultCrypto.ts"
import {
  basic,
  bearer,
  CredentialPlacementsSchema,
  declarePlacements,
  header,
  query,
  type CredentialPlacement
} from "../CredentialPlacement.ts"
import {
  ScopedConnectorError,
  type ScopedConnectorBackend,
  type StoredConnectionRow,
  type StoredMountRow
} from "../ScopedConnectorStore.ts"
import {
  compileOpenApiSpec,
  filterOperationsForAccessMode,
  type CompiledOpenApiSpec,
  type OpenApiParameterDefaults
} from "./OpenApiCompiler.ts"

/**
 * Zero-drift persistence for Custom OpenAPI Connectors backed by the existing
 * `ScopedConnectorBackend` (`oauthConnections` + `connectorMounts` Convex tables).
 *
 * Security & Governance invariants:
 *  - Secret fields are AES-256-GCM encrypted in `oauthConnections.tokenEnc` with
 *    composite AAD bound to `${ownerScope}:${ownerId}` + `connectionId`.
 *  - Public summaries (`OpenApiConnectorSummary`) NEVER expose raw tokens, keys,
 *    passwords, or ciphertexts.
 *  - `visibility: "public"` mounts strictly enforce `accessMode: "read_only"`.
 *  - Supports full 3-tier scoping (`account` = Personal, `team` = Team inherited
 *    by all team projects, `project` = Project-only) with restart survival.
 */

export const OpenApiAuthTypeSchema = Schema.Literals([
  "none",
  "bearer",
  "api_key_header",
  "api_key_query",
  "basic"
])
export type OpenApiAuthType = typeof OpenApiAuthTypeSchema.Type

export interface StoredOpenApiConfig {
  readonly version: 1
  readonly baseUrl: string
  readonly allowedHosts: ReadonlyArray<string>
  readonly allowLoopback: boolean
  readonly authType: OpenApiAuthType
  readonly placements: ReadonlyArray<CredentialPlacement>
  readonly extraHeaders?: Readonly<Record<string, string>> | undefined
  readonly parameterDefaults?: OpenApiParameterDefaults | undefined
  readonly documentJson: string
}

export interface OpenApiConnectorSummary {
  readonly mountId: string
  readonly connectionId: string
  readonly targetScope: ConnectorScope
  readonly targetId: string
  readonly alias: string
  readonly displayName: string
  readonly visibility: ConnectorVisibility
  readonly accessMode: ConnectorAccessMode
  readonly enabled: boolean
  readonly baseUrl: string
  readonly allowedHosts: ReadonlyArray<string>
  readonly authType: OpenApiAuthType
  readonly toolCount: number
  readonly toolPaths: ReadonlyArray<string>
  readonly inheritedFromTeamId?: string | undefined
  readonly createdByAccountId: string
  readonly createdMs: number
  readonly updatedMs: number
}

export interface PersistCustomOpenApiInput {
  readonly callerAccountId: string
  readonly targetScope: ConnectorScope
  readonly targetId: string
  readonly alias: string
  readonly displayName?: string | undefined
  readonly visibility?: ConnectorVisibility | undefined
  readonly accessMode?: ConnectorAccessMode | undefined
  readonly document: unknown
  readonly baseUrl?: string | undefined
  readonly allowedHosts?: ReadonlyArray<string> | undefined
  readonly allowLoopback?: boolean | undefined
  readonly authType: OpenApiAuthType
  readonly headerName?: string | undefined
  readonly queryParam?: string | undefined
  readonly token?: string | undefined
  readonly username?: string | undefined
  readonly password?: string | undefined
  readonly extraHeaders?: Readonly<Record<string, string>> | undefined
  readonly parameterDefaults?: OpenApiParameterDefaults | undefined
}

export interface PatchPersistedOpenApiInput {
  readonly displayName?: string | undefined
  readonly visibility?: ConnectorVisibility | undefined
  readonly accessMode?: ConnectorAccessMode | undefined
  readonly enabled?: boolean | undefined
}

export interface HydratedPersistedOpenApiConnector {
  readonly mount: StoredMountRow
  readonly config: StoredOpenApiConfig
  readonly spec: CompiledOpenApiSpec
  readonly summary: OpenApiConnectorSummary
}

const OPENAPI_RESOURCE_ID = "openapi"
const MAX_SPEC_JSON_BYTES = 1024 * 1024 // 1 MiB

const sanitizeAlias = (raw: string): string =>
  raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "openapi"

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

const decodePlacements = Schema.decodeUnknownSync(CredentialPlacementsSchema)

export const parseStoredOpenApiConfig = (resourceFilterJson: string): StoredOpenApiConfig | null => {
  try {
    const parsed = JSON.parse(resourceFilterJson) as unknown
    if (!isRecord(parsed) || parsed["resourceId"] !== OPENAPI_RESOURCE_ID) return null
    const cfg = parsed["openapiConfig"]
    if (!isRecord(cfg) || cfg["version"] !== 1) return null
    if (typeof cfg["baseUrl"] !== "string" || typeof cfg["documentJson"] !== "string") return null
    const authType =
      cfg["authType"] === "none" ||
      cfg["authType"] === "bearer" ||
      cfg["authType"] === "api_key_header" ||
      cfg["authType"] === "api_key_query" ||
      cfg["authType"] === "basic"
        ? cfg["authType"]
        : "none"
    const placements = Array.isArray(cfg["placements"]) ? decodePlacements(cfg["placements"]) : []
    const allowedHosts = Array.isArray(cfg["allowedHosts"])
      ? cfg["allowedHosts"].filter((h): h is string => typeof h === "string" && h.trim().length > 0)
      : []
    return {
      version: 1,
      baseUrl: cfg["baseUrl"],
      allowedHosts,
      allowLoopback: cfg["allowLoopback"] === true,
      authType,
      placements,
      ...(isRecord(cfg["extraHeaders"])
        ? { extraHeaders: cfg["extraHeaders"] as Record<string, string> }
        : {}),
      ...(isRecord(cfg["parameterDefaults"])
        ? { parameterDefaults: cfg["parameterDefaults"] as OpenApiParameterDefaults }
        : {}),
      documentJson: cfg["documentJson"]
    }
  } catch {
    return null
  }
}

const buildAuthPlacementsAndFields = (
  input: PersistCustomOpenApiInput
): Effect.Effect<
  {
    readonly placements: ReadonlyArray<CredentialPlacement>
    readonly fields: Record<string, string>
  },
  ScopedConnectorError
> => {
  switch (input.authType) {
    case "none":
      return Effect.succeed({ placements: [], fields: {} })
    case "bearer": {
      const token = (input.token ?? "").trim()
      if (token.length === 0) {
        return Effect.fail(new ScopedConnectorError("Bearer auth requires a non-empty token.", 400, "invalid_input"))
      }
      return Effect.succeed({
        placements: declarePlacements(["access_token"], ({ access_token }) => bearer(access_token)),
        fields: { access_token: token }
      })
    }
    case "api_key_header": {
      const hName = (input.headerName ?? "x-api-key").trim().toLowerCase()
      const token = (input.token ?? "").trim()
      if (hName.length === 0 || token.length === 0) {
        return Effect.fail(
          new ScopedConnectorError("API key header auth requires headerName and token.", 400, "invalid_input")
        )
      }
      return Effect.succeed({
        placements: declarePlacements(["api_key"], ({ api_key }) => header(hName, api_key)),
        fields: { api_key: token }
      })
    }
    case "api_key_query": {
      const qName = (input.queryParam ?? "api_key").trim()
      const token = (input.token ?? "").trim()
      if (qName.length === 0 || token.length === 0) {
        return Effect.fail(
          new ScopedConnectorError("API key query auth requires queryParam and token.", 400, "invalid_input")
        )
      }
      return Effect.succeed({
        placements: declarePlacements(["api_key"], ({ api_key }) => query(qName, api_key)),
        fields: { api_key: token }
      })
    }
    case "basic": {
      const username = (input.username ?? "").trim()
      const password = input.password ?? ""
      if (username.length === 0 || password.length === 0) {
        return Effect.fail(
          new ScopedConnectorError("Basic auth requires username and password.", 400, "invalid_input")
        )
      }
      return Effect.succeed({
        placements: declarePlacements(["username", "password"], ({ username: u, password: p }) =>
          basic(u, p)
        ),
        fields: { username, password }
      })
    }
  }
}

const defaultVisibilityForScope = (scope: ConnectorScope): ConnectorVisibility =>
  scope === "account" ? "private" : "team"

export const makeOpenApiConnectorPersistence = (
  backend: ScopedConnectorBackend,
  keyRing: ProviderVaultKeyRing
) => {
  const compiledCache = new Map<string, { readonly updatedMs: number; readonly spec: CompiledOpenApiSpec }>()

  const hydrateMountRow = (
    row: StoredMountRow,
    inheritedFromTeamId?: string
  ): Effect.Effect<HydratedPersistedOpenApiConnector | null, ScopedConnectorError> =>
    Effect.gen(function*() {
      const config = parseStoredOpenApiConfig(row.resourceFilterJson)
      if (!config) return null
      const cached = compiledCache.get(row.mountId)
      let spec: CompiledOpenApiSpec
      if (cached && cached.updatedMs === row.updatedMs) {
        spec = cached.spec
      } else {
        const compiled = yield* compileOpenApiSpec(config.documentJson, {
          baseUrl: config.baseUrl,
          parameterDefaults: config.parameterDefaults
        }).pipe(Effect.orElseSucceed(() => null))
        if (!compiled) return null
        compiledCache.set(row.mountId, { updatedMs: row.updatedMs, spec: compiled })
        spec = compiled
      }
      const allowedOps = filterOperationsForAccessMode(spec.operations, row.accessMode)
      const alias = sanitizeAlias(row.alias)
      const summary: OpenApiConnectorSummary = {
        mountId: row.mountId,
        connectionId: row.connectionId,
        targetScope: row.targetScope,
        targetId: row.targetId,
        alias,
        displayName: row.displayName,
        visibility: row.visibility,
        accessMode: row.accessMode,
        enabled: row.enabled,
        baseUrl: config.baseUrl,
        allowedHosts: config.allowedHosts,
        authType: config.authType,
        toolCount: allowedOps.length,
        toolPaths: allowedOps.map((o) => `${alias}.${o.name}`),
        ...(inheritedFromTeamId ? { inheritedFromTeamId } : {}),
        createdByAccountId: row.createdByAccountId,
        createdMs: row.createdMs,
        updatedMs: row.updatedMs
      }
      return { mount: row, config, spec, summary }
    })

  return {
    create: (input: PersistCustomOpenApiInput): Effect.Effect<HydratedPersistedOpenApiConnector, ScopedConnectorError> =>
      Effect.gen(function*() {
        const alias = sanitizeAlias(input.alias)
        const visibility = input.visibility ?? defaultVisibilityForScope(input.targetScope)
        const accessMode: ConnectorAccessMode =
          visibility === "public" ? "read_only" : (input.accessMode ?? "approval_gated_write")
        if (visibility === "public" && input.accessMode && input.accessMode !== "read_only") {
          return yield* Effect.fail(
            new ScopedConnectorError("Public OpenAPI connectors must use accessMode='read_only'.", 400, "invalid_input")
          )
        }
        const documentJson =
          typeof input.document === "string" ? input.document : JSON.stringify(input.document)
        if (Buffer.byteLength(documentJson, "utf8") > MAX_SPEC_JSON_BYTES) {
          return yield* Effect.fail(
            new ScopedConnectorError("OpenAPI specification exceeds 1 MiB limit.", 400, "invalid_input")
          )
        }
        const spec = yield* compileOpenApiSpec(documentJson, {
          baseUrl: input.baseUrl,
          parameterDefaults: input.parameterDefaults
        }).pipe(
          Effect.mapError((err) => new ScopedConnectorError(err.message, 400, "invalid_input"))
        )

        const derivedHosts = (() => {
          try {
            return [new URL(spec.baseUrl).hostname.toLowerCase()]
          } catch {
            return []
          }
        })()
        const allowedHosts =
          input.allowedHosts && input.allowedHosts.length > 0
            ? input.allowedHosts.map((h) => h.trim().toLowerCase()).filter(Boolean)
            : derivedHosts

        const { placements, fields } = yield* buildAuthPlacementsAndFields(input)
        const now = Date.now()
        const connectionId = `conn_oapi_${randomBytes(10).toString("hex")}`
        const mountId = `mnt_oapi_${randomBytes(10).toString("hex")}`

        let tokenEnc = ""
        let keyVersion = ""
        if (Object.keys(fields).length > 0) {
          const encrypted = yield* Effect.try({
            try: () =>
              encryptProviderSecret(
                keyRing,
                { accountId: `${input.targetScope}:${input.targetId}`, providerAccountId: connectionId },
                fields
              ),
            catch: (err) =>
              new ScopedConnectorError(
                err instanceof Error ? err.message : String(err),
                500,
                "encrypt_failed"
              )
          })
          tokenEnc = encrypted.secretEnc
          keyVersion = encrypted.keyVersion
        }

        const connRow: StoredConnectionRow = {
          connectionId,
          ownerScope: input.targetScope,
          ownerId: input.targetId,
          createdByAccountId: input.callerAccountId,
          provider: "custom_mcp",
          authKind: "bearer",
          displayName: input.displayName?.trim() || spec.title,
          accountLabel: `${input.authType}:${allowedHosts[0] ?? alias}`,
          grantedScopes: [],
          status: "connected",
          tokenEnc,
          keyVersion,
          connectedMs: now,
          updatedMs: now
        }
        yield* backend.upsertConnection(connRow)

        const openapiConfig: StoredOpenApiConfig = {
          version: 1,
          baseUrl: spec.baseUrl,
          allowedHosts,
          allowLoopback: input.allowLoopback === true,
          authType: input.authType,
          placements,
          ...(input.extraHeaders ? { extraHeaders: input.extraHeaders } : {}),
          ...(input.parameterDefaults ? { parameterDefaults: input.parameterDefaults } : {}),
          documentJson
        }
        const mountRow: StoredMountRow = {
          mountId,
          targetScope: input.targetScope,
          targetId: input.targetId,
          connectionId,
          provider: "custom_mcp",
          alias,
          displayName: input.displayName?.trim() || spec.title,
          visibility,
          accessMode,
          enabled: true,
          resourceFilterJson: JSON.stringify({
            kind: "generic",
            resourceId: OPENAPI_RESOURCE_ID,
            resourceName: input.displayName?.trim() || spec.title,
            openapiConfig
          }),
          createdByAccountId: input.callerAccountId,
          createdMs: now,
          updatedMs: now
        }
        yield* backend.upsertMount(mountRow)
        compiledCache.set(mountId, { updatedMs: now, spec })
        const hydrated = yield* hydrateMountRow(mountRow)
        if (!hydrated) {
          return yield* Effect.fail(
            new ScopedConnectorError("Failed to hydrate persisted OpenAPI connector.", 500, "upstream_error")
          )
        }
        return hydrated
      }),

    listForScope: (
      callerAccountId: string,
      targetScope: ConnectorScope,
      targetId: string
    ): Effect.Effect<ReadonlyArray<HydratedPersistedOpenApiConnector>, ScopedConnectorError> =>
      Effect.gen(function*() {
        const rows = yield* backend.listMountsByTarget(targetScope, targetId)
        const out: Array<HydratedPersistedOpenApiConnector> = []
        for (const row of rows) {
          if (row.visibility === "private" && row.createdByAccountId !== callerAccountId) continue
          const hydrated = yield* hydrateMountRow(row)
          if (hydrated) out.push(hydrated)
        }
        return out
      }),

    listEffectiveForContext: (params: {
      readonly accountId: string
      readonly projectId?: string | undefined
      readonly teamId?: string | undefined
    }): Effect.Effect<ReadonlyArray<HydratedPersistedOpenApiConnector>, ScopedConnectorError> =>
      Effect.gen(function*() {
        const out: Array<HydratedPersistedOpenApiConnector> = []
        const seenMountIds = new Set<string>()
        const pushIfEnabled = (item: HydratedPersistedOpenApiConnector | null) => {
          if (!item || !item.mount.enabled || seenMountIds.has(item.mount.mountId)) return
          seenMountIds.add(item.mount.mountId)
          out.push(item)
        }

        // 1. Project-scoped OpenAPI connectors
        if (params.projectId) {
          for (const row of yield* backend.listMountsByTarget("project", params.projectId)) {
            if (row.visibility === "private" && row.createdByAccountId !== params.accountId) continue
            pushIfEnabled(yield* hydrateMountRow(row))
          }
        }

        // 2. Team-scoped OpenAPI connectors (inherited by project unless overridden disabled)
        if (params.teamId) {
          const overrides = params.projectId
            ? yield* backend.listProjectOverrides(params.projectId)
            : []
          const disabledSet = new Set(overrides.filter((o) => !o.enabled).map((o) => o.teamMountId))
          for (const row of yield* backend.listMountsByTarget("team", params.teamId)) {
            if (disabledSet.has(row.mountId)) continue
            if (row.visibility === "private" && row.createdByAccountId !== params.accountId) continue
            pushIfEnabled(yield* hydrateMountRow(row, params.projectId ? params.teamId : undefined))
          }
        }

        // 3. Personal account-scoped OpenAPI connectors
        for (const row of yield* backend.listMountsByTarget("account", params.accountId)) {
          if (row.visibility === "private" && row.createdByAccountId !== params.accountId) continue
          pushIfEnabled(yield* hydrateMountRow(row))
        }

        return out
      }),

    getByMountId: (mountId: string): Effect.Effect<HydratedPersistedOpenApiConnector | null, ScopedConnectorError> =>
      Effect.gen(function*() {
        const row = yield* backend.getMount(mountId.trim())
        if (!row) return null
        return yield* hydrateMountRow(row)
      }),

    patch: (
      callerAccountId: string,
      mountId: string,
      patch: PatchPersistedOpenApiInput
    ): Effect.Effect<HydratedPersistedOpenApiConnector, ScopedConnectorError> =>
      Effect.gen(function*() {
        const existing = yield* backend.getMount(mountId.trim())
        if (!existing || !parseStoredOpenApiConfig(existing.resourceFilterJson)) {
          return yield* Effect.fail(new ScopedConnectorError("OpenAPI connector not found.", 404, "not_found"))
        }
        if (existing.targetScope === "account" && existing.targetId !== callerAccountId) {
          return yield* Effect.fail(new ScopedConnectorError("Forbidden.", 403, "forbidden"))
        }
        const visibility = patch.visibility ?? existing.visibility
        const accessMode: ConnectorAccessMode =
          visibility === "public" ? "read_only" : (patch.accessMode ?? existing.accessMode)
        if (visibility === "public" && patch.accessMode && patch.accessMode !== "read_only") {
          return yield* Effect.fail(
            new ScopedConnectorError("Public OpenAPI connectors must use accessMode='read_only'.", 400, "invalid_input")
          )
        }
        const updated: StoredMountRow = {
          ...existing,
          ...(patch.displayName !== undefined ? { displayName: patch.displayName.trim() } : {}),
          visibility,
          accessMode,
          enabled: patch.enabled ?? existing.enabled,
          updatedMs: Date.now()
        }
        yield* backend.upsertMount(updated)
        const hydrated = yield* hydrateMountRow(updated)
        if (!hydrated) {
          return yield* Effect.fail(new ScopedConnectorError("Failed hydrating updated connector.", 500, "upstream_error"))
        }
        return hydrated
      }),

    remove: (
      callerAccountId: string,
      mountId: string
    ): Effect.Effect<{ readonly deleted: boolean }, ScopedConnectorError> =>
      Effect.gen(function*() {
        const existing = yield* backend.getMount(mountId.trim())
        if (!existing || !parseStoredOpenApiConfig(existing.resourceFilterJson)) {
          return { deleted: false }
        }
        if (existing.targetScope === "account" && existing.targetId !== callerAccountId) {
          return yield* Effect.fail(new ScopedConnectorError("Forbidden.", 403, "forbidden"))
        }
        yield* backend.revokeConnectionCascade(existing.connectionId, Date.now())
        yield* backend.deleteMount(existing.mountId)
        compiledCache.delete(existing.mountId)
        return { deleted: true }
      }),

    resolveSecretFields: (
      mount: StoredMountRow
    ): Effect.Effect<Record<string, string>, ScopedConnectorError> =>
      Effect.gen(function*() {
        const conn = yield* backend.getConnection(mount.connectionId)
        if (!conn || conn.status !== "connected") {
          return yield* Effect.fail(
            new ScopedConnectorError("Underlying connector credential is disconnected or revoked.", 401, "not_connected")
          )
        }
        if (!conn.tokenEnc) return {}
        const parsed = yield* Effect.try({
          try: () =>
            decryptProviderSecret<unknown>(
              keyRing,
              { accountId: `${conn.ownerScope}:${conn.ownerId}`, providerAccountId: conn.connectionId },
              conn.tokenEnc
            ),
          catch: (err) =>
            new ScopedConnectorError(
              err instanceof Error ? err.message : String(err),
              500,
              "decrypt_failed"
            )
        })
        if (!isRecord(parsed)) return {}
        const out: Record<string, string> = {}
        for (const [k, v] of Object.entries(parsed)) {
          if (typeof v === "string") out[k] = v
        }
        return out
      })
  }
}
