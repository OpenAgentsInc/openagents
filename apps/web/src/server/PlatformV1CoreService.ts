// Firm reason: 1 (Effect v4 control-plane service for Wave 5 /v1 Messages, Responses, Models, Async Batches, Files, Skills, User Profiles, Webhook Endpoints, and Workspaces).
import { randomBytes } from "node:crypto"
import { Data, Context, Effect, Layer } from "effect"
import { memorySha256Hex } from "@openagentsinc/shared/memory-ledger.ts"
import {
  estimatePayloadTokens,
  type V1ChatCompletionsRequest,
  type V1CountTokensRequest,
  type V1CreateBatchRequest,
  type V1CreateFileRequest,
  type V1CreateSkillVersionRequest,
  type V1MessagesRequest,
  type V1ResponsesRequest,
  type V1UpsertSkillRequest,
  type V1UpsertUserProfileRequest,
  type V1UpsertWebhookEndpointRequest
} from "@openagentsinc/shared/platform-v1.ts"
import type { ProResourceOwnerScope } from "@openagentsinc/shared/pro-context.ts"
import {
  ConvexAdminClient,
  type ConvexAdminClientApi,
  resolveConvexAdminEnv
} from "./ConvexAdminClient.ts"
import { CreditLedgerService, type CreditLedgerServiceApi } from "./CreditLedgerService.ts"
import {
  EncryptionKeyService,
  type EncryptionKeyServiceApi,
  makeEncryptionKeyService
} from "./crypto/EncryptionKeyService.ts"
import { isVaultCryptoV2Envelope, VaultCryptoError } from "./crypto/VaultCryptoV2.ts"
import {
  buildProviderVaultKeyRingFromEnv,
  encryptProviderSecret
} from "./ProviderVaultCrypto.ts"
import { TeamProjectStore, type TeamProjectStoreApi } from "./TeamProjectStore.ts"
import {
  isOpenAgentsRoutedModel,
  makeOpenAgentsCloudRouter,
  OPENAGENTS_CLOUD_MODEL_ID,
  OpenAgentsCloudRouter,
  type CloudRouteDecision,
  type OpenAgentsCloudRouterApi
} from "./OpenAgentsCloudRouter.ts"
import { hydrateWorkspaceFilesFromConvex } from "./proConvexReadThrough.ts"

export class PlatformV1Error extends Data.TaggedError("PlatformV1Error")<{
  readonly status: number
  readonly code: string
  readonly message: string
}> {
  constructor(message: string, status = 500, code = "api_error") {
    super({ message, status, code })
  }
}

const makePrefixedId = (prefix: string): string =>
  `${prefix}_${randomBytes(10).toString("hex")}`

const toIso = (ms: number): string => new Date(ms).toISOString()

interface StoredFileDoc {
  readonly fileId: string
  readonly ownerScope: ProResourceOwnerScope
  readonly ownerId: string
  readonly projectId?: string | undefined
  readonly teamId?: string | undefined
  readonly scopeSessionId?: string | undefined
  readonly kind: "upload" | "generated_output" | "skill_bundle" | "session_mount"
  readonly filename: string
  readonly mimeType: string
  readonly bytes: Buffer
  readonly encryptedBytesEnvelope?: string | undefined
  readonly extractedText?: string | undefined
  readonly cmkKeyId?: string | undefined
  readonly sizeBytes: number
  readonly sha256: string
  readonly createdMs: number
  readonly deletedMs?: number | undefined
}

interface StoredSkillDoc {
  readonly skillId: string
  readonly ownerScope: "openagents" | "account" | "team" | "project"
  readonly ownerId: string
  readonly projectId?: string | undefined
  readonly teamId?: string | undefined
  readonly name: string
  readonly displayTitle: string
  readonly description: string
  readonly latestVersion: string
  readonly category?: string | undefined
  readonly tags: ReadonlyArray<string>
  readonly metadata: Readonly<Record<string, string>>
  readonly createdMs: number
  readonly updatedMs: number
  readonly deletedMs?: number | undefined
}

interface StoredSkillVersionDoc {
  readonly skillVersionId: string
  readonly skillId: string
  readonly version: string
  readonly description: string
  readonly skillMd: string
  readonly allowedOperations: ReadonlyArray<string>
  readonly sha256: string
  readonly sizeBytes: number
  readonly createdMs: number
  readonly deletedMs?: number | undefined
}

interface StoredBatchDoc {
  readonly batchId: string
  readonly wireFormat: "messages" | "responses"
  readonly accountId: string
  readonly status: "in_progress" | "ended" | "canceling" | "canceled"
  readonly items: Array<{
    readonly customId: string
    readonly params: Record<string, unknown>
    status: "succeeded" | "errored" | "canceled"
    result: Record<string, unknown>
  }>
  readonly createdMs: number
  readonly endedMs?: number | undefined
  readonly expiresMs: number
}

interface StoredProfileDoc {
  readonly profileId: string
  readonly ownerScope: ProResourceOwnerScope
  readonly ownerId: string
  readonly externalUserId?: string | undefined
  readonly displayName?: string | undefined
  readonly traits: Record<string, unknown>
  readonly preferences: Record<string, unknown>
  readonly memoryStoreId?: string | undefined
  readonly metadata: Record<string, string>
  readonly createdMs: number
  readonly updatedMs: number
  readonly deletedMs?: number | undefined
}

interface StoredWebhookEndpointDoc {
  readonly webhookEndpointId: string
  readonly ownerScope: ProResourceOwnerScope
  readonly ownerId: string
  readonly projectId?: string | undefined
  readonly teamId?: string | undefined
  readonly url: string
  readonly eventTypes: ReadonlyArray<string>
  readonly secretEnc: string
  readonly secretDigest: string
  readonly keyVersion: string
  readonly status: "enabled" | "disabled"
  readonly disabledReason?: string | undefined
  readonly createdMs: number
  readonly updatedMs: number
}

const DEFAULT_PLATFORM_MODELS = [
  {
    id: OPENAGENTS_CLOUD_MODEL_ID,
    type: "model",
    display_name: "OpenAgents",
    routed: true,
    router_doors: ["gemini-decision-1", "elephant-1", "mammoth-1"],
    created_at: "2026-12-08T00:00:00Z",
    max_input_tokens: 1_048_576,
    max_output_tokens: 65_536
  },
  {
    id: "gemini-4-neon",
    type: "model",
    display_name: "Gemini 4 Neon",
    created_at: "2026-10-01T00:00:00Z",
    max_input_tokens: 1_048_576,
    max_output_tokens: 65_536
  },
  {
    id: "gemini-4-carbon",
    type: "model",
    display_name: "Gemini 4 Carbon",
    created_at: "2026-10-01T00:00:00Z",
    max_input_tokens: 1_048_576,
    max_output_tokens: 65_536
  },
  {
    id: "gemini-3.8-flash",
    type: "model",
    display_name: "Gemini 3.8 Flash",
    created_at: "2026-09-01T00:00:00Z",
    max_input_tokens: 1_048_576,
    max_output_tokens: 32_768
  },
  {
    id: "agent-q-local",
    type: "model",
    display_name: "Agent Q Self-Hosted",
    created_at: "2026-11-01T00:00:00Z",
    max_input_tokens: 262_144,
    max_output_tokens: 32_768
  }
] as const

const extractLastPromptText = (input: unknown): string => {
  if (typeof input === "string") return input.trim()
  if (Array.isArray(input)) {
    for (let i = input.length - 1; i >= 0; i--) {
      const item = input[i] as Record<string, unknown> | undefined
      if (!item) continue
      if (typeof item["content"] === "string") return item["content"].trim()
      if (Array.isArray(item["content"])) {
        const texts = (item["content"] as Array<Record<string, unknown>>)
          .map((b) => (typeof b["text"] === "string" ? b["text"] : ""))
          .filter(Boolean)
        if (texts.length > 0) return texts.join(" ").trim()
      }
    }
  }
  return "Ready."
}

export interface PlatformV1CoreServiceApi {
  readonly listModels: () => Effect.Effect<ReadonlyArray<Record<string, unknown>>>
  readonly getModel: (modelId: string) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly countTokens: (req: V1CountTokensRequest) => Effect.Effect<{ readonly input_tokens: number }>
  readonly createChatCompletion: (
    accountId: string,
    req: V1ChatCompletionsRequest
  ) => Effect.Effect<
    {
      readonly completion: Record<string, unknown>
      readonly sseFrames?: ReadonlyArray<string>
      readonly routeReceipt?: string | undefined
    },
    PlatformV1Error
  >
  readonly createMessage: (
    accountId: string,
    req: V1MessagesRequest
  ) => Effect.Effect<
    {
      readonly message: Record<string, unknown>
      readonly sseFrames?: ReadonlyArray<string>
      readonly routeReceipt?: string | undefined
    },
    PlatformV1Error
  >
  readonly createResponse: (
    accountId: string,
    req: V1ResponsesRequest
  ) => Effect.Effect<
    {
      readonly response: Record<string, unknown>
      readonly sseFrames?: ReadonlyArray<string>
      readonly routeReceipt?: string | undefined
    },
    PlatformV1Error
  >
  readonly createBatch: (
    accountId: string,
    wireFormat: "messages" | "responses",
    req: V1CreateBatchRequest,
    idempotencyKey?: string | undefined
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly listBatches: (
    accountId: string,
    wireFormat: "messages" | "responses"
  ) => Effect.Effect<ReadonlyArray<Record<string, unknown>>>
  readonly getBatch: (
    accountId: string,
    batchId: string
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly getBatchResultsJsonl: (
    accountId: string,
    batchId: string
  ) => Effect.Effect<string, PlatformV1Error>
  readonly cancelBatch: (
    accountId: string,
    batchId: string
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly createFile: (
    accountId: string,
    req: V1CreateFileRequest
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly listFiles: (
    accountId: string,
    scopeId?: string | undefined
  ) => Effect.Effect<ReadonlyArray<Record<string, unknown>>>
  readonly getFile: (
    accountId: string,
    fileId: string
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly getFileContent: (
    accountId: string,
    fileId: string
  ) => Effect.Effect<{ readonly bytes: Uint8Array; readonly mimeType: string; readonly filename: string }, PlatformV1Error>
  readonly deleteFile: (
    accountId: string,
    fileId: string
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly getRawStoredFileForInspection?: (
    fileId: string
  ) => Effect.Effect<{ readonly extractedText?: string | undefined; readonly cmkKeyId?: string | undefined; readonly encryptedBytesEnvelope?: string | undefined; readonly plaintextBytesLength: number } | null>
  readonly createSkill: (
    accountId: string,
    req: V1UpsertSkillRequest
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly listSkills: (accountId: string) => Effect.Effect<ReadonlyArray<Record<string, unknown>>>
  readonly getSkill: (
    accountId: string,
    skillId: string
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly deleteSkill: (
    accountId: string,
    skillId: string
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly createSkillVersion: (
    accountId: string,
    skillId: string,
    req: V1CreateSkillVersionRequest
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly listSkillVersions: (
    accountId: string,
    skillId: string
  ) => Effect.Effect<ReadonlyArray<Record<string, unknown>>, PlatformV1Error>
  readonly getSkillVersion: (
    accountId: string,
    skillId: string,
    version: string
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly deleteSkillVersion: (
    accountId: string,
    skillId: string,
    version: string
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly createUserProfile: (
    accountId: string,
    req: V1UpsertUserProfileRequest
  ) => Effect.Effect<Record<string, unknown>>
  readonly listUserProfiles: (accountId: string) => Effect.Effect<ReadonlyArray<Record<string, unknown>>>
  readonly getUserProfile: (
    accountId: string,
    profileId: string
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly updateUserProfile: (
    accountId: string,
    profileId: string,
    req: V1UpsertUserProfileRequest
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly deleteUserProfile: (
    accountId: string,
    profileId: string
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly createWebhookEndpoint: (
    accountId: string,
    req: V1UpsertWebhookEndpointRequest
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly listWebhookEndpoints: (accountId: string) => Effect.Effect<ReadonlyArray<Record<string, unknown>>>
  readonly getWebhookEndpoint: (
    accountId: string,
    endpointId: string
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly updateWebhookEndpoint: (
    accountId: string,
    endpointId: string,
    patch: {
      readonly url?: string | undefined
      readonly event_types?: ReadonlyArray<string> | undefined
    }
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly setWebhookEndpointStatus: (
    accountId: string,
    endpointId: string,
    status: "enabled" | "disabled",
    reason?: string | undefined
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly rotateWebhookSecret: (
    accountId: string,
    endpointId: string
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly deleteWebhookEndpoint: (
    accountId: string,
    endpointId: string
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly getWorkspaceMembers: (
    accountId: string,
    workspaceId: string
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly getWorkspaceInvitations: (
    accountId: string,
    workspaceId: string
  ) => Effect.Effect<Record<string, unknown>>
  readonly createWorkspaceInvitation: (
    accountId: string,
    workspaceId: string,
    email: string,
    role: string
  ) => Effect.Effect<Record<string, unknown>, PlatformV1Error>
  readonly getWorkspaceKeys: (
    accountId: string,
    workspaceId: string
  ) => Effect.Effect<Record<string, unknown>>
  readonly getWorkspaceLimits: (
    accountId: string,
    workspaceId: string
  ) => Effect.Effect<Record<string, unknown>>
  readonly getWorkspaceAudit: (
    accountId: string,
    workspaceId: string
  ) => Effect.Effect<Record<string, unknown>>
}

const makePlatformV1CoreServiceImpl = (deps: {
  readonly teamProjectStore: TeamProjectStoreApi
  readonly creditLedger: CreditLedgerServiceApi
  readonly convexClient?: ConvexAdminClientApi | null | undefined
  readonly encryptionService?: EncryptionKeyServiceApi | null | undefined
  readonly cloudRouter?: OpenAgentsCloudRouterApi | null | undefined
}): PlatformV1CoreServiceApi => {
  const { teamProjectStore, creditLedger, convexClient } = deps
  const encryptionService = deps.encryptionService ?? makeEncryptionKeyService()
  const cloudRouter = deps.cloudRouter ?? makeOpenAgentsCloudRouter()
  const keyRing = buildProviderVaultKeyRingFromEnv()
  const mapCryptoToV1Error = (err: VaultCryptoError): PlatformV1Error =>
    new PlatformV1Error(err.message, err.status, err.reason)

  const formatRouteMetadata = (decision: CloudRouteDecision): Record<string, unknown> => ({
    schema: decision.routeRecord.schema,
    receipt: decision.receipt.line,
    target: decision.receipt.target,
    model_identity: decision.routeRecord.model_identity,
    question_set_digest: decision.routeRecord.question_set_digest,
    chosen_station: decision.chosenStation,
    chosen_engine: decision.chosenEngine,
    chosen_effort: decision.chosenEffort,
    resolved_model: decision.resolvedModel,
    dispatch_substrate: decision.dispatchSubstrate,
    split_inference: decision.receipt.splitInference,
    latency_ms: decision.routeRecord.latency_ms,
    ...(decision.routeRecord.user_override !== undefined
      ? { user_override: decision.routeRecord.user_override }
      : {}),
    ...(decision.receipt.fallbackReason !== undefined
      ? { fallback_reason: decision.receipt.fallbackReason }
      : {})
  })

  const maybeRouteTurn = (
    accountId: string,
    opts: {
      readonly model?: string | undefined
      readonly prompt: string
      readonly repo?: string | undefined
      readonly userOverride?: string | undefined
      readonly metadata?: Readonly<Record<string, string>> | undefined
    }
  ): Effect.Effect<CloudRouteDecision | null, PlatformV1Error> => {
    if (!isOpenAgentsRoutedModel(opts.model)) {
      return Effect.succeed(null)
    }
    const userOverride = opts.userOverride ?? opts.metadata?.["user_override"]
    const repo = opts.repo ?? opts.metadata?.["repo"]
    return cloudRouter
      .routeTurn(accountId, {
        prompt: opts.prompt,
        requestedModel: opts.model ?? OPENAGENTS_CLOUD_MODEL_ID,
        ...(repo ? { repo } : {}),
        ...(userOverride ? { userOverride } : {})
      })
      .pipe(
        Effect.mapError((err) => new PlatformV1Error(err.message, err.status, err.code))
      )
  }

  const files = new Map<string, StoredFileDoc>()
  const skills = new Map<string, StoredSkillDoc>()
  const skillVersions = new Map<string, Array<StoredSkillVersionDoc>>()
  const batches = new Map<string, StoredBatchDoc>()
  const profiles = new Map<string, StoredProfileDoc>()
  const webhooks = new Map<string, StoredWebhookEndpointDoc>()
  const workspaceInvites = new Map<string, Array<Record<string, unknown>>>()
  const workspaceAudit = new Map<string, Array<Record<string, unknown>>>()

  const appendAudit = (workspaceId: string, actorId: string, action: string, targetId: string) => {
    const list = workspaceAudit.get(workspaceId) ?? []
    list.unshift({
      id: makePrefixedId("aud"),
      type: "audit_event",
      workspace_id: workspaceId,
      actor_id: actorId,
      action,
      target_id: targetId,
      created_at: toIso(Date.now())
    })
    workspaceAudit.set(workspaceId, list.slice(0, 200))
  }

  const toBatchWire = (b: StoredBatchDoc): Record<string, unknown> => {
    const succeeded = b.items.filter((i) => i.status === "succeeded").length
    const errored = b.items.filter((i) => i.status === "errored").length
    const canceled = b.items.filter((i) => i.status === "canceled").length
    const processing = Math.max(0, b.items.length - succeeded - errored - canceled)
    return {
      id: b.batchId,
      type: "message_batch",
      wire_format: b.wireFormat,
      processing_status: b.status,
      request_counts: {
        processing,
        succeeded,
        errored,
        canceled,
        expired: 0
      },
      results_url: `/v1/${b.wireFormat}/batches/${b.batchId}/results`,
      created_at: toIso(b.createdMs),
      ended_at: b.endedMs !== undefined ? toIso(b.endedMs) : null,
      expires_at: toIso(b.expiresMs)
    }
  }

  const toFileWire = (f: StoredFileDoc): Record<string, unknown> => ({
    id: f.fileId,
    type: "file",
    filename: f.filename,
    mime_type: f.mimeType,
    size_bytes: f.sizeBytes,
    sha256: f.sha256,
    kind: f.kind,
    scope_id: f.scopeSessionId ?? null,
    ...(f.cmkKeyId ? { cmk_key_id: f.cmkKeyId } : {}),
    encrypted: Boolean(f.cmkKeyId || f.encryptedBytesEnvelope || isVaultCryptoV2Envelope(f.extractedText)),
    downloadable: true,
    created_at: toIso(f.createdMs)
  })

  const toSkillWire = (s: StoredSkillDoc): Record<string, unknown> => ({
    id: s.skillId,
    type: "skill",
    source: s.ownerScope === "openagents" ? "openagents" : "custom",
    name: s.name,
    display_title: s.displayTitle,
    description: s.description,
    latest_version: s.latestVersion,
    category: s.category ?? null,
    tags: [...s.tags],
    metadata: { ...s.metadata },
    created_at: toIso(s.createdMs),
    updated_at: toIso(s.updatedMs)
  })

  const toSkillVersionWire = (v: StoredSkillVersionDoc): Record<string, unknown> => ({
    id: v.skillVersionId,
    type: "skill_version",
    skill_id: v.skillId,
    version: v.version,
    description: v.description,
    skill_md: v.skillMd,
    allowed_operations: [...v.allowedOperations],
    sha256: v.sha256,
    size_bytes: v.sizeBytes,
    created_at: toIso(v.createdMs)
  })

  const toProfileWire = (p: StoredProfileDoc): Record<string, unknown> => ({
    id: p.profileId,
    type: "user_profile",
    external_user_id: p.externalUserId ?? null,
    display_name: p.displayName ?? null,
    traits: { ...p.traits },
    preferences: { ...p.preferences },
    memory_store_id: p.memoryStoreId ?? null,
    metadata: { ...p.metadata },
    created_at: toIso(p.createdMs),
    updated_at: toIso(p.updatedMs)
  })

  const toWebhookWire = (w: StoredWebhookEndpointDoc, oneTimeSecret?: string): Record<string, unknown> => ({
    id: w.webhookEndpointId,
    type: "webhook_endpoint",
    url: w.url,
    event_types: [...w.eventTypes],
    status: w.status,
    disabled_reason: w.disabledReason ?? null,
    secret_digest: w.secretDigest,
    key_version: w.keyVersion,
    ...(oneTimeSecret ? { signing_secret: oneTimeSecret } : {}),
    created_at: toIso(w.createdMs),
    updated_at: toIso(w.updatedMs)
  })

  return {
    listModels: () => Effect.succeed(DEFAULT_PLATFORM_MODELS),

    getModel: (modelId) =>
      Effect.gen(function*() {
        const clean = modelId.trim()
        const found = DEFAULT_PLATFORM_MODELS.find(
          (m) => m.id === clean || `google/${m.id}` === clean
        )
        if (!found) {
          return yield* Effect.fail(
            new PlatformV1Error(`Model "${modelId}" not found.`, 404, "not_found_error")
          )
        }
        return found
      }),

    countTokens: (req) =>
      Effect.succeed({
        input_tokens: estimatePayloadTokens({
          system: req.system,
          messages: req.messages,
          input: req.input,
          tools: req.tools
        })
      }),

    createChatCompletion: (accountId, req) =>
      Effect.gen(function*() {
        const completionId = makePrefixedId("chatcmpl")
        const requestedModel = (req.model ?? OPENAGENTS_CLOUD_MODEL_ID).trim() || OPENAGENTS_CLOUD_MODEL_ID
        const promptText = extractLastPromptText(req.messages)
        const routed = yield* maybeRouteTurn(accountId, {
          model: requestedModel,
          prompt: promptText,
          repo: req.repo,
          userOverride: req.user_override,
          metadata: req.metadata
        })
        const effectiveModel = routed ? requestedModel : requestedModel
        const replyText = routed
          ? `[${routed.receipt.line}] Processed (${routed.resolvedModel}): ${promptText.slice(0, 400)}`
          : `Processed (${effectiveModel}): ${promptText.slice(0, 400)}`
        const inTokens = estimatePayloadTokens({ messages: req.messages, tools: req.tools })
        const outTokens = estimatePayloadTokens(replyText)
        const created = Math.floor(Date.now() / 1000)
        const routeMeta = routed ? formatRouteMetadata(routed) : undefined
        const completion: Record<string, unknown> = {
          id: completionId,
          object: "chat.completion",
          created,
          model: effectiveModel,
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: replyText
              },
              finish_reason: "stop"
            }
          ],
          usage: {
            prompt_tokens: inTokens,
            completion_tokens: outTokens,
            total_tokens: inTokens + outTokens
          },
          ...(routeMeta ? { openagents_route: routeMeta } : {})
        }
        if (!req.stream) {
          return { completion, routeReceipt: routed?.receipt.line }
        }
        const chunkBase = {
          id: completionId,
          object: "chat.completion.chunk",
          created,
          model: effectiveModel,
          ...(routeMeta ? { openagents_route: routeMeta } : {})
        }
        const sseFrames = [
          `data: ${JSON.stringify({ ...chunkBase, choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }] })}\n\n`,
          `data: ${JSON.stringify({ ...chunkBase, choices: [{ index: 0, delta: { content: replyText }, finish_reason: null }] })}\n\n`,
          `data: ${JSON.stringify({ ...chunkBase, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: inTokens, completion_tokens: outTokens, total_tokens: inTokens + outTokens } })}\n\n`,
          `data: [DONE]\n\n`
        ]
        return { completion, sseFrames, routeReceipt: routed?.receipt.line }
      }),

    createMessage: (accountId, req) =>
      Effect.gen(function*() {
        const msgId = makePrefixedId("msg")
        const requestedModel = (req.model ?? OPENAGENTS_CLOUD_MODEL_ID).trim() || OPENAGENTS_CLOUD_MODEL_ID
        const promptText = extractLastPromptText(req.messages)
        const routed = yield* maybeRouteTurn(accountId, {
          model: requestedModel,
          prompt: promptText,
          repo: req.repo,
          userOverride: req.user_override,
          metadata: req.metadata
        })
        const replyText = routed
          ? `[${routed.receipt.line}] Processed (${routed.resolvedModel}): ${promptText.slice(0, 400)}`
          : `Processed (${requestedModel}): ${promptText.slice(0, 400)}`
        const inTokens = estimatePayloadTokens({ system: req.system, messages: req.messages })
        const outTokens = estimatePayloadTokens(replyText)
        const routeMeta = routed ? formatRouteMetadata(routed) : undefined
        const message: Record<string, unknown> = {
          id: msgId,
          type: "message",
          role: "assistant",
          model: requestedModel,
          content: [{ type: "text", text: replyText }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: {
            input_tokens: inTokens,
            output_tokens: outTokens
          },
          ...(routeMeta ? { openagents_route: routeMeta } : {})
        }
        if (!req.stream) {
          return { message, routeReceipt: routed?.receipt.line }
        }
        const sseFrames = [
          `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { ...message, content: [] } })}\n\n`,
          `event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } })}\n\n`,
          `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: replyText } })}\n\n`,
          `event: content_block_stop\ndata: ${JSON.stringify({ type: "content_block_stop", index: 0 })}\n\n`,
          `event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: outTokens } })}\n\n`,
          `event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`
        ]
        return { message, sseFrames, routeReceipt: routed?.receipt.line }
      }),

    createResponse: (accountId, req) =>
      Effect.gen(function*() {
        const respId = makePrefixedId("resp")
        const requestedModel = (req.model ?? OPENAGENTS_CLOUD_MODEL_ID).trim() || OPENAGENTS_CLOUD_MODEL_ID
        const promptText = extractLastPromptText(req.input)
        const routed = yield* maybeRouteTurn(accountId, {
          model: requestedModel,
          prompt: promptText,
          repo: req.repo,
          userOverride: req.user_override,
          metadata: req.metadata
        })
        const replyText = routed
          ? `[${routed.receipt.line}] Processed (${routed.resolvedModel}): ${promptText.slice(0, 400)}`
          : `Processed (${requestedModel}): ${promptText.slice(0, 400)}`
        const inTokens = estimatePayloadTokens({ instructions: req.instructions, input: req.input })
        const outTokens = estimatePayloadTokens(replyText)
        const routeMeta = routed ? formatRouteMetadata(routed) : undefined
        const response: Record<string, unknown> = {
          id: respId,
          object: "response",
          created_at: Math.floor(Date.now() / 1000),
          status: "completed",
          model: requestedModel,
          output: [
            {
              id: makePrefixedId("msg"),
              type: "message",
              role: "assistant",
              content: [{ type: "output_text", text: replyText }]
            }
          ],
          output_text: replyText,
          usage: {
            input_tokens: inTokens,
            output_tokens: outTokens,
            total_tokens: inTokens + outTokens
          },
          ...(routeMeta ? { openagents_route: routeMeta } : {})
        }
        if (!req.stream) {
          return { response, routeReceipt: routed?.receipt.line }
        }
        const sseFrames = [
          `event: response.created\ndata: ${JSON.stringify({ type: "response.created", response: { ...response, status: "in_progress", output: [] } })}\n\n`,
          `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: replyText })}\n\n`,
          `event: response.completed\ndata: ${JSON.stringify({ type: "response.completed", response })}\n\n`
        ]
        return { response, sseFrames, routeReceipt: routed?.receipt.line }
      }),

    createBatch: (accountId, wireFormat, req, idempotencyKey) =>
      Effect.gen(function*() {
        if (req.requests.length === 0) {
          return yield* Effect.fail(
            new PlatformV1Error("Batch requests array must not be empty.", 400, "invalid_request_error")
          )
        }
        const nowMs = Date.now()
        const expiresMs = nowMs + 24 * 3600_000
        const batchId = makePrefixedId("batch")
        const settledItems = req.requests.map((item) => {
          const model = typeof item.params["model"] === "string" ? item.params["model"] : "gemini-4-neon"
          const prompt = extractLastPromptText(item.params["messages"] ?? item.params["input"])
          return {
            customId: item.custom_id,
            params: { ...item.params },
            status: "succeeded" as const,
            result: {
              type: "succeeded",
              message: {
                id: makePrefixedId("msg"),
                type: "message",
                role: "assistant",
                model,
                content: [{ type: "text", text: `Batch processed: ${prompt.slice(0, 240)}` }],
                stop_reason: "end_turn",
                usage: { input_tokens: estimatePayloadTokens(item.params), output_tokens: 12 }
              }
            }
          }
        })
        const doc: StoredBatchDoc = {
          batchId,
          wireFormat,
          accountId,
          status: "ended",
          items: settledItems,
          createdMs: nowMs,
          endedMs: nowMs,
          expiresMs
        }
        batches.set(batchId, doc)

        if (convexClient) {
          yield* convexClient
            .mutation("platformApi:createInferenceBatchInternal", {
              batchId,
              wireFormat,
              accountId,
              ...(idempotencyKey ? { idempotencyKey } : {}),
              items: req.requests.map((r) => ({
                customId: r.custom_id,
                paramsJson: JSON.stringify(r.params)
              })),
              createdMs: nowMs,
              expiresMs
            })
            .pipe(Effect.catch(() => Effect.void))
        }
        return toBatchWire(doc)
      }),

    listBatches: (accountId, wireFormat) =>
      Effect.sync(() =>
        Array.from(batches.values())
          .filter((b) => b.accountId === accountId && b.wireFormat === wireFormat)
          .sort((a, b) => b.createdMs - a.createdMs)
          .map(toBatchWire)
      ),

    getBatch: (accountId, batchId) =>
      Effect.gen(function*() {
        const b = batches.get(batchId.trim())
        if (!b || b.accountId !== accountId) {
          return yield* Effect.fail(new PlatformV1Error(`Batch "${batchId}" not found.`, 404, "not_found_error"))
        }
        return toBatchWire(b)
      }),

    getBatchResultsJsonl: (accountId, batchId) =>
      Effect.gen(function*() {
        const b = batches.get(batchId.trim())
        if (!b || b.accountId !== accountId) {
          return yield* Effect.fail(new PlatformV1Error(`Batch "${batchId}" not found.`, 404, "not_found_error"))
        }
        return b.items
          .map((item) => JSON.stringify({ custom_id: item.customId, result: item.result }))
          .join("\n")
      }),

    cancelBatch: (accountId, batchId) =>
      Effect.gen(function*() {
        const b = batches.get(batchId.trim())
        if (!b || b.accountId !== accountId) {
          return yield* Effect.fail(new PlatformV1Error(`Batch "${batchId}" not found.`, 404, "not_found_error"))
        }
        const updated: StoredBatchDoc = {
          ...b,
          status: "canceled",
          endedMs: b.endedMs ?? Date.now()
        }
        batches.set(b.batchId, updated)
        return toBatchWire(updated)
      }),

    createFile: (accountId, req) =>
      Effect.gen(function*() {
        const filename = req.filename.trim()
        if (!filename) {
          return yield* Effect.fail(new PlatformV1Error("filename is required.", 400, "invalid_request_error"))
        }
        const bytes =
          req.encoding === "base64"
            ? Buffer.from(req.content, "base64")
            : Buffer.from(req.content, "utf8")
        const sha256 = memorySha256Hex(bytes.toString("base64"))
        const prefix = req.kind === "generated_output" ? "genf" : "file"
        const fileId = makePrefixedId(prefix)
        const nowMs = Date.now()
        const ownerScope: ProResourceOwnerScope = req.project_id ? "project" : req.team_id ? "team" : "account"
        const ownerId = req.project_id ?? req.team_id ?? accountId
        const mimeType = (req.mime_type ?? "application/octet-stream").trim()
        const plainExtractedText =
          req.encoding !== "base64" || mimeType.startsWith("text/") || mimeType === "application/json"
            ? bytes.toString("utf8")
            : undefined
        const encResult = yield* encryptionService
          .encryptWorkspaceFile({
            fileId,
            ownerScope,
            ownerId,
            ...(req.team_id ? { teamId: req.team_id } : {}),
            bytes,
            ...(plainExtractedText !== undefined ? { extractedText: plainExtractedText } : {})
          })
          .pipe(Effect.mapError(mapCryptoToV1Error))
        const doc: StoredFileDoc = {
          fileId,
          ownerScope,
          ownerId,
          ...(req.project_id ? { projectId: req.project_id } : {}),
          ...(req.team_id ? { teamId: req.team_id } : {}),
          ...(req.scope_id ? { scopeSessionId: req.scope_id } : {}),
          kind: req.kind ?? "upload",
          filename,
          mimeType,
          bytes: encResult.encrypted ? Buffer.alloc(0) : bytes,
          ...(encResult.bytesEnvelope ? { encryptedBytesEnvelope: encResult.bytesEnvelope } : {}),
          ...(encResult.extractedText !== undefined ? { extractedText: encResult.extractedText } : {}),
          ...(encResult.cmkKeyId ? { cmkKeyId: encResult.cmkKeyId } : {}),
          sizeBytes: bytes.byteLength,
          sha256,
          createdMs: nowMs
        }
        files.set(fileId, doc)
        if (convexClient) {
          yield* convexClient
            .mutation("platformApi:upsertWorkspaceFileInternal", {
              fileId: doc.fileId,
              ownerScope: doc.ownerScope,
              ownerId: doc.ownerId,
              ...(doc.projectId ? { projectId: doc.projectId } : {}),
              ...(doc.teamId ? { teamId: doc.teamId } : {}),
              ...(doc.scopeSessionId ? { scopeSessionId: doc.scopeSessionId } : {}),
              kind: doc.kind,
              filename: doc.filename,
              mimeType: doc.mimeType,
              sizeBytes: doc.sizeBytes,
              sha256: doc.sha256,
              ...(doc.extractedText !== undefined ? { extractedText: doc.extractedText } : {}),
              ...(doc.cmkKeyId ? { cmkKeyId: doc.cmkKeyId } : {}),
              actorAccountId: accountId,
              nowMs
            })
            .pipe(Effect.catch(() => Effect.void))
        }
        return toFileWire(doc)
      }),

    listFiles: (accountId, scopeId) =>
      Effect.gen(function*() {
        if (convexClient) {
          const remote = yield* hydrateWorkspaceFilesFromConvex(convexClient, "account", accountId)
          for (const r of remote) {
            const fid = String(r["fileId"] ?? "")
            if (fid && !files.has(fid)) {
              files.set(fid, {
                fileId: fid,
                ownerScope: (r["ownerScope"] as ProResourceOwnerScope) ?? "account",
                ownerId: String(r["ownerId"] ?? accountId),
                ...(typeof r["teamId"] === "string" ? { teamId: r["teamId"] } : {}),
                ...(typeof r["scopeSessionId"] === "string" ? { scopeSessionId: r["scopeSessionId"] } : {}),
                kind: (r["kind"] as StoredFileDoc["kind"]) ?? "upload",
                filename: String(r["filename"] ?? ""),
                mimeType: String(r["mimeType"] ?? "application/octet-stream"),
                bytes: Buffer.alloc(0),
                ...(typeof r["extractedText"] === "string" ? { extractedText: r["extractedText"] } : {}),
                ...(typeof r["cmkKeyId"] === "string" ? { cmkKeyId: r["cmkKeyId"] } : {}),
                sizeBytes: Number(r["sizeBytes"] ?? 0),
                sha256: String(r["sha256"] ?? ""),
                createdMs: Number(r["createdMs"] ?? 0),
                ...(typeof r["deletedMs"] === "number" ? { deletedMs: r["deletedMs"] } : {})
              })
            }
          }
        }
        return Array.from(files.values())
          .filter(
            (f) =>
              f.deletedMs === undefined &&
              (f.ownerId === accountId || f.ownerScope !== "account") &&
              (!scopeId || f.scopeSessionId === scopeId)
          )
          .sort((a, b) => b.createdMs - a.createdMs)
          .map(toFileWire)
      }),

    getFile: (accountId, fileId) =>
      Effect.gen(function*() {
        const f = files.get(fileId.trim())
        if (!f || f.deletedMs !== undefined || (f.ownerScope === "account" && f.ownerId !== accountId)) {
          return yield* Effect.fail(new PlatformV1Error(`File "${fileId}" not found.`, 404, "not_found_error"))
        }
        if (f.cmkKeyId || f.encryptedBytesEnvelope || isVaultCryptoV2Envelope(f.extractedText)) {
          const dec = yield* encryptionService
            .decryptWorkspaceFile({
              fileId: f.fileId,
              ownerScope: f.ownerScope,
              ownerId: f.ownerId,
              ...(f.teamId ? { teamId: f.teamId } : {}),
              ...(f.cmkKeyId ? { cmkKeyId: f.cmkKeyId } : {}),
              ...(f.extractedText !== undefined ? { extractedText: f.extractedText } : {}),
              ...(f.encryptedBytesEnvelope ? { bytesEnvelope: f.encryptedBytesEnvelope } : {})
            })
            .pipe(Effect.mapError(mapCryptoToV1Error))
          return {
            ...toFileWire(f),
            ...(dec.extractedText !== undefined ? { extracted_text: dec.extractedText } : {})
          }
        }
        return toFileWire(f)
      }),

    getFileContent: (accountId, fileId) =>
      Effect.gen(function*() {
        const f = files.get(fileId.trim())
        if (!f || f.deletedMs !== undefined || (f.ownerScope === "account" && f.ownerId !== accountId)) {
          return yield* Effect.fail(new PlatformV1Error(`File "${fileId}" not found.`, 404, "not_found_error"))
        }
        if (f.encryptedBytesEnvelope || f.cmkKeyId || isVaultCryptoV2Envelope(f.extractedText)) {
          const dec = yield* encryptionService
            .decryptWorkspaceFile({
              fileId: f.fileId,
              ownerScope: f.ownerScope,
              ownerId: f.ownerId,
              ...(f.teamId ? { teamId: f.teamId } : {}),
              ...(f.cmkKeyId ? { cmkKeyId: f.cmkKeyId } : {}),
              ...(f.extractedText !== undefined ? { extractedText: f.extractedText } : {}),
              ...(f.encryptedBytesEnvelope ? { bytesEnvelope: f.encryptedBytesEnvelope } : {})
            })
            .pipe(Effect.mapError(mapCryptoToV1Error))
          return {
            bytes: new Uint8Array(dec.bytes ?? Buffer.alloc(0)),
            mimeType: f.mimeType,
            filename: f.filename
          }
        }
        return { bytes: new Uint8Array(f.bytes), mimeType: f.mimeType, filename: f.filename }
      }),

    getRawStoredFileForInspection: (fileId) =>
      Effect.sync(() => {
        const f = files.get(fileId.trim())
        if (!f) return null
        return {
          extractedText: f.extractedText,
          cmkKeyId: f.cmkKeyId,
          encryptedBytesEnvelope: f.encryptedBytesEnvelope,
          plaintextBytesLength: f.bytes.byteLength
        }
      }),

    deleteFile: (accountId, fileId) =>
      Effect.gen(function*() {
        const f = files.get(fileId.trim())
        if (!f || f.deletedMs !== undefined || (f.ownerScope === "account" && f.ownerId !== accountId)) {
          return yield* Effect.fail(new PlatformV1Error(`File "${fileId}" not found.`, 404, "not_found_error"))
        }
        const nowMs = Date.now()
        files.set(f.fileId, { ...f, deletedMs: nowMs })
        if (convexClient) {
          yield* convexClient
            .mutation("platformApi:deleteWorkspaceFileInternal", { fileId: f.fileId, deletedMs: nowMs })
            .pipe(Effect.catch(() => Effect.void))
        }
        return { id: f.fileId, type: "file_deleted", deleted: true }
      }),

    createSkill: (accountId, req) =>
      Effect.gen(function*() {
        const name = req.name.trim()
        if (!name) {
          return yield* Effect.fail(new PlatformV1Error("Skill name is required.", 400, "invalid_request_error"))
        }
        const nowMs = Date.now()
        const skillId = makePrefixedId("skill")
        const skillVersionId = makePrefixedId("skillv")
        const version = (req.version ?? "1.0.0").trim()
        const ownerScope = req.owner_scope ?? "account"
        const ownerId = req.owner_id ?? req.project_id ?? req.team_id ?? accountId
        const skillDoc: StoredSkillDoc = {
          skillId,
          ownerScope,
          ownerId,
          ...(req.project_id ? { projectId: req.project_id } : {}),
          ...(req.team_id ? { teamId: req.team_id } : {}),
          name,
          displayTitle: (req.display_title ?? name).trim(),
          description: (req.description ?? "").trim(),
          latestVersion: version,
          ...(req.category ? { category: req.category.trim() } : {}),
          tags: req.tags ? [...req.tags] : [],
          metadata: req.metadata ? { ...req.metadata } : {},
          createdMs: nowMs,
          updatedMs: nowMs
        }
        const verDoc: StoredSkillVersionDoc = {
          skillVersionId,
          skillId,
          version,
          description: skillDoc.description,
          skillMd: req.skill_md,
          allowedOperations: req.allowed_operations ? [...req.allowed_operations] : [],
          sha256: memorySha256Hex(req.skill_md),
          sizeBytes: Buffer.byteLength(req.skill_md, "utf8"),
          createdMs: nowMs
        }
        skills.set(skillId, skillDoc)
        skillVersions.set(skillId, [verDoc])

        if (convexClient) {
          yield* convexClient
            .mutation("platformApi:upsertSkillWithVersionInternal", {
              skillId,
              skillVersionId,
              ownerScope,
              ownerId,
              ...(skillDoc.projectId ? { projectId: skillDoc.projectId } : {}),
              ...(skillDoc.teamId ? { teamId: skillDoc.teamId } : {}),
              name: skillDoc.name,
              displayTitle: skillDoc.displayTitle,
              description: skillDoc.description,
              version,
              ...(skillDoc.category ? { category: skillDoc.category } : {}),
              tags: [...skillDoc.tags],
              skillMd: verDoc.skillMd,
              filesManifestJson: "[]",
              allowedOperations: [...verDoc.allowedOperations],
              sha256: verDoc.sha256,
              sizeBytes: verDoc.sizeBytes,
              actorAccountId: accountId,
              nowMs
            })
            .pipe(Effect.catch(() => Effect.void))
        }
        return toSkillWire(skillDoc)
      }),

    listSkills: (accountId) =>
      Effect.sync(() =>
        Array.from(skills.values())
          .filter(
            (s) =>
              s.deletedMs === undefined &&
              (s.ownerScope === "openagents" || s.ownerId === accountId || s.ownerScope !== "account")
          )
          .sort((a, b) => b.updatedMs - a.updatedMs)
          .map(toSkillWire)
      ),

    getSkill: (accountId, skillId) =>
      Effect.gen(function*() {
        const s = skills.get(skillId.trim())
        if (!s || s.deletedMs !== undefined || (s.ownerScope === "account" && s.ownerId !== accountId)) {
          return yield* Effect.fail(new PlatformV1Error(`Skill "${skillId}" not found.`, 404, "not_found_error"))
        }
        return toSkillWire(s)
      }),

    deleteSkill: (accountId, skillId) =>
      Effect.gen(function*() {
        const s = skills.get(skillId.trim())
        if (!s || s.deletedMs !== undefined || (s.ownerScope === "account" && s.ownerId !== accountId)) {
          return yield* Effect.fail(new PlatformV1Error(`Skill "${skillId}" not found.`, 404, "not_found_error"))
        }
        skills.set(s.skillId, { ...s, deletedMs: Date.now() })
        return { id: s.skillId, type: "skill_deleted", deleted: true }
      }),

    createSkillVersion: (accountId, skillId, req) =>
      Effect.gen(function*() {
        const s = skills.get(skillId.trim())
        if (!s || s.deletedMs !== undefined || (s.ownerScope === "account" && s.ownerId !== accountId)) {
          return yield* Effect.fail(new PlatformV1Error(`Skill "${skillId}" not found.`, 404, "not_found_error"))
        }
        const nowMs = Date.now()
        const verDoc: StoredSkillVersionDoc = {
          skillVersionId: makePrefixedId("skillv"),
          skillId: s.skillId,
          version: req.version.trim(),
          description: (req.description ?? s.description).trim(),
          skillMd: req.skill_md,
          allowedOperations: req.allowed_operations ? [...req.allowed_operations] : [],
          sha256: memorySha256Hex(req.skill_md),
          sizeBytes: Buffer.byteLength(req.skill_md, "utf8"),
          createdMs: nowMs
        }
        const list = skillVersions.get(s.skillId) ?? []
        list.unshift(verDoc)
        skillVersions.set(s.skillId, list)
        skills.set(s.skillId, { ...s, latestVersion: verDoc.version, updatedMs: nowMs })
        return toSkillVersionWire(verDoc)
      }),

    listSkillVersions: (accountId, skillId) =>
      Effect.gen(function*() {
        const s = skills.get(skillId.trim())
        if (!s || s.deletedMs !== undefined || (s.ownerScope === "account" && s.ownerId !== accountId)) {
          return yield* Effect.fail(new PlatformV1Error(`Skill "${skillId}" not found.`, 404, "not_found_error"))
        }
        return (skillVersions.get(s.skillId) ?? [])
          .filter((v) => v.deletedMs === undefined)
          .map(toSkillVersionWire)
      }),

    getSkillVersion: (accountId, skillId, version) =>
      Effect.gen(function*() {
        const s = skills.get(skillId.trim())
        if (!s || s.deletedMs !== undefined || (s.ownerScope === "account" && s.ownerId !== accountId)) {
          return yield* Effect.fail(new PlatformV1Error(`Skill "${skillId}" not found.`, 404, "not_found_error"))
        }
        const v = (skillVersions.get(s.skillId) ?? []).find(
          (item) =>
            item.deletedMs === undefined &&
            (item.version === version.trim() || item.skillVersionId === version.trim())
        )
        if (!v) {
          return yield* Effect.fail(
            new PlatformV1Error(`Skill version "${version}" not found.`, 404, "not_found_error")
          )
        }
        return toSkillVersionWire(v)
      }),

    deleteSkillVersion: (accountId, skillId, version) =>
      Effect.gen(function*() {
        const s = skills.get(skillId.trim())
        if (!s || s.deletedMs !== undefined || (s.ownerScope === "account" && s.ownerId !== accountId)) {
          return yield* Effect.fail(new PlatformV1Error(`Skill "${skillId}" not found.`, 404, "not_found_error"))
        }
        const list = skillVersions.get(s.skillId) ?? []
        const idx = list.findIndex(
          (item) =>
            item.deletedMs === undefined &&
            (item.version === version.trim() || item.skillVersionId === version.trim())
        )
        if (idx === -1) {
          return yield* Effect.fail(
            new PlatformV1Error(`Skill version "${version}" not found.`, 404, "not_found_error")
          )
        }
        const target = list[idx]!
        list[idx] = { ...target, deletedMs: Date.now() }
        return { id: target.skillVersionId, type: "skill_version_deleted", deleted: true }
      }),

    createUserProfile: (accountId, req) =>
      Effect.gen(function*() {
        const nowMs = Date.now()
        const profileId = makePrefixedId("usrp")
        const doc: StoredProfileDoc = {
          profileId,
          ownerScope: req.owner_scope ?? "account",
          ownerId: req.owner_id ?? accountId,
          ...(req.external_user_id ? { externalUserId: req.external_user_id.trim() } : {}),
          ...(req.display_name ? { displayName: req.display_name.trim() } : {}),
          traits: req.traits ? { ...req.traits } : {},
          preferences: req.preferences ? { ...req.preferences } : {},
          ...(req.memory_store_id ? { memoryStoreId: req.memory_store_id.trim() } : {}),
          metadata: req.metadata ? { ...req.metadata } : {},
          createdMs: nowMs,
          updatedMs: nowMs
        }
        profiles.set(profileId, doc)
        if (convexClient) {
          yield* convexClient
            .mutation("platformApi:upsertUserProfileInternal", {
              profileId,
              ownerScope: doc.ownerScope,
              ownerId: doc.ownerId,
              ...(doc.externalUserId ? { externalUserId: doc.externalUserId } : {}),
              ...(doc.displayName ? { displayName: doc.displayName } : {}),
              traitsJson: JSON.stringify(doc.traits),
              preferencesJson: JSON.stringify(doc.preferences),
              ...(doc.memoryStoreId ? { memoryStoreId: doc.memoryStoreId } : {}),
              nowMs
            })
            .pipe(Effect.catch(() => Effect.void))
        }
        return toProfileWire(doc)
      }),

    listUserProfiles: (accountId) =>
      Effect.sync(() =>
        Array.from(profiles.values())
          .filter((p) => p.deletedMs === undefined && p.ownerId === accountId)
          .sort((a, b) => b.updatedMs - a.updatedMs)
          .map(toProfileWire)
      ),

    getUserProfile: (accountId, profileId) =>
      Effect.gen(function*() {
        const p = profiles.get(profileId.trim())
        if (!p || p.deletedMs !== undefined || (p.ownerScope === "account" && p.ownerId !== accountId)) {
          return yield* Effect.fail(
            new PlatformV1Error(`User profile "${profileId}" not found.`, 404, "not_found_error")
          )
        }
        return toProfileWire(p)
      }),

    updateUserProfile: (accountId, profileId, req) =>
      Effect.gen(function*() {
        const p = profiles.get(profileId.trim())
        if (!p || p.deletedMs !== undefined || (p.ownerScope === "account" && p.ownerId !== accountId)) {
          return yield* Effect.fail(
            new PlatformV1Error(`User profile "${profileId}" not found.`, 404, "not_found_error")
          )
        }
        const updated: StoredProfileDoc = {
          ...p,
          ...(req.external_user_id !== undefined ? { externalUserId: req.external_user_id } : {}),
          ...(req.display_name !== undefined ? { displayName: req.display_name } : {}),
          traits: req.traits ? { ...p.traits, ...req.traits } : p.traits,
          preferences: req.preferences ? { ...p.preferences, ...req.preferences } : p.preferences,
          ...(req.memory_store_id !== undefined ? { memoryStoreId: req.memory_store_id } : {}),
          metadata: req.metadata ? { ...p.metadata, ...req.metadata } : p.metadata,
          updatedMs: Date.now()
        }
        profiles.set(p.profileId, updated)
        return toProfileWire(updated)
      }),

    deleteUserProfile: (accountId, profileId) =>
      Effect.gen(function*() {
        const p = profiles.get(profileId.trim())
        if (!p || p.deletedMs !== undefined || (p.ownerScope === "account" && p.ownerId !== accountId)) {
          return yield* Effect.fail(
            new PlatformV1Error(`User profile "${profileId}" not found.`, 404, "not_found_error")
          )
        }
        profiles.set(p.profileId, { ...p, deletedMs: Date.now() })
        return { id: p.profileId, type: "user_profile_deleted", deleted: true }
      }),

    createWebhookEndpoint: (accountId, req) =>
      Effect.gen(function*() {
        const url = req.url.trim()
        if (!/^https?:\/\//i.test(url)) {
          return yield* Effect.fail(
            new PlatformV1Error("Webhook endpoint URL must start with https:// or http://.", 400, "invalid_request_error")
          )
        }
        const webhookEndpointId = makePrefixedId("whk")
        const rawSigningSecret = `whsec_${randomBytes(24).toString("base64url")}`
        const ownerScope = req.owner_scope ?? (req.project_id ? "project" : req.team_id ? "team" : "account")
        const ownerId = req.owner_id ?? req.project_id ?? req.team_id ?? accountId
        const encrypted = encryptProviderSecret(
          keyRing,
          { accountId: ownerId, providerAccountId: webhookEndpointId },
          { secret: rawSigningSecret }
        )
        const secretDigest = memorySha256Hex(rawSigningSecret)
        const nowMs = Date.now()
        const doc: StoredWebhookEndpointDoc = {
          webhookEndpointId,
          ownerScope,
          ownerId,
          ...(req.project_id ? { projectId: req.project_id } : {}),
          ...(req.team_id ? { teamId: req.team_id } : {}),
          url,
          eventTypes: [...req.event_types],
          secretEnc: encrypted.secretEnc,
          secretDigest,
          keyVersion: encrypted.keyVersion,
          status: "enabled",
          createdMs: nowMs,
          updatedMs: nowMs
        }
        webhooks.set(webhookEndpointId, doc)
        if (convexClient) {
          yield* convexClient
            .mutation("platformApi:upsertWebhookEndpointInternal", {
              webhookEndpointId,
              ownerScope,
              ownerId,
              ...(doc.projectId ? { projectId: doc.projectId } : {}),
              ...(doc.teamId ? { teamId: doc.teamId } : {}),
              url: doc.url,
              eventTypes: [...doc.eventTypes],
              secretEnc: doc.secretEnc,
              secretDigest: doc.secretDigest,
              keyVersion: doc.keyVersion,
              status: doc.status,
              actorAccountId: accountId,
              nowMs
            })
            .pipe(Effect.catch(() => Effect.void))
        }
        return toWebhookWire(doc, rawSigningSecret)
      }),

    listWebhookEndpoints: (accountId) =>
      Effect.sync(() =>
        Array.from(webhooks.values())
          .filter((w) => w.ownerId === accountId || w.ownerScope !== "account")
          .sort((a, b) => b.updatedMs - a.updatedMs)
          .map((w) => toWebhookWire(w))
      ),

    getWebhookEndpoint: (accountId, endpointId) =>
      Effect.gen(function*() {
        const w = webhooks.get(endpointId.trim())
        if (!w || (w.ownerScope === "account" && w.ownerId !== accountId)) {
          return yield* Effect.fail(
            new PlatformV1Error(`Webhook endpoint "${endpointId}" not found.`, 404, "not_found_error")
          )
        }
        return toWebhookWire(w)
      }),

    updateWebhookEndpoint: (accountId, endpointId, patch) =>
      Effect.gen(function*() {
        const w = webhooks.get(endpointId.trim())
        if (!w || (w.ownerScope === "account" && w.ownerId !== accountId)) {
          return yield* Effect.fail(
            new PlatformV1Error(`Webhook endpoint "${endpointId}" not found.`, 404, "not_found_error")
          )
        }
        const updated: StoredWebhookEndpointDoc = {
          ...w,
          url: patch.url?.trim() || w.url,
          eventTypes: patch.event_types ? [...patch.event_types] : w.eventTypes,
          updatedMs: Date.now()
        }
        webhooks.set(w.webhookEndpointId, updated)
        return toWebhookWire(updated)
      }),

    setWebhookEndpointStatus: (accountId, endpointId, status, reason) =>
      Effect.gen(function*() {
        const w = webhooks.get(endpointId.trim())
        if (!w || (w.ownerScope === "account" && w.ownerId !== accountId)) {
          return yield* Effect.fail(
            new PlatformV1Error(`Webhook endpoint "${endpointId}" not found.`, 404, "not_found_error")
          )
        }
        const updated: StoredWebhookEndpointDoc = {
          ...w,
          status,
          ...(status === "disabled" && reason ? { disabledReason: reason } : {}),
          updatedMs: Date.now()
        }
        webhooks.set(w.webhookEndpointId, updated)
        return toWebhookWire(updated)
      }),

    rotateWebhookSecret: (accountId, endpointId) =>
      Effect.gen(function*() {
        const w = webhooks.get(endpointId.trim())
        if (!w || (w.ownerScope === "account" && w.ownerId !== accountId)) {
          return yield* Effect.fail(
            new PlatformV1Error(`Webhook endpoint "${endpointId}" not found.`, 404, "not_found_error")
          )
        }
        const rawSigningSecret = `whsec_${randomBytes(24).toString("base64url")}`
        const encrypted = encryptProviderSecret(
          keyRing,
          { accountId: w.ownerId, providerAccountId: w.webhookEndpointId },
          { secret: rawSigningSecret }
        )
        const updated: StoredWebhookEndpointDoc = {
          ...w,
          secretEnc: encrypted.secretEnc,
          secretDigest: memorySha256Hex(rawSigningSecret),
          keyVersion: encrypted.keyVersion,
          updatedMs: Date.now()
        }
        webhooks.set(w.webhookEndpointId, updated)
        return toWebhookWire(updated, rawSigningSecret)
      }),

    deleteWebhookEndpoint: (accountId, endpointId) =>
      Effect.gen(function*() {
        const w = webhooks.get(endpointId.trim())
        if (!w || (w.ownerScope === "account" && w.ownerId !== accountId)) {
          return yield* Effect.fail(
            new PlatformV1Error(`Webhook endpoint "${endpointId}" not found.`, 404, "not_found_error")
          )
        }
        webhooks.delete(w.webhookEndpointId)
        return { id: w.webhookEndpointId, type: "webhook_endpoint_deleted", deleted: true }
      }),

    getWorkspaceMembers: (accountId, workspaceId) =>
      Effect.gen(function*() {
        const detail = yield* teamProjectStore
          .getTeam(accountId, workspaceId)
          .pipe(Effect.orElseSucceed(() => null))
        if (!detail) {
          return {
            workspace_id: workspaceId,
            data: [{ id: accountId, type: "workspace_member", role: "owner" }],
            has_more: false
          }
        }
        return {
          workspace_id: workspaceId,
          data: detail.members.map((m) => ({
            id: m.accountId,
            type: "workspace_member",
            role: m.role,
            label: m.displayName ?? m.accountId,
            email: m.email ?? null
          })),
          has_more: false
        }
      }),

    getWorkspaceInvitations: (_accountId, workspaceId) =>
      Effect.sync(() => ({
        workspace_id: workspaceId,
        data: workspaceInvites.get(workspaceId) ?? [],
        has_more: false
      })),

    createWorkspaceInvitation: (accountId, workspaceId, email, role) =>
      Effect.gen(function*() {
        const cleanEmail = email.trim()
        if (!cleanEmail.includes("@")) {
          return yield* Effect.fail(
            new PlatformV1Error("Valid invitation email is required.", 400, "invalid_request_error")
          )
        }
        const invite = {
          id: makePrefixedId("winv"),
          type: "workspace_invitation",
          workspace_id: workspaceId,
          email: cleanEmail,
          role: role || "member",
          status: "pending",
          created_at: toIso(Date.now())
        }
        const list = workspaceInvites.get(workspaceId) ?? []
        list.unshift(invite)
        workspaceInvites.set(workspaceId, list)
        appendAudit(workspaceId, accountId, "workspace.invitation.created", invite.id)
        return invite
      }),

    getWorkspaceKeys: (accountId, workspaceId) =>
      Effect.succeed({
        workspace_id: workspaceId,
        data: [
          {
            id: `key_${memorySha256Hex(`${workspaceId}:${accountId}`).slice(0, 16)}`,
            type: "api_key",
            name: "Default Workspace Key",
            partial_key_hint: "oa_at_...redacted",
            status: "active"
          }
        ],
        has_more: false
      }),

    getWorkspaceLimits: (accountId, workspaceId) =>
      Effect.gen(function*() {
        const summary = yield* creditLedger
          .getAccountSummary(accountId)
          .pipe(Effect.orElseSucceed(() => ({ balanceUsdMicros: 10_000_000 })))
        const balanceMicros = summary.balanceUsdMicros
        return {
          workspace_id: workspaceId,
          currency: "USD",
          available_credits_usd_micros: balanceMicros,
          available_credits_usd: `$${(balanceMicros / 1_000_000).toFixed(2)}`,
          monthly_budget_usd_micros: 250_000_000,
          rate_limits: {
            requests_per_minute: 1_000,
            input_tokens_per_minute: 2_000_000,
            output_tokens_per_minute: 400_000
          }
        }
      }),

    getWorkspaceAudit: (_accountId, workspaceId) =>
      Effect.sync(() => ({
        workspace_id: workspaceId,
        data: workspaceAudit.get(workspaceId) ?? [],
        has_more: false
      }))
  }
}

export class PlatformV1CoreService extends Context.Service<
  PlatformV1CoreService,
  PlatformV1CoreServiceApi
>()("openagents/PlatformV1CoreService") {
  static readonly layerMemory = (opts?: {
    readonly convexClient?: ConvexAdminClientApi | null | undefined
    readonly encryptionService?: EncryptionKeyServiceApi | null | undefined
    readonly cloudRouter?: OpenAgentsCloudRouterApi | null | undefined
  }): Layer.Layer<
    PlatformV1CoreService,
    never,
    TeamProjectStore | CreditLedgerService
  > =>
    Layer.effect(
      PlatformV1CoreService,
      Effect.gen(function*() {
        const teamProjectStore = yield* TeamProjectStore
        const creditLedger = yield* CreditLedgerService
        const ctxEncryption = yield* Effect.serviceOption(EncryptionKeyService)
        const ctxCloudRouter = yield* Effect.serviceOption(OpenAgentsCloudRouter)
        const encryptionService =
          opts?.encryptionService ?? (ctxEncryption._tag === "Some" ? ctxEncryption.value : null)
        const cloudRouter =
          opts?.cloudRouter ?? (ctxCloudRouter._tag === "Some" ? ctxCloudRouter.value : null)
        return PlatformV1CoreService.of(
          makePlatformV1CoreServiceImpl({
            teamProjectStore,
            creditLedger,
            convexClient: opts?.convexClient ?? null,
            encryptionService,
            cloudRouter
          })
        )
      })
    )

  static readonly layerFromEnv = Layer.unwrap(
    Effect.gen(function*() {
      const env = resolveConvexAdminEnv()
      if (!env) {
        return PlatformV1CoreService.layerMemory()
      }
      return Layer.effect(
        PlatformV1CoreService,
        Effect.gen(function*() {
          const convexClient = yield* ConvexAdminClient
          const teamProjectStore = yield* TeamProjectStore
          const creditLedger = yield* CreditLedgerService
          const ctxEncryption = yield* Effect.serviceOption(EncryptionKeyService)
          const ctxCloudRouter = yield* Effect.serviceOption(OpenAgentsCloudRouter)
          return PlatformV1CoreService.of(
            makePlatformV1CoreServiceImpl({
              teamProjectStore,
              creditLedger,
              convexClient,
              encryptionService: ctxEncryption._tag === "Some" ? ctxEncryption.value : null,
              cloudRouter: ctxCloudRouter._tag === "Some" ? ctxCloudRouter.value : null
            })
          )
        })
      ).pipe(
        Layer.provide(
          ConvexAdminClient.layer({
            convexUrl: env.convexUrl,
            deployKey: env.deployKey
          })
        )
      )
    })
  )
}
