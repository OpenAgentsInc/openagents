import { randomBytes, randomUUID } from "node:crypto"
import { Context, Effect, Layer, Redacted } from "effect"
import {
  parseOnePasswordReference,
  type SecretProviderKind,
  type SecretRequestDelivery,
  type SecretRequestField,
  type SecretRequestItem,
  type SecretSourceSummary
} from "@openagentsinc/shared/secrets.ts"
import { isProductionEnvironment } from "../Auth.ts"

export type SecretProviderErrorCode =
  | "provider_not_found"
  | "invalid_reference"
  | "resolution_failed"
  | "timeout"
  | "request_not_found"
  | "already_answered"
  | "fields_mismatch"
  | "invalid_ref"
  | "ref_expired"
  | "unauthorized"

export class SecretProviderError {
  readonly _tag = "SecretProviderError"
  readonly code: SecretProviderErrorCode
  readonly message: string
  readonly status: number

  constructor(code: SecretProviderErrorCode, message: string, status = 400) {
    this.code = code
    this.message = message
    this.status = status
  }
}

export interface SecretProviderDriver {
  readonly id: string
  readonly kind: SecretProviderKind
  readonly label: string
  readonly referencePlaceholder: string
  readonly invalidReferenceMessage: string
  readonly isReference: (reference: string) => boolean
  /**
   * Resolves one or more references into `Redacted` secret values.
   * Returned array strictly preserves input index order; `undefined` indicates
   * an unreadable or empty secret.
   */
  readonly resolveMany: (
    references: ReadonlyArray<string>
  ) => Effect.Effect<ReadonlyArray<Redacted.Redacted<string> | undefined>, SecretProviderError>
}

export interface CreateSecretRequestInput {
  readonly id?: string | undefined
  readonly sessionId: string
  readonly accountId: string
  readonly label: string
  readonly reason: string
  readonly url?: string | undefined
  readonly placeholder?: string | undefined
  readonly delivery?: SecretRequestDelivery | undefined
  readonly fields?: ReadonlyArray<SecretRequestField> | undefined
}

export type AnswerSecretRequestPayload =
  | { readonly type: "decline" }
  | { readonly type: "save"; readonly secret: string }
  | { readonly type: "save"; readonly values: Readonly<Record<string, string>> }
  | { readonly type: "reference"; readonly providerId: string; readonly reference: string }

export interface AnswerSecretRequestResult {
  readonly request: SecretRequestItem
  readonly oneTimeRefs: Readonly<Record<string, string>>
}

interface StoredSecretRequest {
  readonly accountId: string
  item: SecretRequestItem
}

interface EphemeralSecretEntry {
  readonly accountId: string
  readonly sessionId: string
  readonly requestId: string
  readonly fieldName: string
  readonly value: Redacted.Redacted<string>
  readonly createdAtMs: number
  readonly expiresAtMs: number
}

const DEFAULT_SECRET_TTL_MS = 24 * 60 * 60 * 1_000
const SECRET_REF_PREFIX = "oa-sec-ref:"

export interface SecretProviderAccessContext {
  readonly accountId: string
  readonly authMode: "dev" | "required"
}

export interface OnePasswordAccessPolicy {
  readonly allowedAccounts: ReadonlySet<string>
  readonly allowedVaults: ReadonlySet<string>
}

const parseStrictAllowlist = (raw: string | undefined): ReadonlySet<string> => {
  const out = new Set<string>()
  if (!raw) return out
  for (const part of raw.split(",")) {
    const trimmed = part.trim()
    // Explicitly refuse empty entries and wildcards
    if (trimmed.length === 0 || trimmed === "*") continue
    out.add(trimmed)
  }
  return out
}

export const parseOnePasswordAccessPolicyFromEnv = (
  env: Readonly<Record<string, string | undefined>> = process.env
): OnePasswordAccessPolicy => ({
  allowedAccounts: parseStrictAllowlist(env["OA_1PASSWORD_ALLOWED_ACCOUNTS"]),
  allowedVaults: parseStrictAllowlist(env["OA_1PASSWORD_ALLOWED_VAULTS"])
})

const isOnePasswordKind = (kind: SecretProviderKind): boolean =>
  kind === "one_password_cli" ||
  kind === "one_password_service_account" ||
  kind === "one_password_connect"

const hasOnePasswordReference = (references: ReadonlyArray<string>): boolean =>
  references.some((ref) => ref.trim().toLowerCase().startsWith("op://"))

export const isAccountAllowedForOnePassword = (
  access: SecretProviderAccessContext,
  policy: OnePasswordAccessPolicy
): boolean => {
  if (access.authMode === "dev") return true
  const acct = access.accountId.trim()
  return (
    acct.length > 0 &&
    policy.allowedAccounts.size > 0 &&
    policy.allowedVaults.size > 0 &&
    policy.allowedAccounts.has(acct)
  )
}

export const authorizeOnePasswordReferences = (
  references: ReadonlyArray<string>,
  access: SecretProviderAccessContext,
  policy: OnePasswordAccessPolicy
): Effect.Effect<void, SecretProviderError> => {
  if (access.authMode === "dev") {
    return Effect.void
  }
  const acct = access.accountId.trim()
  if (acct.length === 0 || policy.allowedAccounts.size === 0 || !policy.allowedAccounts.has(acct)) {
    return Effect.fail(
      new SecretProviderError(
        "unauthorized",
        "Account is not authorized to resolve server-hosted 1Password references.",
        403
      )
    )
  }
  if (policy.allowedVaults.size === 0) {
    return Effect.fail(
      new SecretProviderError(
        "unauthorized",
        "No 1Password vaults are allowlisted for server-hosted secret resolution.",
        403
      )
    )
  }
  for (const ref of references) {
    const parsed = parseOnePasswordReference(ref)
    if (!parsed) {
      return Effect.fail(
        new SecretProviderError(
          "invalid_reference",
          "Use a valid 1Password secret reference like op://vault/item/field.",
          400
        )
      )
    }
    if (parsed.vault === "*" || !policy.allowedVaults.has(parsed.vault)) {
      return Effect.fail(
        new SecretProviderError(
          "unauthorized",
          "Requested 1Password vault is not authorized for this deployment.",
          403
        )
      )
    }
  }
  return Effect.void
}

export interface SecretProviderRegistryApi {
  readonly listSources: (access?: SecretProviderAccessContext) => ReadonlyArray<SecretSourceSummary>
  readonly getDriver: (providerId: string) => SecretProviderDriver | undefined
  readonly resolveReference: (
    providerId: string,
    reference: string,
    access?: SecretProviderAccessContext
  ) => Effect.Effect<Redacted.Redacted<string>, SecretProviderError>
  readonly resolveReferences: (
    providerId: string,
    references: ReadonlyArray<string>,
    access?: SecretProviderAccessContext
  ) => Effect.Effect<ReadonlyArray<Redacted.Redacted<string> | undefined>, SecretProviderError>

  /**
   * Ephemeral in-memory session secret request lifecycle.
   * Secret values NEVER touch SessionEventStore, Convex turnEvents, or transcripts.
   */
  readonly createRequest: (
    input: CreateSecretRequestInput
  ) => Effect.Effect<SecretRequestItem>
  readonly listSessionRequests: (
    accountId: string,
    sessionId: string
  ) => Effect.Effect<ReadonlyArray<SecretRequestItem>>
  readonly answerRequest: (input: {
    readonly accountId: string
    readonly sessionId: string
    readonly requestId: string
    readonly answer: AnswerSecretRequestPayload
    readonly authMode?: "dev" | "required" | undefined
  }) => Effect.Effect<AnswerSecretRequestResult, SecretProviderError>
  /**
   * One-time consumption of an ephemeral secret ref by the loopback proxy or
   * authenticated sandbox bridge. Deletes immediately upon successful read.
   */
  readonly consumeSecretRef: (input: {
    readonly ref: string
    readonly sessionId: string
  }) => Effect.Effect<Redacted.Redacted<string>, SecretProviderError>
  /**
   * Read-only introspection for session memory (returns masked ref keys only, never values).
   */
  readonly listActiveRefIdsForSession: (sessionId: string) => ReadonlyArray<string>
  readonly sweepExpired: (nowMs?: number) => number
}

export interface SecretProviderRegistryOptions {
  readonly drivers?: ReadonlyArray<SecretProviderDriver> | undefined
  readonly ttlMs?: number | undefined
  readonly now?: (() => number) | undefined
  readonly onePasswordPolicy?: OnePasswordAccessPolicy | (() => OnePasswordAccessPolicy) | undefined
}

export const makeSecretProviderRegistry = (
  opts?: SecretProviderRegistryOptions
): SecretProviderRegistryApi => {
  const drivers = new Map<string, SecretProviderDriver>()
  for (const driver of opts?.drivers ?? []) {
    drivers.set(driver.id, driver)
  }
  const ttlMs = opts?.ttlMs ?? DEFAULT_SECRET_TTL_MS
  const now = opts?.now ?? (() => Date.now())
  const resolveOnePasswordPolicy = (): OnePasswordAccessPolicy => {
    if (typeof opts?.onePasswordPolicy === "function") {
      return opts.onePasswordPolicy()
    }
    if (opts?.onePasswordPolicy) {
      return opts.onePasswordPolicy
    }
    return parseOnePasswordAccessPolicyFromEnv(process.env)
  }

  const requestsById = new Map<string, StoredSecretRequest>()
  const secretsByRef = new Map<string, EphemeralSecretEntry>()

  const mintOneTimeRef = (): string => `${SECRET_REF_PREFIX}${randomBytes(16).toString("hex")}`

  const sweepExpired = (nowMs = now()): number => {
    let removed = 0
    for (const [ref, entry] of secretsByRef) {
      if (entry.expiresAtMs <= nowMs) {
        secretsByRef.delete(ref)
        removed += 1
      }
    }
    return removed
  }

  const listSources = (access?: SecretProviderAccessContext): ReadonlyArray<SecretSourceSummary> => {
    const policy = access ? resolveOnePasswordPolicy() : null
    return [...drivers.values()]
      .filter((d) => {
        if (!access || !isOnePasswordKind(d.kind)) return true
        return isAccountAllowedForOnePassword(access, policy!)
      })
      .map((d) => ({
        id: d.id,
        kind: d.kind,
        label: d.label,
        referencePlaceholder: d.referencePlaceholder,
        invalidReferenceMessage: d.invalidReferenceMessage
      }))
  }

  const resolveReferences = (
    providerId: string,
    references: ReadonlyArray<string>,
    access?: SecretProviderAccessContext
  ): Effect.Effect<ReadonlyArray<Redacted.Redacted<string> | undefined>, SecretProviderError> =>
    Effect.gen(function*() {
      const driver = drivers.get(providerId)
      if (!driver) {
        return yield* Effect.fail(
          new SecretProviderError(
            "provider_not_found",
            `Secret provider '${providerId}' is not configured.`,
            404
          )
        )
      }
      if (isOnePasswordKind(driver.kind) || hasOnePasswordReference(references)) {
        const effectiveAccess: SecretProviderAccessContext = access ?? {
          accountId: "",
          authMode: isProductionEnvironment() ? "required" : "dev"
        }
        yield* authorizeOnePasswordReferences(
          references,
          effectiveAccess,
          resolveOnePasswordPolicy()
        )
      }
      for (const ref of references) {
        if (!driver.isReference(ref)) {
          return yield* Effect.fail(
            new SecretProviderError("invalid_reference", driver.invalidReferenceMessage, 400)
          )
        }
      }
      return yield* driver.resolveMany(references)
    })

  const resolveReference = (
    providerId: string,
    reference: string,
    access?: SecretProviderAccessContext
  ): Effect.Effect<Redacted.Redacted<string>, SecretProviderError> =>
    Effect.gen(function*() {
      const [resolved] = yield* resolveReferences(providerId, [reference], access)
      if (resolved === undefined || Redacted.value(resolved).trim().length === 0) {
        return yield* Effect.fail(
          new SecretProviderError(
            "resolution_failed",
            "Could not resolve a non-empty secret value from the configured secret provider.",
            502
          )
        )
      }
      return resolved
    })

  const createRequest = (
    input: CreateSecretRequestInput
  ): Effect.Effect<SecretRequestItem> =>
    Effect.sync(() => {
      const id = input.id?.trim() || `secreq_${randomUUID()}`
      const item: SecretRequestItem = {
        id,
        sessionId: input.sessionId,
        label: input.label.trim(),
        reason: input.reason.trim(),
        ...(input.url !== undefined && input.url.trim().length > 0 ? { url: input.url.trim() } : {}),
        ...(input.placeholder !== undefined && input.placeholder.trim().length > 0
          ? { placeholder: input.placeholder.trim() }
          : {}),
        delivery: input.delivery ?? "memory",
        ...(input.fields !== undefined && input.fields.length > 0
          ? { fields: [...input.fields] }
          : {}),
        status: "pending",
        createdAtMs: now()
      }
      requestsById.set(id, { accountId: input.accountId, item })
      return item
    })

  const listSessionRequests = (
    accountId: string,
    sessionId: string
  ): Effect.Effect<ReadonlyArray<SecretRequestItem>> =>
    Effect.sync(() => {
      sweepExpired()
      const items: Array<SecretRequestItem> = []
      for (const entry of requestsById.values()) {
        if (entry.accountId === accountId && entry.item.sessionId === sessionId) {
          items.push(entry.item)
        }
      }
      items.sort((a, b) => a.createdAtMs - b.createdAtMs)
      return items
    })

  const answerRequest: SecretProviderRegistryApi["answerRequest"] = (input) =>
    Effect.gen(function*() {
      sweepExpired()
      const stored = requestsById.get(input.requestId)
      if (!stored || stored.item.sessionId !== input.sessionId) {
        return yield* Effect.fail(
          new SecretProviderError("request_not_found", "Secret request not found.", 404)
        )
      }
      if (stored.accountId !== input.accountId) {
        return yield* Effect.fail(
          new SecretProviderError("unauthorized", "Not authorized for this secret request.", 403)
        )
      }
      if (stored.item.status !== "pending") {
        return yield* Effect.fail(
          new SecretProviderError(
            "already_answered",
            "This secret request has already been answered.",
            409
          )
        )
      }

      if (input.answer.type === "decline") {
        const updated: SecretRequestItem = { ...stored.item, status: "declined" }
        stored.item = updated
        return { request: updated, oneTimeRefs: {} }
      }

      const resolvedEntries: Array<readonly [string, Redacted.Redacted<string>]> = []
      const fields = stored.item.fields

      if (input.answer.type === "reference") {
        if (fields !== undefined && fields.length > 0) {
          return yield* Effect.fail(
            new SecretProviderError(
              "fields_mismatch",
              "Secret references can only resolve single-value requests.",
              400
            )
          )
        }
        const secret = yield* resolveReference(
          input.answer.providerId,
          input.answer.reference,
          {
            accountId: input.accountId,
            authMode: input.authMode ?? (isProductionEnvironment() ? "required" : "dev")
          }
        )
        resolvedEntries.push(["default", secret])
      } else if ("values" in input.answer) {
        if (!fields || fields.length === 0) {
          return yield* Effect.fail(
            new SecretProviderError(
              "fields_mismatch",
              "Expected a single secret value for this request.",
              400
            )
          )
        }
        for (const field of fields) {
          const rawVal = Object.prototype.hasOwnProperty.call(input.answer.values, field.name)
            ? input.answer.values[field.name]
            : undefined
          if (typeof rawVal !== "string" || rawVal.trim().length === 0) {
            return yield* Effect.fail(
              new SecretProviderError(
                "fields_mismatch",
                `Missing required value for field '${field.label}'.`,
                400
              )
            )
          }
          resolvedEntries.push([field.name, Redacted.make(rawVal)])
        }
      } else {
        if (fields && fields.length > 0) {
          return yield* Effect.fail(
            new SecretProviderError(
              "fields_mismatch",
              "Expected named field values for this multi-field secret request.",
              400
            )
          )
        }
        if (input.answer.secret.trim().length === 0) {
          return yield* Effect.fail(
            new SecretProviderError("fields_mismatch", "Secret value cannot be empty.", 400)
          )
        }
        resolvedEntries.push(["default", Redacted.make(input.answer.secret)])
      }

      const createdAtMs = now()
      const expiresAtMs = createdAtMs + ttlMs
      const oneTimeRefs: Record<string, string> = {}

      for (const [fieldName, redactedValue] of resolvedEntries) {
        const ref = mintOneTimeRef()
        secretsByRef.set(ref, {
          accountId: input.accountId,
          sessionId: input.sessionId,
          requestId: input.requestId,
          fieldName,
          value: redactedValue,
          createdAtMs,
          expiresAtMs
        })
        oneTimeRefs[fieldName] = ref
      }

      const updated: SecretRequestItem = { ...stored.item, status: "saved" }
      stored.item = updated
      return { request: updated, oneTimeRefs }
    })

  const consumeSecretRef: SecretProviderRegistryApi["consumeSecretRef"] = ({ ref, sessionId }) =>
    Effect.gen(function*() {
      if (!ref.startsWith(SECRET_REF_PREFIX)) {
        return yield* Effect.fail(
          new SecretProviderError("invalid_ref", "Malformed secret reference token.", 400)
        )
      }
      const entry = secretsByRef.get(ref)
      if (!entry || entry.sessionId !== sessionId) {
        return yield* Effect.fail(
          new SecretProviderError(
            "invalid_ref",
            "Secret reference is unavailable or already consumed.",
            404
          )
        )
      }
      secretsByRef.delete(ref)
      if (entry.expiresAtMs <= now()) {
        return yield* Effect.fail(
          new SecretProviderError("ref_expired", "Secret reference has expired.", 410)
        )
      }
      return entry.value
    })

  const listActiveRefIdsForSession = (sessionId: string): ReadonlyArray<string> => {
    sweepExpired()
    const refs: Array<string> = []
    for (const [ref, entry] of secretsByRef) {
      if (entry.sessionId === sessionId) refs.push(ref)
    }
    return refs
  }

  return {
    listSources,
    getDriver: (providerId) => drivers.get(providerId),
    resolveReference,
    resolveReferences,
    createRequest,
    listSessionRequests,
    answerRequest,
    consumeSecretRef,
    listActiveRefIdsForSession,
    sweepExpired
  }
}

export class SecretProviderRegistry extends Context.Service<
  SecretProviderRegistry,
  SecretProviderRegistryApi
>()("openagents/SecretProviderRegistry") {
  static readonly makeLayer = (
    opts?: SecretProviderRegistryOptions
  ): Layer.Layer<SecretProviderRegistry> =>
    Layer.sync(SecretProviderRegistry, () =>
      SecretProviderRegistry.of(makeSecretProviderRegistry(opts))
    )
}
