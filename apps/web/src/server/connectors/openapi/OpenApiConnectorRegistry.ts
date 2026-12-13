import { Context, Effect, Layer } from "effect"
import { FetchHttpClient, HttpClient } from "effect/http"
import type {
  ConnectorAccessMode,
  ConnectorMountRecord,
  ConnectorScope,
  ScopedOAuthProviderKind
} from "@openagentsinc/shared/scoped-connectors.ts"
import { ConvexAdminClient, resolveConvexAdminEnv } from "../../ConvexAdminClient.ts"
import {
  buildProviderVaultKeyRingFromEnv,
  type ProviderVaultKeyRing
} from "../../ProviderVaultCrypto.ts"
import type { CredentialPlacement } from "../CredentialPlacement.ts"
import {
  makeConvexScopedConnectorBackend,
  makeMemoryScopedConnectorBackend,
  type ScopedConnectorBackend,
  type ScopedConnectorError
} from "../ScopedConnectorStore.ts"
import {
  deriveCredentialHandleKey,
  sealAuthInjection,
  sealDeclaredPlacements,
  wrapHttpClientWithSealedCredentials
} from "../SealedCredentialHandles.ts"
import {
  makeOpenApiConnectorPersistence,
  type OpenApiConnectorSummary,
  type PatchPersistedOpenApiInput,
  type PersistCustomOpenApiInput
} from "./OpenApiConnectorPersistence.ts"
import {
  compileOpenApiSpec,
  filterOperationsForAccessMode,
  type CompiledOpenApiOperation,
  type CompiledOpenApiSpec,
  type OpenApiCompileError,
  type OpenApiParameterDefaults
} from "./OpenApiCompiler.ts"
import {
  executeOpenApiOperation,
  OpenApiExecutionError,
  type OpenApiAuthInjection,
  type OpenApiExecutionResult
} from "./OpenApiExecutor.ts"

/**
 * Curated Built-In OpenAPI 3.1 Specs + Custom OpenAPI Connector Registry (#14676).
 *
 * Unlocks declarative REST tools for `SCOPED_OAUTH_PROVIDERS` (`slack`, `notion`,
 * `jira`, `figma`) and user/project-registered custom OpenAPI specs inside
 * `ProgressiveGateway` without hand-writing bespoke per-SaaS server adapters.
 *
 * Bespoke adapters (`GoogleDriveAdapter`, `DropboxAdapter`, `GmailAdapter`) remain
 * canonical where deep folder-jail / bidirectional file-sync semantics are needed.
 */

export interface BuiltinOpenApiProviderConfig {
  readonly provider: ScopedOAuthProviderKind
  readonly allowedHosts: ReadonlyArray<string>
  readonly extraHeaders?: Readonly<Record<string, string>> | undefined
  readonly document: Record<string, unknown>
}

export const BUILTIN_OPENAPI_PROVIDERS: Readonly<
  Partial<Record<ScopedOAuthProviderKind, BuiltinOpenApiProviderConfig>>
> = {
  slack: {
    provider: "slack",
    allowedHosts: ["slack.com"],
    document: {
      openapi: "3.1.0",
      info: { title: "Slack Web API", version: "1.0.0" },
      servers: [{ url: "https://slack.com/api" }],
      paths: {
        "/conversations.list": {
          get: {
            operationId: "channels.list",
            tags: ["channels"],
            summary: "List Slack channels in the workspace",
            parameters: [
              { name: "types", in: "query", schema: { type: "string", default: "public_channel,private_channel" } },
              { name: "limit", in: "query", schema: { type: "integer", default: 100 } },
              { name: "cursor", in: "query", schema: { type: "string" } }
            ],
            responses: { "200": { description: "Channel list", content: { "application/json": { schema: { type: "object" } } } } }
          }
        },
        "/conversations.history": {
          get: {
            operationId: "channels.history",
            tags: ["channels"],
            summary: "Read recent messages from a Slack channel",
            parameters: [
              { name: "channel", in: "query", required: true, schema: { type: "string" } },
              { name: "limit", in: "query", schema: { type: "integer", default: 50 } },
              { name: "cursor", in: "query", schema: { type: "string" } }
            ],
            responses: { "200": { description: "Message history", content: { "application/json": { schema: { type: "object" } } } } }
          }
        },
        "/conversations.replies": {
          get: {
            operationId: "channels.replies",
            tags: ["channels"],
            summary: "Read thread replies for a Slack message timestamp",
            parameters: [
              { name: "channel", in: "query", required: true, schema: { type: "string" } },
              { name: "ts", in: "query", required: true, schema: { type: "string" } },
              { name: "limit", in: "query", schema: { type: "integer", default: 50 } }
            ],
            responses: { "200": { description: "Thread replies", content: { "application/json": { schema: { type: "object" } } } } }
          }
        },
        "/chat.postMessage": {
          post: {
            operationId: "messages.post",
            tags: ["messages"],
            summary: "Post a message to a Slack channel or thread",
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["channel", "text"],
                    properties: {
                      channel: { type: "string" },
                      text: { type: "string" },
                      thread_ts: { type: "string" }
                    }
                  }
                }
              }
            },
            responses: { "200": { description: "Posted message", content: { "application/json": { schema: { type: "object" } } } } }
          }
        },
        "/users.info": {
          get: {
            operationId: "users.get",
            tags: ["users"],
            summary: "Fetch Slack user profile information by user ID",
            parameters: [{ name: "user", in: "query", required: true, schema: { type: "string" } }],
            responses: { "200": { description: "User profile", content: { "application/json": { schema: { type: "object" } } } } }
          }
        }
      }
    }
  },
  notion: {
    provider: "notion",
    allowedHosts: ["api.notion.com"],
    extraHeaders: { "Notion-Version": "2022-06-28" },
    document: {
      openapi: "3.1.0",
      info: { title: "Notion API", version: "2022-06-28" },
      servers: [{ url: "https://api.notion.com/v1" }],
      paths: {
        "/pages/{page_id}": {
          get: {
            operationId: "pages.get",
            tags: ["pages"],
            summary: "Retrieve a Notion page by ID",
            parameters: [{ name: "page_id", in: "path", required: true, schema: { type: "string" } }],
            responses: { "200": { description: "Page object", content: { "application/json": { schema: { type: "object" } } } } }
          },
          patch: {
            operationId: "pages.update",
            tags: ["pages"],
            summary: "Update properties or archive status of a Notion page",
            parameters: [{ name: "page_id", in: "path", required: true, schema: { type: "string" } }],
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      properties: { type: "object" },
                      archived: { type: "boolean" }
                    }
                  }
                }
              }
            },
            responses: { "200": { description: "Updated page", content: { "application/json": { schema: { type: "object" } } } } }
          }
        },
        "/pages": {
          post: {
            operationId: "pages.create",
            tags: ["pages"],
            summary: "Create a new Notion page under a parent page or database",
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["parent", "properties"],
                    properties: {
                      parent: { type: "object" },
                      properties: { type: "object" },
                      children: { type: "array", items: { type: "object" } }
                    }
                  }
                }
              }
            },
            responses: { "200": { description: "Created page", content: { "application/json": { schema: { type: "object" } } } } }
          }
        },
        "/blocks/{block_id}/children": {
          get: {
            operationId: "blocks.listChildren",
            tags: ["blocks"],
            summary: "List child blocks of a Notion page or block",
            parameters: [
              { name: "block_id", in: "path", required: true, schema: { type: "string" } },
              { name: "page_size", in: "query", schema: { type: "integer", default: 50 } },
              { name: "start_cursor", in: "query", schema: { type: "string" } }
            ],
            responses: { "200": { description: "Block children", content: { "application/json": { schema: { type: "object" } } } } }
          },
          patch: {
            operationId: "blocks.appendChildren",
            tags: ["blocks"],
            summary: "Append new child blocks to a Notion page or block",
            parameters: [{ name: "block_id", in: "path", required: true, schema: { type: "string" } }],
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["children"],
                    properties: { children: { type: "array", items: { type: "object" } } }
                  }
                }
              }
            },
            responses: { "200": { description: "Appended blocks", content: { "application/json": { schema: { type: "object" } } } } }
          }
        }
      }
    }
  },
  jira: {
    provider: "jira",
    allowedHosts: ["api.atlassian.com"],
    document: {
      openapi: "3.1.0",
      info: { title: "Jira Cloud REST API v3", version: "3.0.0" },
      servers: [{ url: "https://api.atlassian.com/ex/jira" }],
      paths: {
        "/{cloudId}/rest/api/3/search/jql": {
          get: {
            operationId: "issues.search",
            tags: ["issues"],
            summary: "Search Jira issues using JQL",
            parameters: [
              { name: "cloudId", in: "path", required: true, schema: { type: "string" } },
              { name: "jql", in: "query", required: true, schema: { type: "string" } },
              { name: "maxResults", in: "query", schema: { type: "integer", default: 25 } }
            ],
            responses: { "200": { description: "Matching issues", content: { "application/json": { schema: { type: "object" } } } } }
          }
        },
        "/{cloudId}/rest/api/3/issue/{issueIdOrKey}": {
          get: {
            operationId: "issues.get",
            tags: ["issues"],
            summary: "Retrieve a Jira issue by key or ID",
            parameters: [
              { name: "cloudId", in: "path", required: true, schema: { type: "string" } },
              { name: "issueIdOrKey", in: "path", required: true, schema: { type: "string" } }
            ],
            responses: { "200": { description: "Issue details", content: { "application/json": { schema: { type: "object" } } } } }
          }
        },
        "/{cloudId}/rest/api/3/issue": {
          post: {
            operationId: "issues.create",
            tags: ["issues"],
            summary: "Create a new Jira issue",
            parameters: [{ name: "cloudId", in: "path", required: true, schema: { type: "string" } }],
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["fields"],
                    properties: { fields: { type: "object" } }
                  }
                }
              }
            },
            responses: { "201": { description: "Created issue", content: { "application/json": { schema: { type: "object" } } } } }
          }
        },
        "/{cloudId}/rest/api/3/project": {
          get: {
            operationId: "projects.list",
            tags: ["projects"],
            summary: "List Jira projects visible to the account",
            parameters: [{ name: "cloudId", in: "path", required: true, schema: { type: "string" } }],
            responses: { "200": { description: "Project list", content: { "application/json": { schema: { type: "array", items: { type: "object" } } } } } }
          }
        }
      }
    }
  },
  figma: {
    provider: "figma",
    allowedHosts: ["api.figma.com"],
    document: {
      openapi: "3.1.0",
      info: { title: "Figma REST API", version: "1.0.0" },
      servers: [{ url: "https://api.figma.com/v1" }],
      paths: {
        "/files/{file_key}": {
          get: {
            operationId: "files.get",
            tags: ["files"],
            summary: "Retrieve a Figma file document tree",
            parameters: [
              { name: "file_key", in: "path", required: true, schema: { type: "string" } },
              { name: "depth", in: "query", schema: { type: "integer" } }
            ],
            responses: { "200": { description: "Figma file", content: { "application/json": { schema: { type: "object" } } } } }
          }
        },
        "/files/{file_key}/comments": {
          get: {
            operationId: "comments.list",
            tags: ["comments"],
            summary: "List comments on a Figma file",
            parameters: [{ name: "file_key", in: "path", required: true, schema: { type: "string" } }],
            responses: { "200": { description: "Comments", content: { "application/json": { schema: { type: "object" } } } } }
          },
          post: {
            operationId: "comments.post",
            tags: ["comments"],
            summary: "Post a comment on a Figma file",
            parameters: [{ name: "file_key", in: "path", required: true, schema: { type: "string" } }],
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["message"],
                    properties: {
                      message: { type: "string" },
                      comment_id: { type: "string" }
                    }
                  }
                }
              }
            },
            responses: { "200": { description: "Posted comment", content: { "application/json": { schema: { type: "object" } } } } }
          }
        }
      }
    }
  }
}

export interface CustomOpenApiConnectorInput {
  readonly alias: string
  readonly displayName?: string | undefined
  readonly projectId?: string | undefined
  readonly document: unknown
  readonly baseUrl?: string | undefined
  readonly accessMode?: ConnectorAccessMode | undefined
  readonly allowedHosts?: ReadonlyArray<string> | undefined
  readonly allowLoopback?: boolean | undefined
  readonly auth?: OpenApiAuthInjection | undefined
  readonly placements?: ReadonlyArray<CredentialPlacement> | undefined
  readonly secretFields?: Readonly<Record<string, string>> | undefined
  readonly extraHeaders?: Readonly<Record<string, string>> | undefined
  readonly parameterDefaults?: OpenApiParameterDefaults | undefined
  readonly includePaths?: ReadonlyArray<string> | undefined
  readonly excludePaths?: ReadonlyArray<string> | undefined
}

export interface RegisteredCustomOpenApiConnector {
  readonly id: string
  readonly accountId: string
  readonly projectId?: string | undefined
  readonly alias: string
  readonly displayName: string
  readonly accessMode: ConnectorAccessMode
  readonly spec: CompiledOpenApiSpec
  readonly allowedHosts: ReadonlyArray<string>
  readonly allowLoopback: boolean
  readonly auth?: OpenApiAuthInjection | undefined
  readonly placements?: ReadonlyArray<CredentialPlacement> | undefined
  readonly secretFields?: Readonly<Record<string, string>> | undefined
  readonly extraHeaders?: Readonly<Record<string, string>> | undefined
  readonly parameterDefaults?: OpenApiParameterDefaults | undefined
}

export interface IndexedOpenApiToolDescriptor {
  readonly kind: "mount" | "custom" | "persisted"
  readonly namespace: string
  readonly path: string
  readonly operation: CompiledOpenApiOperation
  readonly accessMode: ConnectorAccessMode
  readonly mountId?: string | undefined
  readonly provider?: ScopedOAuthProviderKind | undefined
  readonly customId?: string | undefined
}

export interface OpenApiConnectorRegistryApi {
  readonly getBuiltinProviderSpec: (
    provider: ScopedOAuthProviderKind
  ) => Effect.Effect<CompiledOpenApiSpec | null>
  readonly registerCustomConnector: (
    accountId: string,
    input: CustomOpenApiConnectorInput
  ) => Effect.Effect<RegisteredCustomOpenApiConnector, OpenApiCompileError>
  readonly unregisterCustomConnector: (accountId: string, alias: string) => Effect.Effect<boolean>
  readonly createPersistedConnector: (
    input: PersistCustomOpenApiInput
  ) => Effect.Effect<OpenApiConnectorSummary, ScopedConnectorError>
  readonly listPersistedConnectors: (params: {
    readonly callerAccountId: string
    readonly targetScope: ConnectorScope
    readonly targetId: string
  }) => Effect.Effect<ReadonlyArray<OpenApiConnectorSummary>, ScopedConnectorError>
  readonly getPersistedConnector: (
    mountId: string
  ) => Effect.Effect<OpenApiConnectorSummary | null, ScopedConnectorError>
  readonly patchPersistedConnector: (
    callerAccountId: string,
    mountId: string,
    patch: PatchPersistedOpenApiInput
  ) => Effect.Effect<OpenApiConnectorSummary, ScopedConnectorError>
  readonly deletePersistedConnector: (
    callerAccountId: string,
    mountId: string
  ) => Effect.Effect<{ readonly deleted: boolean }, ScopedConnectorError>
  readonly listToolsForContext: (params: {
    readonly accountId: string
    readonly projectId?: string | undefined
    readonly teamId?: string | undefined
    readonly liveMounts?: ReadonlyArray<ConnectorMountRecord> | undefined
  }) => Effect.Effect<ReadonlyArray<IndexedOpenApiToolDescriptor>>
  readonly invokeCustomTool: (params: {
    readonly accountId: string
    readonly customId: string
    readonly operationName: string
    readonly input: Record<string, unknown>
  }) => Effect.Effect<OpenApiExecutionResult, OpenApiExecutionError>
  readonly invokePersistedTool: (params: {
    readonly callerAccountId: string
    readonly mountId: string
    readonly operationName: string
    readonly input: Record<string, unknown>
  }) => Effect.Effect<OpenApiExecutionResult, OpenApiExecutionError>
  readonly invokeMountTool: (params: {
    readonly mount: ConnectorMountRecord
    readonly accessToken: string
    readonly operationName: string
    readonly input: Record<string, unknown>
    readonly baseUrlOverride?: string | undefined
    readonly allowLoopback?: boolean | undefined
  }) => Effect.Effect<OpenApiExecutionResult, OpenApiExecutionError>
}

export const sanitizeOpenApiAlias = (raw: string): string =>
  raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "openapi"

export class OpenApiConnectorRegistry extends Context.Service<
  OpenApiConnectorRegistry,
  OpenApiConnectorRegistryApi
>()("openagents/connectors/OpenApiConnectorRegistry") {
  static readonly make = (options?: {
    readonly httpClient?: HttpClient.HttpClient | undefined
    readonly keyRing?: ProviderVaultKeyRing | undefined
    readonly backend?: ScopedConnectorBackend | undefined
  }): OpenApiConnectorRegistryApi => {
    const builtinCache = new Map<ScopedOAuthProviderKind, CompiledOpenApiSpec>()
    const customByAccount = new Map<string, Map<string, RegisteredCustomOpenApiConnector>>()
    const resolvedKeyRing = options?.keyRing ?? buildProviderVaultKeyRingFromEnv()
    const persistence = makeOpenApiConnectorPersistence(
      options?.backend ?? makeMemoryScopedConnectorBackend(),
      resolvedKeyRing
    )
    let cachedHandleKey: CryptoKey | undefined

    const getHandleKey = (): Effect.Effect<CryptoKey> =>
      cachedHandleKey
        ? Effect.succeed(cachedHandleKey)
        : deriveCredentialHandleKey(resolvedKeyRing).pipe(
            Effect.tap((k) => Effect.sync(() => { cachedHandleKey = k }))
          )

    const runWithSealedClient = <A, E>(
      allowLoopback: boolean,
      eff: (handleKey: CryptoKey) => Effect.Effect<A, E, HttpClient.HttpClient>
    ): Effect.Effect<A, E> =>
      Effect.gen(function*() {
        const handleKey = yield* getHandleKey()
        const innerClient = options?.httpClient
          ? options.httpClient
          : yield* Effect.provide(HttpClient.HttpClient, FetchHttpClient.layer)
        const sealedClient = wrapHttpClientWithSealedCredentials(innerClient, {
          key: handleKey,
          allowLoopback
        })
        return yield* eff(handleKey).pipe(
          Effect.provideService(HttpClient.HttpClient, sealedClient)
        )
      })

    const getBuiltinSpec = (
      provider: ScopedOAuthProviderKind
    ): Effect.Effect<CompiledOpenApiSpec | null> =>
      Effect.gen(function*() {
        const cached = builtinCache.get(provider)
        if (cached) return cached
        const cfg = BUILTIN_OPENAPI_PROVIDERS[provider]
        if (!cfg) return null
        const compiled = yield* compileOpenApiSpec(cfg.document).pipe(Effect.orElseSucceed(() => null))
        if (compiled) builtinCache.set(provider, compiled)
        return compiled
      })

    return {
      getBuiltinProviderSpec: getBuiltinSpec,

      registerCustomConnector: (accountId, input) =>
        Effect.gen(function*() {
          const alias = sanitizeOpenApiAlias(input.alias)
          const spec = yield* compileOpenApiSpec(input.document, {
            baseUrl: input.baseUrl,
            parameterDefaults: input.parameterDefaults,
            includePaths: input.includePaths,
            excludePaths: input.excludePaths
          })
          const derivedHost = (() => {
            try {
              return [new URL(spec.baseUrl).hostname.toLowerCase()]
            } catch {
              return []
            }
          })()
          const entry: RegisteredCustomOpenApiConnector = {
            id: `oapi_${accountId}_${alias}`,
            accountId,
            ...(input.projectId ? { projectId: input.projectId } : {}),
            alias,
            displayName: input.displayName?.trim() || spec.title,
            accessMode: input.accessMode ?? "read_write",
            spec,
            allowedHosts:
              input.allowedHosts && input.allowedHosts.length > 0
                ? input.allowedHosts
                : derivedHost,
            allowLoopback: input.allowLoopback === true,
            ...(input.auth ? { auth: input.auth } : {}),
            ...(input.placements ? { placements: input.placements } : {}),
            ...(input.secretFields ? { secretFields: input.secretFields } : {}),
            ...(input.extraHeaders ? { extraHeaders: input.extraHeaders } : {}),
            ...(input.parameterDefaults ? { parameterDefaults: input.parameterDefaults } : {})
          }
          let bucket = customByAccount.get(accountId)
          if (!bucket) {
            bucket = new Map()
            customByAccount.set(accountId, bucket)
          }
          bucket.set(alias, entry)
          return entry
        }),

      unregisterCustomConnector: (accountId, alias) =>
        Effect.sync(() => {
          const bucket = customByAccount.get(accountId)
          if (!bucket) return false
          return bucket.delete(sanitizeOpenApiAlias(alias))
        }),

      createPersistedConnector: (input) =>
        persistence.create(input).pipe(Effect.map((h) => h.summary)),

      listPersistedConnectors: ({ callerAccountId, targetScope, targetId }) =>
        persistence
          .listForScope(callerAccountId, targetScope, targetId)
          .pipe(Effect.map((items) => items.map((h) => h.summary))),

      getPersistedConnector: (mountId) =>
        persistence.getByMountId(mountId).pipe(Effect.map((h) => (h ? h.summary : null))),

      patchPersistedConnector: (callerAccountId, mountId, patch) =>
        persistence.patch(callerAccountId, mountId, patch).pipe(Effect.map((h) => h.summary)),

      deletePersistedConnector: (callerAccountId, mountId) =>
        persistence.remove(callerAccountId, mountId),

      listToolsForContext: ({ accountId, projectId, teamId, liveMounts }) =>
        Effect.gen(function*() {
          const out: Array<IndexedOpenApiToolDescriptor> = []
          const usedNamespaces = new Set<string>()

          // 1. Live connected scoped mounts for built-in OpenAPI providers (zero phantom tools!)
          for (const mount of liveMounts ?? []) {
            if (!mount.liveToolsMounted || !mount.enabled) continue
            const spec = yield* getBuiltinSpec(mount.provider)
            if (!spec) continue
            const ns = sanitizeOpenApiAlias(mount.alias || mount.provider)
            const allowedOps = filterOperationsForAccessMode(spec.operations, mount.accessMode)
            for (const op of allowedOps) {
              out.push({
                kind: "mount",
                namespace: ns,
                path: `${ns}.${op.name}`,
                operation: op,
                accessMode: mount.accessMode,
                mountId: mount.mountId,
                provider: mount.provider
              })
            }
            usedNamespaces.add(ns)
          }

          // 2. Persisted Custom OpenAPI connectors (Project -> inherited Team -> Personal)
          const persistedItems = yield* persistence
            .listEffectiveForContext({ accountId, projectId, teamId })
            .pipe(Effect.orElseSucceed(() => []))
          for (const item of persistedItems) {
            const ns = item.summary.alias
            const allowedOps = filterOperationsForAccessMode(
              item.spec.operations,
              item.mount.accessMode
            )
            for (const op of allowedOps) {
              out.push({
                kind: "persisted",
                namespace: ns,
                path: `${ns}.${op.name}`,
                operation: op,
                accessMode: item.mount.accessMode,
                mountId: item.mount.mountId
              })
            }
            usedNamespaces.add(ns)
          }

          // 3. In-memory custom OpenAPI connectors for this account (and matching projectId if scoped)
          const bucket = customByAccount.get(accountId)
          if (bucket) {
            for (const custom of bucket.values()) {
              if (custom.projectId && projectId && custom.projectId !== projectId) continue
              if (custom.projectId && !projectId) continue
              const ns = custom.alias
              const allowedOps = filterOperationsForAccessMode(
                custom.spec.operations,
                custom.accessMode
              )
              for (const op of allowedOps) {
                out.push({
                  kind: "custom",
                  namespace: ns,
                  path: `${ns}.${op.name}`,
                  operation: op,
                  accessMode: custom.accessMode,
                  customId: custom.id
                })
              }
            }
          }

          return out
        }),

      invokeCustomTool: ({ accountId, customId, operationName, input }) =>
        Effect.gen(function*() {
          const bucket = customByAccount.get(accountId)
          const entry = bucket
            ? Array.from(bucket.values()).find((c) => c.id === customId)
            : undefined
          if (!entry) {
            return yield* Effect.fail(
              new OpenApiExecutionError({
                code: "invalid_input",
                status: 404,
                message: `Custom OpenAPI connector '${customId}' not found for account.`,
                retryable: false
              })
            )
          }
          const op = entry.spec.operations.find((o) => o.name === operationName)
          if (!op) {
            return yield* Effect.fail(
              new OpenApiExecutionError({
                code: "invalid_input",
                status: 404,
                message: `Operation '${operationName}' not found on OpenAPI connector '${entry.alias}'.`,
                retryable: false
              })
            )
          }
          return yield* runWithSealedClient(entry.allowLoopback, (handleKey) =>
            Effect.gen(function*() {
              let sealedAuth: OpenApiAuthInjection | undefined
              if (entry.placements && entry.secretFields) {
                sealedAuth = yield* sealDeclaredPlacements(handleKey, {
                  connectorId: entry.id,
                  connectionId: entry.id,
                  provider: entry.alias,
                  allowedHosts: entry.allowedHosts,
                  placements: entry.placements,
                  fields: entry.secretFields
                }).pipe(
                  Effect.mapError((err) =>
                    new OpenApiExecutionError({
                      code: "network_refused",
                      status: 403,
                      message: err.message,
                      retryable: false,
                      provider: entry.alias
                    })
                  )
                )
              } else if (entry.auth) {
                sealedAuth = yield* sealAuthInjection(handleKey, {
                  connectorId: entry.id,
                  connectionId: entry.id,
                  provider: entry.alias,
                  allowedHosts: entry.allowedHosts,
                  headers: entry.auth.headers,
                  query: entry.auth.query
                }).pipe(
                  Effect.mapError((err) =>
                    new OpenApiExecutionError({
                      code: "network_refused",
                      status: 403,
                      message: err.message,
                      retryable: false,
                      provider: entry.alias
                    })
                  )
                )
              }
              return yield* executeOpenApiOperation({
                baseUrl: entry.spec.baseUrl,
                operation: op,
                input,
                accessMode: entry.accessMode,
                provider: entry.alias,
                parameterDefaults: entry.parameterDefaults,
                auth: sealedAuth,
                extraHeaders: entry.extraHeaders,
                allowedHosts: entry.allowedHosts,
                allowLoopback: entry.allowLoopback
              })
            })
          )
        }),

      invokePersistedTool: ({ callerAccountId, mountId, operationName, input }) =>
        Effect.gen(function*() {
          const hydrated = yield* persistence.getByMountId(mountId).pipe(
            Effect.mapError((err) =>
              new OpenApiExecutionError({
                code: "invalid_input",
                status: err.status,
                message: err.message,
                retryable: false
              })
            )
          )
          if (!hydrated || !hydrated.mount.enabled) {
            return yield* Effect.fail(
              new OpenApiExecutionError({
                code: "invalid_input",
                status: 404,
                message: `Persisted OpenAPI connector '${mountId}' not found or disabled.`,
                retryable: false
              })
            )
          }
          if (
            hydrated.mount.visibility === "private" &&
            hydrated.mount.createdByAccountId !== callerAccountId
          ) {
            return yield* Effect.fail(
              new OpenApiExecutionError({
                code: "network_refused",
                status: 403,
                message: "Forbidden access to private OpenAPI connector.",
                retryable: false
              })
            )
          }
          const op = hydrated.spec.operations.find((o) => o.name === operationName)
          if (!op) {
            return yield* Effect.fail(
              new OpenApiExecutionError({
                code: "invalid_input",
                status: 404,
                message: `Operation '${operationName}' not found on connector '${hydrated.summary.alias}'.`,
                retryable: false,
                provider: hydrated.summary.alias
              })
            )
          }
          const secretFields = yield* persistence.resolveSecretFields(hydrated.mount).pipe(
            Effect.mapError((err) =>
              new OpenApiExecutionError({
                code: "oauth_exchange_failed",
                status: err.status,
                message: err.message,
                retryable: false,
                provider: hydrated.summary.alias
              })
            )
          )
          return yield* runWithSealedClient(hydrated.config.allowLoopback, (handleKey) =>
            Effect.gen(function*() {
              const sealedAuth =
                hydrated.config.placements.length > 0
                  ? yield* sealDeclaredPlacements(handleKey, {
                      connectorId: hydrated.mount.mountId,
                      connectionId: hydrated.mount.connectionId,
                      provider: hydrated.summary.alias,
                      allowedHosts: hydrated.config.allowedHosts,
                      placements: hydrated.config.placements,
                      fields: secretFields
                    }).pipe(
                      Effect.mapError((err) =>
                        new OpenApiExecutionError({
                          code: "network_refused",
                          status: 403,
                          message: err.message,
                          retryable: false,
                          provider: hydrated.summary.alias
                        })
                      )
                    )
                  : undefined
              return yield* executeOpenApiOperation({
                baseUrl: hydrated.config.baseUrl,
                operation: op,
                input,
                accessMode: hydrated.mount.accessMode,
                provider: hydrated.summary.alias,
                parameterDefaults: hydrated.config.parameterDefaults,
                auth: sealedAuth,
                extraHeaders: hydrated.config.extraHeaders,
                allowedHosts: hydrated.config.allowedHosts,
                allowLoopback: hydrated.config.allowLoopback
              })
            })
          )
        }),

      invokeMountTool: ({
        mount,
        accessToken,
        operationName,
        input,
        baseUrlOverride,
        allowLoopback
      }) =>
        Effect.gen(function*() {
          const cfg = BUILTIN_OPENAPI_PROVIDERS[mount.provider]
          const spec = yield* getBuiltinSpec(mount.provider)
          if (!cfg || !spec) {
            return yield* Effect.fail(
              new OpenApiExecutionError({
                code: "invalid_input",
                status: 404,
                message: `No built-in OpenAPI specification registered for provider '${mount.provider}'.`,
                retryable: false,
                provider: mount.provider
              })
            )
          }
          const op = spec.operations.find((o) => o.name === operationName)
          if (!op) {
            return yield* Effect.fail(
              new OpenApiExecutionError({
                code: "invalid_input",
                status: 404,
                message: `Operation '${operationName}' not found on provider '${mount.provider}'.`,
                retryable: false,
                provider: mount.provider
              })
            )
          }
          const targetBaseUrl = baseUrlOverride ?? spec.baseUrl
          const targetHosts = allowLoopback
            ? (() => {
                try {
                  return [new URL(targetBaseUrl).hostname.toLowerCase()]
                } catch {
                  return cfg.allowedHosts
                }
              })()
            : cfg.allowedHosts
          return yield* runWithSealedClient(allowLoopback === true, (handleKey) =>
            Effect.gen(function*() {
              const sealedAuth = yield* sealAuthInjection(handleKey, {
                connectorId: mount.mountId,
                connectionId: mount.connectionId,
                provider: mount.provider,
                allowedHosts: targetHosts,
                headers: { authorization: `Bearer ${accessToken}` }
              }).pipe(
                Effect.mapError((err) =>
                  new OpenApiExecutionError({
                    code: "network_refused",
                    status: 403,
                    message: err.message,
                    retryable: false,
                    provider: mount.provider
                  })
                )
              )
              return yield* executeOpenApiOperation({
                baseUrl: targetBaseUrl,
                operation: op,
                input,
                accessMode: mount.accessMode,
                provider: mount.provider,
                auth: sealedAuth,
                extraHeaders: cfg.extraHeaders,
                allowedHosts: allowLoopback ? undefined : cfg.allowedHosts,
                allowLoopback: allowLoopback === true
              })
            })
          )
        })
    }
  }

  static readonly layerMemory = Layer.sync(OpenApiConnectorRegistry, () =>
    OpenApiConnectorRegistry.make()
  )

  static readonly layerFromEnv: Layer.Layer<OpenApiConnectorRegistry> = Layer.sync(
    OpenApiConnectorRegistry,
    () => {
      const convexEnv = resolveConvexAdminEnv()
      const backend = convexEnv
        ? makeConvexScopedConnectorBackend(ConvexAdminClient.make(convexEnv))
        : makeMemoryScopedConnectorBackend()
      return OpenApiConnectorRegistry.make({ backend })
    }
  )
}
