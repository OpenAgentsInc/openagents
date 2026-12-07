import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto"
import { Clock, Context, Effect, Layer, Schema } from "effect"
import { McpSchema } from "effect/ai"
import { isProductionEnvironment } from "../server/Auth.ts"

/**
 * Pure Effect encrypted/authenticated `requestState` service for MCP `2026-07-28`
 * Multi-Round-Trip Requests (`resultType: "input_required"`).
 *
 * Security invariants:
 *  - AES-256-GCM authenticated encryption (confidentiality + integrity)
 *  - AAD binding to `(accountId, toolName, protocolVersion)` prevents cross-account or cross-tool replay
 *  - Mandatory TTL expiry (MCP JSON-RPC error `-32020`)
 *  - Single-use replay nonce (`jti`) consumption (replayed token fails with `-32020`)
 *  - Tampered/malformed/oversized tokens fail with MCP JSON-RPC error `-32022`
 */

export const MCP_REQUEST_STATE_EXPIRED_CODE = -32020 as const
export const MCP_REQUEST_STATE_INVALID_CODE = -32022 as const

const ENVELOPE_PREFIX = "oa1"
const DEFAULT_TTL_MS = 5 * 60_000
const DEFAULT_MAX_TOKEN_BYTES = 16_384
const DEFAULT_MAX_CONSUMED_ENTRIES = 8_192

export class RequestStateExpiredError extends Schema.Error<RequestStateExpiredError>(
  "RequestStateExpiredError"
)({
  ...McpSchema.McpErrorBase.fields,
  _tag: Schema.tag("RequestStateExpiredError"),
  code: Schema.tag(MCP_REQUEST_STATE_EXPIRED_CODE)
}) {}

export class RequestStateInvalidError extends Schema.Error<RequestStateInvalidError>(
  "RequestStateInvalidError"
)({
  ...McpSchema.McpErrorBase.fields,
  _tag: Schema.tag("RequestStateInvalidError"),
  code: Schema.tag(MCP_REQUEST_STATE_INVALID_CODE)
}) {}

export type RequestStateError = RequestStateExpiredError | RequestStateInvalidError

export interface RequestStateBinding {
  readonly accountId: string
  readonly toolName: string
  readonly protocolVersion?: string | undefined
}

export interface RequestStateSealOptions {
  readonly ttlMs?: number | undefined
  readonly singleUse?: boolean | undefined
}

export interface DecodedRequestState<A> {
  readonly payload: A
  readonly jti: string
  readonly issuedAtMs: number
  readonly expiresAtMs: number
}

interface RequestStateEnvelope {
  readonly v: 1
  readonly jti: string
  readonly iat: number
  readonly exp: number
  readonly singleUse: boolean
  readonly payload: unknown
}

export interface McpRequestStateConfig {
  readonly secret: string
  readonly defaultTtlMs?: number | undefined
  readonly maxTokenBytes?: number | undefined
  readonly maxConsumedEntries?: number | undefined
}

export type RequestStateSchema<A> = Schema.Codec<A, unknown, never, never>

export interface McpRequestStateApi {
  readonly seal: <A>(
    binding: RequestStateBinding,
    payload: A,
    options?: RequestStateSealOptions | undefined
  ) => Effect.Effect<string, RequestStateInvalidError>
  readonly open: <A>(
    binding: RequestStateBinding,
    token: string,
    schema?: RequestStateSchema<A> | undefined
  ) => Effect.Effect<DecodedRequestState<A>, RequestStateError>
  readonly consume: <A>(
    binding: RequestStateBinding,
    token: string,
    schema?: RequestStateSchema<A> | undefined
  ) => Effect.Effect<DecodedRequestState<A>, RequestStateError>
}

const deriveAes256Key = (secret: string): Buffer =>
  createHash("sha256").update(`openagents:mcp:request-state:v1:${secret}`, "utf8").digest()

const buildAad = (binding: RequestStateBinding): Buffer =>
  Buffer.from(
    `${ENVELOPE_PREFIX}|${binding.protocolVersion ?? "2026-07-28"}|${binding.accountId}|${binding.toolName}`,
    "utf8"
  )

const toBase64Url = (buf: Buffer): string => buf.toString("base64url")

const fromBase64Url = (raw: string): Buffer | null => {
  if (raw.length === 0 || !/^[A-Za-z0-9_-]+$/.test(raw)) return null
  try {
    return Buffer.from(raw, "base64url")
  } catch {
    return null
  }
}

export class McpRequestState extends Context.Service<McpRequestState, McpRequestStateApi>()(
  "openagents/mcp/RequestState"
) {
  static readonly make = (config: McpRequestStateConfig): McpRequestStateApi => {
    const key = deriveAes256Key(config.secret)
    const defaultTtlMs = Math.max(1_000, config.defaultTtlMs ?? DEFAULT_TTL_MS)
    const maxTokenBytes = Math.max(256, config.maxTokenBytes ?? DEFAULT_MAX_TOKEN_BYTES)
    const maxConsumed = Math.max(64, config.maxConsumedEntries ?? DEFAULT_MAX_CONSUMED_ENTRIES)
    const consumedJtis = new Map<string, number>() // jti -> expiresAtMs

    const pruneConsumed = (nowMs: number) => {
      for (const [jti, exp] of consumedJtis) {
        if (exp <= nowMs) consumedJtis.delete(jti)
      }
      while (consumedJtis.size > maxConsumed) {
        const oldest = consumedJtis.keys().next().value
        if (oldest === undefined) break
        consumedJtis.delete(oldest)
      }
    }

    const decryptEnvelope = (
      binding: RequestStateBinding,
      token: string,
      nowMs: number,
      markConsumed: boolean
    ): Effect.Effect<RequestStateEnvelope, RequestStateError> =>
      Effect.suspend((): Effect.Effect<RequestStateEnvelope, RequestStateError> => {
        if (typeof token !== "string" || token.length === 0) {
          return Effect.fail(new RequestStateInvalidError({ message: "Missing requestState token" }))
        }
        if (Buffer.byteLength(token, "utf8") > maxTokenBytes) {
          return Effect.fail(
            new RequestStateInvalidError({ message: "requestState token exceeds maximum allowed size" })
          )
        }
        const parts = token.split(".")
        if (parts.length !== 4 || parts[0] !== ENVELOPE_PREFIX) {
          return Effect.fail(new RequestStateInvalidError({ message: "Malformed requestState envelope" }))
        }
        const iv = fromBase64Url(parts[1]!)
        const tag = fromBase64Url(parts[2]!)
        const ciphertext = fromBase64Url(parts[3]!)
        if (!iv || iv.length !== 12 || !tag || tag.length !== 16 || !ciphertext) {
          return Effect.fail(new RequestStateInvalidError({ message: "Corrupted requestState encoding" }))
        }

        let plaintext: string
        try {
          const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: 16 })
          decipher.setAAD(buildAad(binding))
          decipher.setAuthTag(tag)
          const dec = Buffer.concat([decipher.update(ciphertext), decipher.final()])
          plaintext = dec.toString("utf8")
        } catch {
          return Effect.fail(
            new RequestStateInvalidError({
              message: "requestState integrity check failed or binding mismatch"
            })
          )
        }

        let parsed: unknown
        try {
          parsed = JSON.parse(plaintext)
        } catch {
          return Effect.fail(new RequestStateInvalidError({ message: "requestState payload is invalid JSON" }))
        }
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          return Effect.fail(new RequestStateInvalidError({ message: "requestState envelope must be an object" }))
        }
        const env = parsed as Partial<RequestStateEnvelope>
        if (
          env.v !== 1 ||
          typeof env.jti !== "string" ||
          env.jti.length === 0 ||
          typeof env.iat !== "number" ||
          typeof env.exp !== "number"
        ) {
          return Effect.fail(new RequestStateInvalidError({ message: "Invalid requestState envelope claims" }))
        }

        pruneConsumed(nowMs)
        if (nowMs >= env.exp) {
          return Effect.fail(new RequestStateExpiredError({ message: "requestState token has expired" }))
        }
        if (consumedJtis.has(env.jti)) {
          return Effect.fail(
            new RequestStateExpiredError({ message: "requestState token has already been consumed" })
          )
        }
        if (markConsumed && env.singleUse !== false) {
          consumedJtis.set(env.jti, env.exp)
        }

        return Effect.succeed({
          v: 1,
          jti: env.jti,
          iat: env.iat,
          exp: env.exp,
          singleUse: env.singleUse !== false,
          payload: env.payload
        })
      })

    const decodeAndValidate = <A>(
      binding: RequestStateBinding,
      token: string,
      schema: RequestStateSchema<A> | undefined,
      markConsumed: boolean
    ): Effect.Effect<DecodedRequestState<A>, RequestStateError> =>
      Effect.gen(function*() {
        const nowMs = yield* Clock.currentTimeMillis
        const env = yield* decryptEnvelope(binding, token, nowMs, markConsumed)
        let payload = env.payload as A
        if (schema !== undefined) {
          payload = yield* Schema.decodeUnknownEffect(schema)(env.payload).pipe(
            Effect.mapError(
              (err) =>
                new RequestStateInvalidError({
                  message: `requestState payload schema mismatch: ${String(err)}`
                })
            )
          )
        }
        return {
          payload,
          jti: env.jti,
          issuedAtMs: env.iat,
          expiresAtMs: env.exp
        }
      })

    return McpRequestState.of({
      seal: (binding, payload, options) =>
        Effect.gen(function*() {
          const nowMs = yield* Clock.currentTimeMillis
          const ttlMs = Math.max(1_000, options?.ttlMs ?? defaultTtlMs)
          const envelope: RequestStateEnvelope = {
            v: 1,
            jti: randomBytes(16).toString("hex"),
            iat: nowMs,
            exp: nowMs + ttlMs,
            singleUse: options?.singleUse !== false,
            payload
          }
          let serialized: string
          try {
            serialized = JSON.stringify(envelope)
          } catch (err) {
            return yield* Effect.fail(
              new RequestStateInvalidError({
                message: `Failed to serialize requestState payload: ${String(err)}`
              })
            )
          }
          const iv = randomBytes(12)
          const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 })
          cipher.setAAD(buildAad(binding))
          const ciphertext = Buffer.concat([cipher.update(serialized, "utf8"), cipher.final()])
          const tag = cipher.getAuthTag()
          const token = `${ENVELOPE_PREFIX}.${toBase64Url(iv)}.${toBase64Url(tag)}.${toBase64Url(ciphertext)}`
          if (Buffer.byteLength(token, "utf8") > maxTokenBytes) {
            return yield* Effect.fail(
              new RequestStateInvalidError({
                message: `Sealed requestState exceeds ${maxTokenBytes} bytes`
              })
            )
          }
          return token
        }),

      open: (binding, token, schema) => decodeAndValidate(binding, token, schema, false),
      consume: (binding, token, schema) => decodeAndValidate(binding, token, schema, true)
    })
  }

  static readonly layer = (config: McpRequestStateConfig) =>
    Layer.succeed(McpRequestState, McpRequestState.make(config))

  static readonly resolveSecretFromEnv = (
    env: Readonly<Record<string, string | undefined>> = process.env
  ): string => {
    const secret =
      (env["OA_MCP_STATE_SECRET"] ?? "").trim() ||
      (env["OA_SESSION_SECRET"] ?? "").trim()
    if (secret.length === 0 && isProductionEnvironment(env)) {
      throw new Error(
        "OA_MCP_STATE_SECRET or OA_SESSION_SECRET is required in production (third-party API key fallbacks are disabled)."
      )
    }
    return secret || randomBytes(32).toString("hex")
  }

  static readonly layerFromEnv = Layer.sync(McpRequestState, () =>
    McpRequestState.make({ secret: McpRequestState.resolveSecretFromEnv(process.env) })
  )
}
