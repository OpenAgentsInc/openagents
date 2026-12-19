/**
 * Typed ACP Skills extension protocol constants, Effect v4 Schemas, and
 * bidirectional JSON-RPC 2.0 request/notification helpers (`#14876` CS-07).
 *
 * Methods:
 *   - `skills/list` (client -> server request)
 *   - `skills/config/write` (client -> server request)
 *   - `skills/extraRoots/set` (client -> server request)
 *   - `skills/changed` (server -> client notification)
 */
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { AcpProtocolError, type AcpError } from "./errors.ts"
import type { AcpRpcConnection, AcpRpcRequestOptions } from "./rpc.ts"

export const ACP_SKILLS_METHODS = {
  list: "skills/list",
  configWrite: "skills/config/write",
  config_write: "skills/config/write",
  extraRootsSet: "skills/extraRoots/set",
  extra_roots_set: "skills/extraRoots/set",
  changed: "skills/changed",
  skills_list: "skills/list",
  skills_config_write: "skills/config/write",
  skills_extra_roots_set: "skills/extraRoots/set",
  skills_changed: "skills/changed"
} as const

export type AcpSkillsMethod = (typeof ACP_SKILLS_METHODS)[keyof typeof ACP_SKILLS_METHODS]

// ---- Shared Value Schemas ----

export const AcpSkillScopeSchema = Schema.Literals(["workspace", "global"])
export type AcpSkillScope = typeof AcpSkillScopeSchema.Type

export const AcpSkillSourceSchema = Schema.Literals([
  "workspace",
  "admin",
  "global",
  "plugin",
  "bundled"
])
export type AcpSkillSource = typeof AcpSkillSourceSchema.Type

export const AcpSkillContextModeSchema = Schema.Literals(["inline", "fork"])
export type AcpSkillContextMode = typeof AcpSkillContextModeSchema.Type

export const AcpSkillConfigScopeSchema = Schema.Literals(["user", "project", "local"])
export type AcpSkillConfigScope = typeof AcpSkillConfigScopeSchema.Type

export interface AcpSkillDiagnostic {
  readonly code: string
  readonly message: string
  readonly skillPath?: string | undefined
  readonly sidecarPath?: string | undefined
}

export const AcpSkillDiagnosticSchema = Schema.Struct({
  code: Schema.String,
  message: Schema.String,
  skillPath: Schema.optional(Schema.String),
  sidecarPath: Schema.optional(Schema.String)
})

export interface AcpSkillInterfaceMetadata {
  readonly displayName?: string | undefined
  readonly shortDescription?: string | undefined
  readonly iconSmall?: string | undefined
  readonly iconLarge?: string | undefined
  readonly brandColor?: string | undefined
  readonly defaultPrompt?: string | undefined
}

export const AcpSkillInterfaceMetadataSchema = Schema.Struct({
  displayName: Schema.optional(Schema.String),
  shortDescription: Schema.optional(Schema.String),
  iconSmall: Schema.optional(Schema.String),
  iconLarge: Schema.optional(Schema.String),
  brandColor: Schema.optional(Schema.String),
  defaultPrompt: Schema.optional(Schema.String)
})

export interface AcpSkillPolicyMetadata {
  readonly allowImplicitInvocation?: boolean | undefined
  readonly products?: ReadonlyArray<string> | undefined
}

export const AcpSkillPolicyMetadataSchema = Schema.Struct({
  allowImplicitInvocation: Schema.optional(Schema.Boolean),
  products: Schema.optional(Schema.Array(Schema.String))
})

export interface AcpSkillToolDependency {
  readonly type: string
  readonly value: string
  readonly description?: string | undefined
  readonly transport?: string | undefined
  readonly command?: string | undefined
  readonly url?: string | undefined
  readonly oauth?: { readonly callbackPort?: number | undefined } | undefined
}

export const AcpSkillToolDependencySchema = Schema.Struct({
  type: Schema.String,
  value: Schema.String,
  description: Schema.optional(Schema.String),
  transport: Schema.optional(Schema.String),
  command: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
  oauth: Schema.optional(
    Schema.Struct({
      callbackPort: Schema.optional(Schema.Number)
    })
  )
})

export interface AcpSkillSidecarMetadata {
  readonly interface?: AcpSkillInterfaceMetadata | undefined
  readonly policy?: AcpSkillPolicyMetadata | undefined
  readonly dependencies?: {
    readonly tools?: ReadonlyArray<AcpSkillToolDependency> | undefined
  } | undefined
}

export const AcpSkillSidecarMetadataSchema = Schema.Struct({
  interface: Schema.optional(AcpSkillInterfaceMetadataSchema),
  policy: Schema.optional(AcpSkillPolicyMetadataSchema),
  dependencies: Schema.optional(
    Schema.Struct({
      tools: Schema.optional(Schema.Array(AcpSkillToolDependencySchema))
    })
  )
})

export interface AcpSkillSummary {
  readonly name: string
  readonly description: string
  readonly shortDescription?: string | undefined
  readonly displayName?: string | undefined
  readonly skillPath: string
  readonly scope: AcpSkillScope
  readonly source: AcpSkillSource
  readonly sourceDir: string
  readonly enabled: boolean
  readonly disableModelInvocation?: boolean | undefined
  readonly userInvocable?: boolean | undefined
  readonly context?: AcpSkillContextMode | undefined
  readonly argumentHint?: string | undefined
  readonly whenToUse?: string | undefined
  readonly paths?: ReadonlyArray<string> | undefined
  readonly sidecar?: AcpSkillSidecarMetadata | undefined
}

export const AcpSkillSummarySchema = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  shortDescription: Schema.optional(Schema.String),
  displayName: Schema.optional(Schema.String),
  skillPath: Schema.String,
  scope: AcpSkillScopeSchema,
  source: AcpSkillSourceSchema,
  sourceDir: Schema.String,
  enabled: Schema.Boolean,
  disableModelInvocation: Schema.optional(Schema.Boolean),
  userInvocable: Schema.optional(Schema.Boolean),
  context: Schema.optional(AcpSkillContextModeSchema),
  argumentHint: Schema.optional(Schema.String),
  whenToUse: Schema.optional(Schema.String),
  paths: Schema.optional(Schema.Array(Schema.String)),
  sidecar: Schema.optional(AcpSkillSidecarMetadataSchema)
})

// ---- `skills/list` ----

export interface AcpSkillsListRequest {
  readonly cwd?: string | undefined
  readonly forceReload?: boolean | undefined
  readonly extraRoots?: ReadonlyArray<string> | undefined
  readonly includeDisabled?: boolean | undefined
}

export const AcpSkillsListRequestSchema = Schema.Struct({
  cwd: Schema.optional(Schema.String),
  forceReload: Schema.optional(Schema.Boolean),
  extraRoots: Schema.optional(Schema.Array(Schema.String)),
  includeDisabled: Schema.optional(Schema.Boolean)
})

export interface AcpSkillsListResponse {
  readonly skills: ReadonlyArray<AcpSkillSummary>
  readonly warnings: ReadonlyArray<AcpSkillDiagnostic>
  readonly roots: ReadonlyArray<string>
}

export const AcpSkillsListResponseSchema = Schema.Struct({
  skills: Schema.Array(AcpSkillSummarySchema),
  warnings: Schema.Array(AcpSkillDiagnosticSchema),
  roots: Schema.Array(Schema.String)
})

// ---- `skills/config/write` ----

export interface AcpSkillEnableRule {
  readonly name?: string | undefined
  readonly path?: string | undefined
  readonly enabled: boolean
}

export const AcpSkillEnableRuleSchema = Schema.Struct({
  name: Schema.optional(Schema.String),
  path: Schema.optional(Schema.String),
  enabled: Schema.Boolean
})

export interface AcpSkillsConfigWriteRequest {
  readonly cwd?: string | undefined
  readonly scope: AcpSkillConfigScope
  readonly rule: AcpSkillEnableRule
}

export const AcpSkillsConfigWriteRequestSchema = Schema.Struct({
  cwd: Schema.optional(Schema.String),
  scope: AcpSkillConfigScopeSchema,
  rule: AcpSkillEnableRuleSchema
})

export interface AcpSkillsConfigWriteResponse {
  readonly effectiveEnabled: boolean
  readonly writtenPath: string
}

export const AcpSkillsConfigWriteResponseSchema = Schema.Struct({
  effectiveEnabled: Schema.Boolean,
  writtenPath: Schema.String
})

// ---- `skills/extraRoots/set` ----

export interface AcpSkillsExtraRootsSetRequest {
  readonly cwd?: string | undefined
  readonly roots: ReadonlyArray<string>
}

export const AcpSkillsExtraRootsSetRequestSchema = Schema.Struct({
  cwd: Schema.optional(Schema.String),
  roots: Schema.Array(Schema.String)
})

export interface AcpSkillsExtraRootsSetResponse {
  readonly roots: ReadonlyArray<string>
}

export const AcpSkillsExtraRootsSetResponseSchema = Schema.Struct({
  roots: Schema.Array(Schema.String)
})

// ---- `skills/changed` (Server -> Client Notification) ----

export interface AcpSkillsChangedNotification {
  readonly cwd: string
  readonly roots: ReadonlyArray<string>
  readonly changedPath?: string | undefined
  readonly timestamp: number
  readonly revision: number
}

export const AcpSkillsChangedNotificationSchema = Schema.Struct({
  cwd: Schema.String,
  roots: Schema.Array(Schema.String),
  changedPath: Schema.optional(Schema.String),
  timestamp: Schema.Number,
  revision: Schema.Int
})

// ---- Aliases Matching Spec Names ----

export {
  AcpSkillsListRequestSchema as SkillsListRequestSchema,
  AcpSkillsListResponseSchema as SkillsListResponseSchema,
  AcpSkillsConfigWriteRequestSchema as SkillsConfigWriteRequestSchema,
  AcpSkillsConfigWriteResponseSchema as SkillsConfigWriteResponseSchema,
  AcpSkillsExtraRootsSetRequestSchema as SkillsExtraRootsSetRequestSchema,
  AcpSkillsExtraRootsSetResponseSchema as SkillsExtraRootsSetResponseSchema,
  AcpSkillsChangedNotificationSchema as SkillsChangedNotificationSchema
}

// ---- Typed Decode / RPC Helpers ----

const decodeOrInvalidParams = <S extends Schema.Top>(
  schema: S,
  raw: unknown,
  label: string
): Effect.Effect<S["Type"], AcpProtocolError, S["DecodingServices"]> =>
  Schema.decodeUnknownEffect(schema)(raw).pipe(
    Effect.mapError((err) =>
      AcpProtocolError.invalidParams(
        `Invalid ${label}: ${err instanceof Error ? err.message : String(err)}`
      )
    )
  )

const decodeOrInternalProtocolError = <S extends Schema.Top>(
  schema: S,
  raw: unknown,
  label: string
): Effect.Effect<S["Type"], AcpProtocolError, S["DecodingServices"]> =>
  Schema.decodeUnknownEffect(schema)(raw).pipe(
    Effect.mapError((err) =>
      AcpProtocolError.internalError(
        `Invalid ${label} response: ${err instanceof Error ? err.message : String(err)}`
      )
    )
  )

export const decodeSkillsChangedNotificationOption = Schema.decodeUnknownOption(
  AcpSkillsChangedNotificationSchema
)

export const requestAcpSkillsList = (
  rpc: AcpRpcConnection,
  params: AcpSkillsListRequest = {},
  options?: AcpRpcRequestOptions
): Effect.Effect<AcpSkillsListResponse, AcpError> =>
  Effect.gen(function* () {
    const encoded = yield* Schema.encodeEffect(AcpSkillsListRequestSchema)(params).pipe(
      Effect.mapError((err) =>
        AcpProtocolError.invalidParams(err instanceof Error ? err.message : String(err))
      )
    )
    const raw = yield* rpc.request(ACP_SKILLS_METHODS.list, encoded, options)
    return yield* decodeOrInternalProtocolError(
      AcpSkillsListResponseSchema,
      raw,
      ACP_SKILLS_METHODS.list
    )
  })

export const requestAcpSkillsConfigWrite = (
  rpc: AcpRpcConnection,
  params: AcpSkillsConfigWriteRequest,
  options?: AcpRpcRequestOptions
): Effect.Effect<AcpSkillsConfigWriteResponse, AcpError> =>
  Effect.gen(function* () {
    const hasSelector =
      (typeof params.rule.name === "string" && params.rule.name.trim().length > 0) ||
      (typeof params.rule.path === "string" && params.rule.path.trim().length > 0)
    if (!hasSelector) {
      return yield* Effect.fail(
        AcpProtocolError.invalidParams(
          "skills/config/write rule must include non-empty 'name' or 'path'"
        )
      )
    }
    const encoded = yield* Schema.encodeEffect(AcpSkillsConfigWriteRequestSchema)(params).pipe(
      Effect.mapError((err) =>
        AcpProtocolError.invalidParams(err instanceof Error ? err.message : String(err))
      )
    )
    const raw = yield* rpc.request(ACP_SKILLS_METHODS.configWrite, encoded, options)
    return yield* decodeOrInternalProtocolError(
      AcpSkillsConfigWriteResponseSchema,
      raw,
      ACP_SKILLS_METHODS.configWrite
    )
  })

export const requestAcpSkillsExtraRootsSet = (
  rpc: AcpRpcConnection,
  params: AcpSkillsExtraRootsSetRequest,
  options?: AcpRpcRequestOptions
): Effect.Effect<AcpSkillsExtraRootsSetResponse, AcpError> =>
  Effect.gen(function* () {
    const encoded = yield* Schema.encodeEffect(AcpSkillsExtraRootsSetRequestSchema)(params).pipe(
      Effect.mapError((err) =>
        AcpProtocolError.invalidParams(err instanceof Error ? err.message : String(err))
      )
    )
    const raw = yield* rpc.request(ACP_SKILLS_METHODS.extraRootsSet, encoded, options)
    return yield* decodeOrInternalProtocolError(
      AcpSkillsExtraRootsSetResponseSchema,
      raw,
      ACP_SKILLS_METHODS.extraRootsSet
    )
  })

export const notifyAcpSkillsChanged = (
  rpc: AcpRpcConnection,
  notification: AcpSkillsChangedNotification
): Effect.Effect<void, AcpError> =>
  Effect.gen(function* () {
    const encoded = yield* Schema.encodeEffect(AcpSkillsChangedNotificationSchema)(
      notification
    ).pipe(
      Effect.mapError((err) =>
        AcpProtocolError.invalidParams(err instanceof Error ? err.message : String(err))
      )
    )
    yield* rpc.notify(ACP_SKILLS_METHODS.changed, encoded)
  })

export const skillsChangedStreamFromRpc = (
  rpc: AcpRpcConnection
): Stream.Stream<AcpSkillsChangedNotification> =>
  rpc.notifications.pipe(
    Stream.filter((n) => n.method === ACP_SKILLS_METHODS.changed),
    Stream.map((n) => decodeSkillsChangedNotificationOption(n.params)),
    Stream.filter(Option.isSome),
    Stream.map((opt) => opt.value)
  )

export const addAcpSkillsChangedListener = (
  rpc: AcpRpcConnection,
  listener: (event: AcpSkillsChangedNotification) => void
): (() => void) =>
  rpc.addNotificationListener((n) => {
    if (n.method !== ACP_SKILLS_METHODS.changed) return
    const parsed = decodeSkillsChangedNotificationOption(n.params)
    if (Option.isSome(parsed)) {
      listener(parsed.value)
    }
  })

export interface AcpSkillsServerHandlers {
  readonly list: (
    params: AcpSkillsListRequest
  ) => Effect.Effect<AcpSkillsListResponse, AcpError>
  readonly writeConfig: (
    params: AcpSkillsConfigWriteRequest
  ) => Effect.Effect<AcpSkillsConfigWriteResponse, AcpError>
  readonly setExtraRoots: (
    params: AcpSkillsExtraRootsSetRequest
  ) => Effect.Effect<AcpSkillsExtraRootsSetResponse, AcpError>
}

/**
 * Register typed `skills/list`, `skills/config/write`, and `skills/extraRoots/set`
 * JSON-RPC request handlers on an `AcpRpcConnection`.
 */
export const registerAcpSkillsHandlers = (
  rpc: AcpRpcConnection,
  handlers: AcpSkillsServerHandlers
): Effect.Effect<() => void> =>
  Effect.gen(function* () {
    const offList = yield* rpc.registerRequestHandler(ACP_SKILLS_METHODS.list, (raw) =>
      Effect.gen(function* () {
        const decoded = yield* decodeOrInvalidParams(
          AcpSkillsListRequestSchema,
          raw === undefined ? {} : raw,
          ACP_SKILLS_METHODS.list
        )
        return yield* handlers.list(decoded)
      })
    )

    const offWrite = yield* rpc.registerRequestHandler(ACP_SKILLS_METHODS.configWrite, (raw) =>
      Effect.gen(function* () {
        const decoded = yield* decodeOrInvalidParams(
          AcpSkillsConfigWriteRequestSchema,
          raw,
          ACP_SKILLS_METHODS.configWrite
        )
        const hasSelector =
          (typeof decoded.rule.name === "string" && decoded.rule.name.trim().length > 0) ||
          (typeof decoded.rule.path === "string" && decoded.rule.path.trim().length > 0)
        if (!hasSelector) {
          return yield* Effect.fail(
            AcpProtocolError.invalidParams(
              "skills/config/write rule must specify non-empty 'name' or 'path'"
            )
          )
        }
        return yield* handlers.writeConfig(decoded)
      })
    )

    const offRoots = yield* rpc.registerRequestHandler(ACP_SKILLS_METHODS.extraRootsSet, (raw) =>
      Effect.gen(function* () {
        const decoded = yield* decodeOrInvalidParams(
          AcpSkillsExtraRootsSetRequestSchema,
          raw,
          ACP_SKILLS_METHODS.extraRootsSet
        )
        return yield* handlers.setExtraRoots(decoded)
      })
    )

    return () => {
      offList()
      offWrite()
      offRoots()
    }
  })
