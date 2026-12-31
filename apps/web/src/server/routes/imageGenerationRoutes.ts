/**
 * OpenAgents Cloud-Credit Metered Image Generation API (`POST /api/v1/images/generations`,
 * `POST /v1/images/generations`, `POST /api/mesh/v1/images/generations`, and private artifact
 * retrieval `GET /api/v1/images/artifacts/:encodedKey` — `#14910`).
 *
 * Enforces:
 * - Logged-in WorkOS session or OpenAgents API key (`Authorization: Bearer oa_...`) authentication
 * - Billing target resolution via `resolveEffectiveBillingTarget` (personal or active team pool)
 * - Per-account in-flight USD-micros reservation + pre-flight balance admission (`402 Payment Required`
 *   with `insufficient_credits`, `required_micros`, `balance_micros` BEFORE calling Vertex AI)
 * - Atomic idempotent USD-micros deduction (`image-gen:<key>`) via `CreditLedgerService.deduct`
 *   only for the exact number of valid images returned ($0 on upstream error or safety refusal)
 * - Metadata-only usage receipt via `GatewayV1Service.recordUsageReceipt`
 * - Zero-Data-Retention (`X-OpenAgents-ZDR: true` / `X-Psionic-ZDR: true` / `zdr: true`) isolation
 */
import crypto from "node:crypto"
import { Deferred, Duration, Effect, Option, Semaphore } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import * as Schema from "effect/Schema"
import {
  computeImageGenerationCostMicros,
  computeImageGenerationMaxCostMicros,
  resolveImageGenerationRateMicros,
  resolveImageGenerationReferenceRateMicros
} from "@openagentsinc/shared/credits.ts"
import { formatUsdMicrosFixed6 } from "@openagentsinc/shared/gateway.ts"
import {
  IMAGE_GENERATION_MODELS,
  type ImageGenerationDatum,
  type ImageGenerationRequest,
  ImageGenerationRequestSchema,
  type ImageGenerationResponse,
  isAllowedImageMimeType
} from "@openagentsinc/shared/image-generation.ts"
import { Db, Storage, type StorageApi } from "@openagentsinc/server-core/server"
import { Auth, AuthError } from "../Auth.ts"
import { CreditLedgerService, type CreditLedgerServiceApi } from "../CreditLedgerService.ts"
import {
  type BlobRegistryApi,
  BlobRegistryService,
  makeBlobRegistryService
} from "../db/index.ts"
import {
  D4_D6_MIGRATIONS,
  ensureDomainMigrations
} from "../domains/d4-d6-fleet-gateway-explorer/index.ts"
import { evaluateCloudPreFlightCreditGate } from "../lib/creditSubscriptionConvexAdapter.ts"
import { GatewayV1Error, GatewayV1Service, type GatewayV1ServiceApi } from "../GatewayV1Service.ts"
import {
  ImageGenerationInvalidRequest,
  ImageGenerationService,
  type ImageGenerationServiceApi,
  type ImageGenerationUpstreamExecutor,
  mapImageGenerationErrorToHttp,
  normalizeImageGenerationInput,
  ProviderUnavailable,
  StorageFailed
} from "../ImageGenerationService.ts"
import { makeGatewayRequestId } from "../lib/gatewayWireBridge.ts"
import {
  buildExpectedRequestUrl,
  isPrincipalAuthorizedForInference
} from "../lib/inferenceRequestNormalization.ts"
import { resolveEffectiveBillingTarget } from "../resolveEffectiveBillingTarget.ts"
import { buildChildProcessEnv } from "../ServerEnvConfig.ts"
import { TeamProjectStore } from "../TeamProjectStore.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const DEFAULT_IMAGE_TIMEOUT_MS = 90_000
// Allow up to 4 reference images (~8 MiB base64 each) + JSON envelope (~36 MiB ceiling)
const MAX_IMAGE_REQUEST_BODY_BYTES = 36 * 1024 * 1024
const MAX_IN_MEMORY_IMAGE_ARTIFACTS = 128
const MAX_IDEMPOTENCY_CACHE_ENTRIES = 512

const ROUTE_API_V1_IMAGES_GENERATIONS: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/v1/images/generations",
  authScope: "authenticated",
  summary:
    "Generate or edit images via Vertex AI Imagen 4 & Gemini Image billed to OpenAgents USD cloud credits"
}

const ROUTE_API_V1_IMAGES_GENERATIONS_OPTIONS: DeclaredRouteSpec = {
  method: "OPTIONS",
  path: "/api/v1/images/generations",
  authScope: "public",
  summary: "CORS preflight for /api/v1/images/generations"
}

const ROUTE_OPENAI_V1_IMAGES_GENERATIONS: DeclaredRouteSpec = {
  method: "POST",
  path: "/v1/images/generations",
  authScope: "authenticated",
  summary: "OpenAI-compatible /v1/images/generations alias billed to OpenAgents USD cloud credits"
}

const ROUTE_OPENAI_V1_IMAGES_GENERATIONS_OPTIONS: DeclaredRouteSpec = {
  method: "OPTIONS",
  path: "/v1/images/generations",
  authScope: "public",
  summary: "CORS preflight for /v1/images/generations"
}

const ROUTE_MESH_V1_IMAGES_GENERATIONS: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/mesh/v1/images/generations",
  authScope: "authenticated",
  summary: "Generate images via the OpenAgents Mesh v1 alias"
}

const ROUTE_MESH_V1_IMAGES_GENERATIONS_OPTIONS: DeclaredRouteSpec = {
  method: "OPTIONS",
  path: "/api/mesh/v1/images/generations",
  authScope: "public",
  summary: "CORS preflight for /api/mesh/v1/images/generations"
}

const ROUTE_API_V1_IMAGES_ARTIFACT_GET: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/v1/images/artifacts/:encodedKey",
  authScope: "authenticated",
  summary:
    "Stream a private account-scoped generated image artifact when response_format='url' was requested"
}

export const IMAGE_GENERATION_ROUTE_AUTH_SPECS = {
  v1ImagesGenerations: ROUTE_API_V1_IMAGES_GENERATIONS,
  v1ImagesGenerationsOptions: ROUTE_API_V1_IMAGES_GENERATIONS_OPTIONS,
  openAiImagesGenerations: ROUTE_OPENAI_V1_IMAGES_GENERATIONS,
  openAiImagesGenerationsOptions: ROUTE_OPENAI_V1_IMAGES_GENERATIONS_OPTIONS,
  meshV1ImagesGenerations: ROUTE_MESH_V1_IMAGES_GENERATIONS,
  meshV1ImagesGenerationsOptions: ROUTE_MESH_V1_IMAGES_GENERATIONS_OPTIONS,
  getGeneratedImageArtifact: ROUTE_API_V1_IMAGES_ARTIFACT_GET
} as const satisfies Record<string, DeclaredRouteSpec>

export const IMAGE_GENERATION_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  IMAGE_GENERATION_ROUTE_AUTH_SPECS
)

export interface ImageGenerationRoutesOptions {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly upstreamExecutor?: ImageGenerationUpstreamExecutor | undefined
  readonly timeoutMs?: number | undefined
}

const imageJsonResponse = (
  body: unknown,
  status = 200,
  extraHeaders?: Readonly<Record<string, string>>
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: {
      "cache-control": "no-store, private",
      "x-content-type-options": "nosniff",
      ...(extraHeaders ?? {})
    }
  }).pipe(Effect.orDie)

const corsPreflightResponse = () =>
  Effect.succeed(
    HttpServerResponse.empty({
      status: 204,
      headers: {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET, POST, OPTIONS",
        "access-control-allow-headers":
          "authorization, content-type, idempotency-key, x-idempotency-key, x-openagents-team-id, x-openagents-zdr, x-psionic-zdr, x-oa-task-budget, x-openagents-task-budget",
        "cache-control": "no-store"
      }
    })
  )

type OpenAiErrorType =
  | "invalid_request_error"
  | "authentication_error"
  | "billing_error"
  | "api_error"
  | "rate_limit_error"

const openAiErrorResponse = (
  status: number,
  type: OpenAiErrorType,
  code: string,
  message: string,
  extra?: Readonly<Record<string, unknown>>,
  extraHeaders?: Readonly<Record<string, string>>
) =>
  imageJsonResponse(
    {
      error: {
        message,
        type,
        code,
        ...(extra ?? {})
      },
      code,
      ...(extra ?? {})
    },
    status,
    {
      ...(status === 429 ? { "retry-after": "1" } : {}),
      ...(extraHeaders ?? {})
    }
  )

const readTaskBudgetHeader = (
  headers: Readonly<Record<string, string | undefined>>
): string | null => {
  const raw = (headers["x-oa-task-budget"] ?? headers["x-openagents-task-budget"] ?? "").trim()
  return raw.length > 0 ? raw : null
}

const readZdrHeader = (headers: Readonly<Record<string, string | undefined>>): boolean => {
  const raw = (headers["x-openagents-zdr"] ?? headers["x-psionic-zdr"] ?? "").trim().toLowerCase()
  return raw === "true" || raw === "1" || raw === "enforced" || raw === "strict"
}

const readIdempotencyHeader = (
  headers: Readonly<Record<string, string | undefined>>
): string | null => {
  const raw = (headers["idempotency-key"] ?? headers["x-idempotency-key"] ?? "").trim()
  if (raw.length === 0 || raw.length > 200) return null
  return /^[A-Za-z0-9._:-]+$/.test(raw) ? raw : null
}

const hashAccountScope = (accountId: string): string =>
  crypto.createHash("sha256").update(accountId.trim()).digest("hex").slice(0, 16)

const extensionForMime = (mime: string): string =>
  mime === "image/jpeg" ? "jpg" : mime === "image/webp" ? "webp" : "png"

const signArtifactToken = (secret: string, payloadJson: string): string => {
  const payloadB64 = Buffer.from(payloadJson, "utf8").toString("base64url")
  const sig = crypto.createHmac("sha256", secret).update(payloadB64).digest("base64url")
  return `${payloadB64}.${sig}`
}

const verifyArtifactToken = (
  secret: string,
  token: string
): {
  readonly key: string
  readonly accountHash: string
  readonly mimeType: string
  readonly storageId?: string | undefined
  readonly memId?: string | undefined
} | null => {
  const dot = token.indexOf(".")
  if (dot <= 0 || dot >= token.length - 1) return null
  const payloadB64 = token.slice(0, dot)
  const sig = token.slice(dot + 1)
  const expectedSig = crypto.createHmac("sha256", secret).update(payloadB64).digest("base64url")
  const sigBuf = Buffer.from(sig, "utf8")
  const expBuf = Buffer.from(expectedSig, "utf8")
  if (sigBuf.byteLength !== expBuf.byteLength || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null
  }
  const decodedToken = Schema.decodeUnknownOption(
    Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
  )(Buffer.from(payloadB64, "base64url").toString("utf8"))
  if (decodedToken._tag === "None") return null
  const parsed = decodedToken.value
  const key = typeof parsed["key"] === "string" ? parsed["key"] : ""
  const accountHash = typeof parsed["accountHash"] === "string" ? parsed["accountHash"] : ""
  const mimeType = typeof parsed["mimeType"] === "string" ? parsed["mimeType"] : ""
  if (!key.startsWith("generated-images/") || key.includes("..") || !isAllowedImageMimeType(mimeType)) {
    return null
  }
  return {
    key,
    accountHash,
    mimeType,
    ...(typeof parsed["storageId"] === "string" ? { storageId: parsed["storageId"] } : {}),
    ...(typeof parsed["memId"] === "string" ? { memId: parsed["memId"] } : {})
  }
}

export type MeteredImageGenerationOutcome =
  | {
      readonly ok: true
      readonly status: 200
      readonly payload: ImageGenerationResponse
      readonly headers: Readonly<Record<string, string>>
    }
  | {
      readonly ok: false
      readonly status: number
      readonly type: OpenAiErrorType
      readonly code: string
      readonly message: string
      readonly extra?: Readonly<Record<string, unknown>> | undefined
      readonly headers: Readonly<Record<string, string>>
    }

export interface MeteredImageGenerationController {
  readonly execute: (input: {
    readonly parsedReq: ImageGenerationRequest
    readonly billingAccountId: string
    readonly billingTeamId: string | null | undefined
    readonly actorAccountId: string
    readonly apiKeyId: string | null
    readonly apiKeyLabel: string
    readonly meterCredits: boolean
    readonly headerZdr: boolean
    readonly clientIdempotencyKey: string | null
    readonly taskBudgetId: string | null
    readonly requestOrigin: string
  }) => Effect.Effect<MeteredImageGenerationOutcome>
  readonly getMemoryArtifact: (
    memId: string
  ) =>
    | { readonly bytes: Uint8Array; readonly mimeType: string; readonly accountHash: string }
    | undefined
}

class InsufficientCreditsPrecheckError {
  readonly _tag = "InsufficientCreditsPrecheckError"
  readonly requiredMicros: number
  readonly availableMicros: number
  readonly codeOverride?: string | undefined
  readonly messageOverride?: string | undefined
  readonly extraOverride?: Readonly<Record<string, unknown>> | undefined
  constructor(
    requiredMicros: number,
    availableMicros: number,
    codeOverride?: string,
    messageOverride?: string,
    extraOverride?: Readonly<Record<string, unknown>>
  ) {
    this.requiredMicros = requiredMicros
    this.availableMicros = availableMicros
    this.codeOverride = codeOverride
    this.messageOverride = messageOverride
    this.extraOverride = extraOverride
  }
}

export const createMeteredImageGenerationController = (deps: {
  readonly imageService: ImageGenerationServiceApi
  readonly creditLedger: CreditLedgerServiceApi | null
  readonly gatewayV1: GatewayV1ServiceApi | null
  readonly blobRegistry?: BlobRegistryApi | null | undefined
  readonly storage?: StorageApi | null | undefined
  /** @deprecated Use `blobRegistry` / `storage` (`#15133`). */
  readonly convexAdmin?: unknown
  readonly artifactHmacSecret: string
  /** Set `0` in deterministic fiber-scheduled model tests to skip wall-clock timeout timers. */
  readonly timeoutMs: number
}): MeteredImageGenerationController => {
  const memoryArtifacts = new Map<
    string,
    { readonly bytes: Uint8Array; readonly mimeType: string; readonly accountHash: string }
  >()
  const inflightReservedByAccount = new Map<string, number>()
  const reservationGateSem = Semaphore.makeUnsafe(1)
  const inflightByIdempotencyKey = new Map<
    string,
    Deferred.Deferred<MeteredImageGenerationOutcome>
  >()
  const settledByIdempotencyKey = new Map<
    string,
    {
      readonly payload: ImageGenerationResponse
      readonly headers: Readonly<Record<string, string>>
    }
  >()

  const persistArtifactUrl = (args: {
    readonly origin: string
    readonly billingAccountId: string
    readonly bytes: Uint8Array
    readonly mimeType: string
    readonly index: number
  }): Effect.Effect<string, StorageFailed> =>
    Effect.gen(function* () {
      const accountHash = hashAccountScope(args.billingAccountId)
      const date = new Date().toISOString().slice(0, 10)
      const randId = crypto.randomUUID().replace(/-/g, "").slice(0, 16)
      const key = `generated-images/${accountHash}/${date}/${randId}-${args.index}.${extensionForMime(args.mimeType)}`

      if (deps.blobRegistry) {
        const blob = yield* deps.blobRegistry
          .putBlob({
            accountId: args.billingAccountId,
            objectKey: key,
            contentType: args.mimeType,
            bytes: args.bytes
          })
          .pipe(
            Effect.mapError(
              () =>
                new StorageFailed({ message: "Failed persisting generated image artifact." })
            )
          )
        const token = signArtifactToken(
          deps.artifactHmacSecret,
          JSON.stringify({ key, accountHash, mimeType: args.mimeType, storageId: blob.blobId })
        )
        return `${args.origin}/api/v1/images/artifacts/${encodeURIComponent(key)}?token=${encodeURIComponent(token)}`
      }

      if (deps.storage) {
        yield* deps.storage
          .disk()
          .putBytes(key, args.bytes, { contentType: args.mimeType })
          .pipe(
            Effect.mapError(
              () =>
                new StorageFailed({ message: "Failed persisting generated image artifact." })
            )
          )
        const token = signArtifactToken(
          deps.artifactHmacSecret,
          JSON.stringify({ key, accountHash, mimeType: args.mimeType, storageId: key })
        )
        return `${args.origin}/api/v1/images/artifacts/${encodeURIComponent(key)}?token=${encodeURIComponent(token)}`
      }

      const memId = `mem_${randId}_${args.index}`
      if (memoryArtifacts.size >= MAX_IN_MEMORY_IMAGE_ARTIFACTS) {
        const oldest = memoryArtifacts.keys().next().value
        if (oldest !== undefined) memoryArtifacts.delete(oldest)
      }
      memoryArtifacts.set(memId, {
        bytes: args.bytes,
        mimeType: args.mimeType,
        accountHash
      })
      const token = signArtifactToken(
        deps.artifactHmacSecret,
        JSON.stringify({ key, accountHash, mimeType: args.mimeType, memId })
      )
      return `${args.origin}/api/v1/images/artifacts/${encodeURIComponent(key)}?token=${encodeURIComponent(token)}`
    })

  return {
    getMemoryArtifact: (memId) => memoryArtifacts.get(memId),
    execute: (input) =>
      Effect.gen(function* () {
        const startedAtMs = Date.now()
        const requestId = makeGatewayRequestId()
        const effectiveZdr = input.headerZdr || input.parsedReq.zdr === true
        const zdrHeaders: Record<string, string> = effectiveZdr
          ? { "x-openagents-zdr": "enforced" }
          : {}

        const normalizedEither = yield* normalizeImageGenerationInput({
          prompt: input.parsedReq.prompt,
          model: input.parsedReq.model,
          n: input.parsedReq.n,
          size: input.parsedReq.size,
          imageSize: input.parsedReq.image_size,
          aspectRatio: input.parsedReq.aspect_ratio,
          quality: input.parsedReq.quality,
          responseFormat: input.parsedReq.response_format,
          outputMimeType: input.parsedReq.output_mime_type,
          negativePrompt: input.parsedReq.negative_prompt,
          seed: input.parsedReq.seed,
          personGeneration: input.parsedReq.person_generation,
          referenceImages: input.parsedReq.reference_images,
          zdr: effectiveZdr
        }).pipe(
          Effect.map((value) => ({ ok: true as const, value })),
          Effect.catchTag("ImageGenerationInvalidRequest", (err: ImageGenerationInvalidRequest) =>
            Effect.succeed({ ok: false as const, error: err })
          )
        )

        if (!normalizedEither.ok) {
          const err = normalizedEither.error
          const supportedSuffix =
            err.reason === "unknown_model"
              ? ` Supported models: ${IMAGE_GENERATION_MODELS.map((m) => m.id).join(", ")}.`
              : ""
          return {
            ok: false as const,
            status: 400,
            type: "invalid_request_error" as const,
            code: err.reason,
            message: `${err.message}${supportedSuffix}`,
            headers: zdrHeaders
          }
        }

        const normalized = normalizedEither.value
        const spec = normalized.spec
        const settlementKey = `image-gen:${input.clientIdempotencyKey ?? requestId}`
        const idempotencyCacheKey = input.clientIdempotencyKey
          ? `${input.billingAccountId}:${settlementKey}`
          : null

        if (idempotencyCacheKey !== null && !effectiveZdr) {
          const cachedSettled = settledByIdempotencyKey.get(idempotencyCacheKey)
          if (cachedSettled) {
            return {
              ok: true as const,
              status: 200 as const,
              payload: cachedSettled.payload,
              headers: {
                ...cachedSettled.headers,
                "x-openagents-idempotent-replay": "true"
              }
            }
          }
          const inflightExisting = inflightByIdempotencyKey.get(idempotencyCacheKey)
          if (inflightExisting) {
            const joined = yield* Deferred.await(inflightExisting)
            if (joined.ok) {
              return {
                ...joined,
                headers: {
                  ...joined.headers,
                  "x-openagents-idempotent-replay": "true"
                }
              }
            }
            return joined
          }
        }

        const inflightDeferred =
          idempotencyCacheKey !== null && !effectiveZdr
            ? yield* Deferred.make<MeteredImageGenerationOutcome>()
            : null
        if (inflightDeferred && idempotencyCacheKey !== null) {
          inflightByIdempotencyKey.set(idempotencyCacheKey, inflightDeferred)
        }

        const maxCostMicros = computeImageGenerationMaxCostMicros({
          model: spec.id,
          n: normalized.n,
          imageSize: normalized.sizeTier
        })

        const { creditLedger, gatewayV1 } = deps
        const { billingAccountId, billingTeamId, taskBudgetId } = input

        let reservationReleasedEarly = false
        const decrementReservedUnsafe = (reservedMicros: number): void => {
          if (reservedMicros <= 0 || reservationReleasedEarly) return
          reservationReleasedEarly = true
          const current = inflightReservedByAccount.get(billingAccountId) ?? 0
          const next = current - reservedMicros
          if (next <= 0) {
            inflightReservedByAccount.delete(billingAccountId)
          } else {
            inflightReservedByAccount.set(billingAccountId, next)
          }
        }

        const acquireCreditReservation = reservationGateSem.withPermits(1)(
          Effect.gen(function* () {
            if (
              !(
                input.meterCredits &&
                creditLedger &&
                creditLedger.enforceBalance &&
                maxCostMicros > 0
              )
            ) {
              return 0
            }
            const summary = yield* creditLedger.getAccountSummary(billingAccountId)
            if (billingTeamId) {
              const capCheck = yield* evaluateCloudPreFlightCreditGate({
                creditLedger,
                billingAccountId,
                billingTeamId,
                actorAccountId: input.actorAccountId,
                preloadedSummary: summary,
                requiredMicros: maxCostMicros
              })
              if (capCheck.blocked && capCheck.body["code"] === "member_spend_cap_exceeded") {
                return yield* Effect.fail(
                  new InsufficientCreditsPrecheckError(
                    maxCostMicros,
                    0,
                    "member_spend_cap_exceeded",
                    String(capCheck.body["error"] ?? "Monthly member spend cap reached."),
                    capCheck.body
                  )
                )
              }
            }
            const spendable = summary.spendableUsdMicros ?? summary.balanceUsdMicros
            const reserved = inflightReservedByAccount.get(billingAccountId) ?? 0
            const unreservedBalance = Math.max(0, spendable - reserved)
            if (unreservedBalance < maxCostMicros) {
              const isOverflowGate =
                summary.balanceUsdMicros >= maxCostMicros &&
                (summary.pausedReason != null || summary.keepGoingOnCredits === false)
              return yield* Effect.fail(
                new InsufficientCreditsPrecheckError(
                  maxCostMicros,
                  unreservedBalance,
                  isOverflowGate ? "subscription_credits_exhausted" : undefined,
                  isOverflowGate
                    ? summary.pausedReason === "payment_required"
                      ? "Subscription renewal payment is required and PAYG overflow is off."
                      : "Monthly subscription credits are exhausted and PAYG overflow is off."
                    : undefined,
                  isOverflowGate
                    ? {
                        keepGoingOnCredits: false,
                        pausedReason: summary.pausedReason ?? null,
                        balance_usd_micros: summary.balanceUsdMicros,
                        spendable_usd_micros: spendable
                      }
                    : undefined
                )
              )
            }
            inflightReservedByAccount.set(billingAccountId, reserved + maxCostMicros)
            return maxCostMicros
          })
        )

        const releaseCreditReservation = (reservedMicros: number) =>
          reservedMicros <= 0
            ? Effect.void
            : reservationGateSem.withPermits(1)(
                Effect.sync(() => {
                  decrementReservedUnsafe(reservedMicros)
                })
              )

        return yield* Effect.acquireUseRelease(
          acquireCreditReservation,
          (reservedMicros): Effect.Effect<MeteredImageGenerationOutcome> =>
            Effect.gen(function* () {
              let heldTaskBudgetMicros = 0
              if (taskBudgetId && gatewayV1) {
                const holdRes = yield* gatewayV1
                  .holdTaskBudget({
                    accountId: billingAccountId,
                    budgetId: taskBudgetId,
                    estMicros: Math.max(1_000, maxCostMicros)
                  })
                  .pipe(
                    Effect.map((v) => ({ ok: true as const, value: v })),
                    Effect.catch((err: GatewayV1Error) =>
                      Effect.succeed({ ok: false as const, error: err })
                    )
                  )
                if (!holdRes.ok) {
                  return {
                    ok: false as const,
                    status: holdRes.error.status,
                    type: "billing_error" as const,
                    code: holdRes.error.code,
                    message: holdRes.error.message,
                    headers: zdrHeaders
                  }
                }
                heldTaskBudgetMicros = holdRes.value.holdMicros
              }

              const controller = new AbortController()
              const rawGenerate = deps.imageService
                .generate({ normalized, signal: controller.signal })
                .pipe(Effect.onInterrupt(() => Effect.sync(() => controller.abort())))

              const upstreamOutcome =
                deps.timeoutMs > 0
                  ? yield* rawGenerate.pipe(
                      Effect.timeoutOption(Duration.millis(deps.timeoutMs)),
                      Effect.map((maybeResult) =>
                        Option.match(maybeResult, {
                          onNone: () => {
                            controller.abort()
                            return {
                              ok: false as const,
                              error: new ProviderUnavailable({
                                status: 504,
                                code: "upstream_timeout",
                                message: `Image generation timed out after ${deps.timeoutMs}ms.`
                              })
                            }
                          },
                          onSome: (value) => ({ ok: true as const, value })
                        })
                      ),
                      Effect.catch((error) => Effect.succeed({ ok: false as const, error }))
                    )
                  : yield* rawGenerate.pipe(
                      Effect.map((value) => ({ ok: true as const, value })),
                      Effect.catch((error) => Effect.succeed({ ok: false as const, error }))
                    )

              const completedAtMs = Date.now()

              if (!upstreamOutcome.ok) {
                if (taskBudgetId && gatewayV1 && heldTaskBudgetMicros > 0) {
                  yield* gatewayV1.settleTaskBudgetHold({
                    accountId: billingAccountId,
                    budgetId: taskBudgetId,
                    holdMicros: heldTaskBudgetMicros,
                    actualMicros: 0
                  })
                }
                if (gatewayV1 && !effectiveZdr) {
                  yield* gatewayV1.recordUsageReceipt({
                    requestId,
                    accountId: billingAccountId,
                    teamId: billingTeamId ?? null,
                    apiKeyId: input.apiKeyId,
                    apiKeyLabel: input.apiKeyLabel,
                    model: spec.id,
                    endpoint: "/api/v1/images/generations",
                    status: "failed",
                    promptTokens: 0,
                    completionTokens: 0,
                    cacheReadInputTokens: 0,
                    cacheWriteInputTokens: 0,
                    cacheReported: false,
                    billedCostUsdMicros: 0,
                    listCostUsdMicros: 0,
                    savedUsdMicros: 0,
                    plane: 4,
                    atLevel: 2,
                    modelMerkleRoot: null,
                    totalLatencyMs: Math.max(0, completedAtMs - startedAtMs),
                    timeToFirstTokenMs: null,
                    routingOverheadMs: null,
                    experimentSlug: null,
                    experimentVariant: null,
                    taskBudgetId,
                    createdAtMs: startedAtMs,
                    completedAtMs
                  })
                }
                const mapped = mapImageGenerationErrorToHttp(upstreamOutcome.error)
                return {
                  ok: false as const,
                  status: mapped.status,
                  type: mapped.type,
                  code: mapped.code,
                  message: mapped.message,
                  headers: zdrHeaders
                }
              }

              const generatedImages = upstreamOutcome.value.images
              let responseData: Array<ImageGenerationDatum> = []

              if (normalized.responseFormat === "url") {
                const persistedEither = yield* Effect.all(
                  generatedImages.map((img, idx) =>
                    persistArtifactUrl({
                      origin: input.requestOrigin,
                      billingAccountId,
                      bytes: img.bytes,
                      mimeType: img.mimeType,
                      index: idx
                    }).pipe(
                      Effect.map(
                        (url): ImageGenerationDatum => ({
                          url,
                          mime_type: img.mimeType,
                          ...(img.revisedPrompt !== undefined
                            ? { revised_prompt: img.revisedPrompt }
                            : {})
                        })
                      )
                    )
                  )
                ).pipe(
                  Effect.map((items) => ({ ok: true as const, items })),
                  Effect.catchTag("StorageFailed", (err) =>
                    Effect.succeed({ ok: false as const, error: err })
                  )
                )

                if (!persistedEither.ok) {
                  if (taskBudgetId && gatewayV1 && heldTaskBudgetMicros > 0) {
                    yield* gatewayV1.settleTaskBudgetHold({
                      accountId: billingAccountId,
                      budgetId: taskBudgetId,
                      holdMicros: heldTaskBudgetMicros,
                      actualMicros: 0
                    })
                  }
                  return {
                    ok: false as const,
                    status: 502,
                    type: "api_error" as const,
                    code: "storage_failed",
                    message: persistedEither.error.message,
                    headers: zdrHeaders
                  }
                }
                responseData = persistedEither.items
              } else {
                responseData = generatedImages.map(
                  (img): ImageGenerationDatum => ({
                    b64_json: img.b64Json,
                    mime_type: img.mimeType,
                    ...(img.revisedPrompt !== undefined && !effectiveZdr
                      ? { revised_prompt: img.revisedPrompt }
                      : {})
                  })
                )
              }

              const imagesGenerated = responseData.length
              const unitRateMicros = resolveImageGenerationRateMicros(spec.id, {
                imageSize: normalized.sizeTier
              })
              const refUnitRateMicros = resolveImageGenerationReferenceRateMicros(spec.id, {
                imageSize: normalized.sizeTier
              })
              const costMicros = computeImageGenerationCostMicros({
                model: spec.id,
                imageCount: imagesGenerated,
                imageSize: normalized.sizeTier
              })
              const listCostMicros = refUnitRateMicros * imagesGenerated
              const savedMicros = Math.max(0, listCostMicros - costMicros)

              let remainingBalanceMicros: number | undefined
              let alreadyDeductedInLedger = false
              if (input.meterCredits && creditLedger && costMicros > 0) {
                const deductRes = yield* reservationGateSem.withPermits(1)(
                  Effect.gen(function* () {
                    const out = yield* creditLedger.deduct({
                      accountId: billingAccountId,
                      teamId: billingTeamId ?? undefined,
                      actorAccountId: input.actorAccountId,
                      amountMicros: costMicros,
                      reason: "image_generation",
                      model: spec.id,
                      turnId: settlementKey,
                      idempotencyKey: settlementKey,
                      stopReason: "completed",
                      enforceBalance: creditLedger.enforceBalance,
                      upstreamCogsMicros: Math.floor(costMicros * 0.6),
                      revenueKind: "cloud_tool"
                    })
                    decrementReservedUnsafe(reservedMicros)
                    return out
                  })
                )
                remainingBalanceMicros = deductRes.balanceUsdMicros
                alreadyDeductedInLedger = deductRes.alreadyDeducted === true
              }

              if (taskBudgetId && gatewayV1 && heldTaskBudgetMicros > 0) {
                yield* gatewayV1.settleTaskBudgetHold({
                  accountId: billingAccountId,
                  budgetId: taskBudgetId,
                  holdMicros: heldTaskBudgetMicros,
                  actualMicros: alreadyDeductedInLedger ? 0 : costMicros
                })
              }

              if (gatewayV1 && !effectiveZdr && !alreadyDeductedInLedger) {
                yield* gatewayV1.recordUsageReceipt({
                  requestId,
                  accountId: billingAccountId,
                  teamId: billingTeamId ?? null,
                  apiKeyId: input.apiKeyId,
                  apiKeyLabel: input.apiKeyLabel,
                  model: spec.id,
                  endpoint: "/api/v1/images/generations",
                  status: "settled",
                  promptTokens: 0,
                  completionTokens: 0,
                  cacheReadInputTokens: 0,
                  cacheWriteInputTokens: 0,
                  cacheReported: false,
                  billedCostUsdMicros: costMicros,
                  listCostUsdMicros: listCostMicros,
                  savedUsdMicros: savedMicros,
                  plane: 4,
                  atLevel: 2,
                  modelMerkleRoot: null,
                  totalLatencyMs: Math.max(0, completedAtMs - startedAtMs),
                  timeToFirstTokenMs: null,
                  routingOverheadMs: null,
                  experimentSlug: null,
                  experimentVariant: null,
                  taskBudgetId,
                  createdAtMs: startedAtMs,
                  completedAtMs
                })
              }

              const responsePayload: ImageGenerationResponse = {
                created: Math.floor(completedAtMs / 1000),
                model: spec.id,
                data: responseData,
                usage: {
                  images_generated: imagesGenerated,
                  cost_micros: costMicros,
                  cost_usd_micros: costMicros,
                  cost_usd: formatUsdMicrosFixed6(costMicros),
                  ...(remainingBalanceMicros !== undefined
                    ? {
                        balance_micros: remainingBalanceMicros,
                        balance_usd_micros: remainingBalanceMicros
                      }
                    : {})
                },
                billing: {
                  currency: "USD",
                  pricing_unit: "per_image",
                  unit_price_usd_micros: unitRateMicros,
                  unit_price_usd: formatUsdMicrosFixed6(unitRateMicros),
                  images_generated: imagesGenerated,
                  cost_micros: costMicros,
                  cost_usd_micros: costMicros,
                  cost_usd: formatUsdMicrosFixed6(costMicros),
                  list_cost_usd_micros: listCostMicros,
                  list_cost_usd: formatUsdMicrosFixed6(listCostMicros),
                  saved_usd_micros: savedMicros,
                  saved_usd: formatUsdMicrosFixed6(savedMicros),
                  ...(remainingBalanceMicros !== undefined
                    ? {
                        balance_micros: remainingBalanceMicros,
                        balance_usd_micros: remainingBalanceMicros,
                        balance_usd: formatUsdMicrosFixed6(remainingBalanceMicros)
                      }
                    : {}),
                  resolution_tier: normalized.sizeTier
                },
                request_id: requestId
              }

              const responseHeaders: Record<string, string> = {
                "x-openagents-request-id": requestId,
                "x-oa-request-id": requestId,
                "x-oa-model": spec.id,
                "x-oa-images-generated": String(imagesGenerated),
                "x-openagents-cost-micros": String(costMicros),
                "x-oa-cost-usd-micros": String(costMicros),
                "x-oa-cost-usd": formatUsdMicrosFixed6(costMicros),
                "x-oa-backend": upstreamOutcome.value.backendId,
                ...(remainingBalanceMicros !== undefined
                  ? {
                      "x-openagents-balance-micros": String(remainingBalanceMicros),
                      "x-oa-balance-usd-micros": String(remainingBalanceMicros),
                      "x-oa-balance-usd": formatUsdMicrosFixed6(remainingBalanceMicros)
                    }
                  : {}),
                ...(alreadyDeductedInLedger
                  ? { "x-openagents-idempotent-replay": "true" }
                  : {}),
                ...zdrHeaders
              }

              if (idempotencyCacheKey !== null && !effectiveZdr) {
                if (settledByIdempotencyKey.size >= MAX_IDEMPOTENCY_CACHE_ENTRIES) {
                  const oldestKey = settledByIdempotencyKey.keys().next().value
                  if (oldestKey !== undefined) settledByIdempotencyKey.delete(oldestKey)
                }
                settledByIdempotencyKey.set(idempotencyCacheKey, {
                  payload: responsePayload,
                  headers: responseHeaders
                })
              }

              return {
                ok: true as const,
                status: 200 as const,
                payload: responsePayload,
                headers: responseHeaders
              }
            }),
          releaseCreditReservation
        ).pipe(
          Effect.catchIf(
            (e): e is InsufficientCreditsPrecheckError =>
              e instanceof InsufficientCreditsPrecheckError,
            (e) =>
              Effect.succeed<MeteredImageGenerationOutcome>({
                ok: false,
                status: 402,
                type: "billing_error",
                code: e.codeOverride ?? "insufficient_credits",
                message:
                  e.messageOverride ??
                  `Insufficient OpenAgents cloud credits for image generation. Required $${formatUsdMicrosFixed6(e.requiredMicros)}, available $${formatUsdMicrosFixed6(e.availableMicros)}. Top up credits at https://openagents.com/settings/credits.`,
                extra: {
                  required_micros: e.requiredMicros,
                  required_usd_micros: e.requiredMicros,
                  balance_micros: e.availableMicros,
                  balance_usd_micros: e.availableMicros,
                  ...(e.extraOverride ?? {})
                },
                headers: zdrHeaders
              })
          ),
          Effect.tap((finalOutcome) =>
            inflightDeferred
              ? Deferred.succeed(inflightDeferred, finalOutcome).pipe(Effect.ignore)
              : Effect.void
          ),
          Effect.ensuring(
            Effect.gen(function* () {
              if (inflightDeferred && idempotencyCacheKey !== null) {
                inflightByIdempotencyKey.delete(idempotencyCacheKey)
                const done = yield* Deferred.isDone(inflightDeferred)
                if (!done) {
                  yield* Deferred.succeed(inflightDeferred, {
                    ok: false,
                    status: 499,
                    type: "api_error",
                    code: "cancelled",
                    message: "Concurrent request interrupted.",
                    headers: zdrHeaders
                  }).pipe(Effect.ignore)
                }
              }
            })
          )
        )
      })
  }
}

export const makeImageGenerationRoutes = (options?: ImageGenerationRoutesOptions) =>
  HttpRouter.addAll(
    Effect.gen(function* () {
      const auth = yield* Auth
      const creditLedgerOpt = yield* Effect.serviceOption(CreditLedgerService)
      const creditLedger = creditLedgerOpt._tag === "Some" ? creditLedgerOpt.value : null
      const teamProjectStoreOpt = yield* Effect.serviceOption(TeamProjectStore)
      const teamProjectStore =
        teamProjectStoreOpt._tag === "Some" ? teamProjectStoreOpt.value : null
      const gatewayV1Opt = yield* Effect.serviceOption(GatewayV1Service)
      const gatewayV1 = gatewayV1Opt._tag === "Some" ? gatewayV1Opt.value : null
      const blobRegistryOpt = yield* Effect.serviceOption(BlobRegistryService)
      const storageOpt = yield* Effect.serviceOption(Storage)
      const dbOpt = yield* Effect.serviceOption(Db)
      const storage: StorageApi | null = Option.getOrNull(storageOpt)
      const blobRegistry: BlobRegistryApi | null =
        Option.isSome(blobRegistryOpt)
          ? blobRegistryOpt.value
          : Option.isSome(dbOpt)
            ? yield* Effect.gen(function* () {
                yield* ensureDomainMigrations(dbOpt.value, D4_D6_MIGRATIONS).pipe(Effect.ignore)
                const effectiveStorage =
                  storage ??
                  (yield* Effect.gen(function* () {
                    return yield* Storage
                  }).pipe(
                    Effect.provide(Storage.memoryDiskLayer(["private", "publicAssets", "artifacts"]))
                  ))
                return yield* makeBlobRegistryService.pipe(
                  Effect.provideService(Db, dbOpt.value),
                  Effect.provideService(Storage, effectiveStorage)
                )
              })
            : null
      const injectedImageServiceOpt = yield* Effect.serviceOption(ImageGenerationService)

      const env = options?.env ?? buildChildProcessEnv()
      const imageService =
        injectedImageServiceOpt._tag === "Some" && options?.upstreamExecutor === undefined
          ? injectedImageServiceOpt.value
          : ImageGenerationService.make({
              env,
              fetchImpl: options?.fetchImpl,
              upstreamExecutor: options?.upstreamExecutor
            })
      const timeoutMs =
        options?.timeoutMs === 0 ? 0 : Math.max(5_000, options?.timeoutMs ?? DEFAULT_IMAGE_TIMEOUT_MS)
      const artifactHmacSecret =
        (env["OA_SESSION_SECRET"] ?? "").trim() || crypto.randomBytes(32).toString("hex")

      const controller = createMeteredImageGenerationController({
        imageService,
        creditLedger,
        gatewayV1,
        blobRegistry,
        storage,
        artifactHmacSecret,
        timeoutMs
      })

      const handleGetArtifact = (req: HttpServerRequest.HttpServerRequest) =>
        Effect.gen(function* () {
          const expectedUrl = buildExpectedRequestUrl(req)
          const parsedUrl = new URL(expectedUrl)
          const principal = yield* auth.resolveHeaders(req.headers, req.method, expectedUrl)
          if (!isPrincipalAuthorizedForInference(principal, env)) {
            return yield* openAiErrorResponse(
              403,
              "authentication_error",
              "forbidden",
              "Not authorized to read generated image artifacts."
            )
          }

          const rawTeamHeader = req.headers["x-openagents-team-id"]
          const requestedTeamId = typeof rawTeamHeader === "string" ? rawTeamHeader.trim() : ""
          const resolvedBilling = yield* resolveEffectiveBillingTarget({
            accountId: principal.accountId,
            email: principal.email,
            organizationId: principal.organizationId,
            requestedTeamId,
            strictTeamMembership: true,
            teamProjectStore,
            creditLedger
          })
          if (!resolvedBilling.ok) {
            return yield* openAiErrorResponse(
              resolvedBilling.status,
              "authentication_error",
              "forbidden",
              resolvedBilling.error
            )
          }

          const prefix = "/api/v1/images/artifacts/"
          const rawEncodedKey = parsedUrl.pathname.startsWith(prefix)
            ? parsedUrl.pathname.slice(prefix.length)
            : ""
          let decodedKey = ""
          try {
            decodedKey = decodeURIComponent(rawEncodedKey)
          } catch {
            return yield* openAiErrorResponse(
              400,
              "invalid_request_error",
              "invalid_artifact_key",
              "Malformed artifact key encoding."
            )
          }
          if (!decodedKey.startsWith("generated-images/") || decodedKey.includes("..")) {
            return yield* openAiErrorResponse(
              403,
              "authentication_error",
              "forbidden_artifact_key",
              "Artifact key must start with generated-images/ and contain no path traversal."
            )
          }

          const token = (parsedUrl.searchParams.get("token") ?? "").trim()
          const verified = verifyArtifactToken(artifactHmacSecret, token)
          const callerAccountHash = hashAccountScope(resolvedBilling.billingAccountId)
          const personalAccountHash = hashAccountScope(principal.accountId)
          if (
            !verified ||
            verified.key !== decodedKey ||
            (verified.accountHash !== callerAccountHash &&
              verified.accountHash !== personalAccountHash)
          ) {
            return yield* openAiErrorResponse(
              403,
              "authentication_error",
              "forbidden_artifact",
              "Invalid or unauthorized image artifact token."
            )
          }

          if (verified.memId) {
            const mem = controller.getMemoryArtifact(verified.memId)
            if (!mem || mem.accountHash !== verified.accountHash) {
              return yield* openAiErrorResponse(
                404,
                "invalid_request_error",
                "artifact_not_found",
                "Generated image artifact was not found."
              )
            }
            return HttpServerResponse.uint8Array(mem.bytes, {
              status: 200,
              headers: {
                "content-type": verified.mimeType,
                "cache-control": "private, no-store",
                "x-content-type-options": "nosniff"
              }
            })
          }

          if (verified.storageId && blobRegistry !== null) {
            const loaded = yield* blobRegistry
              .getBlobBytes(verified.storageId)
              .pipe(Effect.option)
            if (Option.isNone(loaded)) {
              return yield* openAiErrorResponse(
                404,
                "invalid_request_error",
                "artifact_not_found",
                "Generated image artifact blob was not found."
              )
            }
            return HttpServerResponse.uint8Array(loaded.value.bytes, {
              status: 200,
              headers: {
                "content-type": verified.mimeType,
                "cache-control": "private, no-store",
                "x-content-type-options": "nosniff"
              }
            })
          }

          if (verified.storageId && storage !== null) {
            const loadedBytes = yield* storage
              .disk()
              .getBytes(verified.storageId)
              .pipe(Effect.option)
            if (Option.isNone(loadedBytes)) {
              return yield* openAiErrorResponse(
                404,
                "invalid_request_error",
                "artifact_not_found",
                "Generated image artifact blob was not found."
              )
            }
            return HttpServerResponse.uint8Array(loadedBytes.value, {
              status: 200,
              headers: {
                "content-type": verified.mimeType,
                "cache-control": "private, no-store",
                "x-content-type-options": "nosniff"
              }
            })
          }

          return yield* openAiErrorResponse(
            404,
            "invalid_request_error",
            "artifact_not_found",
            "Generated image artifact is unavailable."
          )
        }).pipe(
          Effect.catch((err) => {
            if (err instanceof AuthError) {
              return openAiErrorResponse(
                err.status ?? 401,
                "authentication_error",
                "unauthorized",
                err.message || "Authentication required."
              )
            }
            return openAiErrorResponse(
              500,
              "api_error",
              "internal_error",
              "Failed serving image artifact."
            )
          })
        )

      const handleGenerate = (req: HttpServerRequest.HttpServerRequest) =>
        Effect.gen(function* () {
          const expectedUrl = buildExpectedRequestUrl(req)
          const requestOrigin = new URL(expectedUrl).origin
          const reqHeaders = req.headers as Readonly<Record<string, string | undefined>>
          const headerZdr = readZdrHeader(reqHeaders)
          const clientIdempotencyKey = readIdempotencyHeader(reqHeaders)

          const principal = yield* auth.resolveHeaders(req.headers, req.method, expectedUrl)
          if (!isPrincipalAuthorizedForInference(principal, env)) {
            return yield* openAiErrorResponse(
              403,
              "authentication_error",
              "forbidden",
              "This account or API key is not authorized for OpenAgents hosted image generation."
            )
          }

          const rawTeamHeader = req.headers["x-openagents-team-id"]
          const requestedTeamId = typeof rawTeamHeader === "string" ? rawTeamHeader.trim() : ""

          const meterCredits =
            creditLedger !== null &&
            principal.authMethod !== "dev_local" &&
            principal.authMethod !== "nip98" &&
            principal.accountId.trim().length > 0

          const resolvedBilling = yield* resolveEffectiveBillingTarget({
            accountId: principal.accountId,
            email: principal.email,
            organizationId: principal.organizationId,
            requestedTeamId,
            strictTeamMembership: true,
            teamProjectStore,
            creditLedger: meterCredits ? creditLedger : null
          })
          if (!resolvedBilling.ok) {
            return yield* openAiErrorResponse(
              resolvedBilling.status,
              "authentication_error",
              "forbidden",
              resolvedBilling.error
            )
          }

          const rawText = yield* req.text.pipe(
            Effect.mapError(() => ({ _tag: "BodyReadError" as const }))
          )
          if (Buffer.byteLength(rawText, "utf8") > MAX_IMAGE_REQUEST_BODY_BYTES) {
            return yield* openAiErrorResponse(
              413,
              "invalid_request_error",
              "payload_too_large",
              `Image generation request exceeds ${MAX_IMAGE_REQUEST_BODY_BYTES} bytes.`
            )
          }

          const decodedJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))(
            rawText
          )
          if (decodedJson._tag === "None") {
            return yield* openAiErrorResponse(
              400,
              "invalid_request_error",
              "invalid_json",
              "Request body must be valid JSON."
            )
          }

          const decoded = Schema.decodeUnknownOption(ImageGenerationRequestSchema)(
            decodedJson.value
          )
          if (decoded._tag === "None") {
            return yield* openAiErrorResponse(
              400,
              "invalid_request_error",
              "invalid_request",
              "Invalid image generation request payload. Expected `prompt` (1..4000 chars) and optional `model`, `n` (1..4), `aspect_ratio` ('1:1'|'3:4'|'4:3'|'9:16'|'16:9'), `size` / `image_size` ('512'|'1K'|'2K'|'4K'), `response_format` ('b64_json'|'url'), `reference_images`."
            )
          }

          const outcome = yield* controller.execute({
            parsedReq: decoded.value,
            billingAccountId: resolvedBilling.billingAccountId,
            billingTeamId: resolvedBilling.billingTeamId,
            actorAccountId: principal.accountId,
            apiKeyId: principal.meshApiKeyId ?? null,
            apiKeyLabel: principal.label,
            meterCredits,
            headerZdr,
            clientIdempotencyKey,
            taskBudgetId: readTaskBudgetHeader(reqHeaders),
            requestOrigin
          })

          if (!outcome.ok) {
            return yield* openAiErrorResponse(
              outcome.status,
              outcome.type,
              outcome.code,
              outcome.message,
              outcome.extra,
              outcome.headers
            )
          }
          return yield* imageJsonResponse(outcome.payload, 200, outcome.headers)
        }).pipe(
          Effect.catch((err) => {
            if (err instanceof AuthError) {
              return openAiErrorResponse(
                err.status ?? 401,
                "authentication_error",
                "unauthorized",
                err.message || "Authentication required for /api/v1/images/generations."
              )
            }
            return openAiErrorResponse(
              400,
              "invalid_request_error",
              "body_read_error",
              "Unable to read image generation request body."
            )
          })
        )

      return [
        declareRoute(ROUTE_API_V1_IMAGES_GENERATIONS_OPTIONS, corsPreflightResponse),
        declareRoute(ROUTE_OPENAI_V1_IMAGES_GENERATIONS_OPTIONS, corsPreflightResponse),
        declareRoute(ROUTE_MESH_V1_IMAGES_GENERATIONS_OPTIONS, corsPreflightResponse),
        declareRoute(ROUTE_API_V1_IMAGES_ARTIFACT_GET, handleGetArtifact),
        declareRoute(ROUTE_API_V1_IMAGES_GENERATIONS, handleGenerate),
        declareRoute(ROUTE_OPENAI_V1_IMAGES_GENERATIONS, handleGenerate),
        declareRoute(ROUTE_MESH_V1_IMAGES_GENERATIONS, handleGenerate)
      ]
    })
  )

export const ImageGenerationRoutes = makeImageGenerationRoutes()
