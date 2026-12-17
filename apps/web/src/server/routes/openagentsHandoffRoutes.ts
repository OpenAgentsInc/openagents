// Firm reason: 1 (Explicit Local <-> Cloud thread handoff HTTP routes: POST /v1/handoff/local-to-cloud & POST /v1/handoff/cloud-to-local, #14603 U3).
import { Effect, Schema } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import { scrubSplitEgressText } from "@openagentsinc/agent/sandbox/secretScrubber.ts"
import {
  CC_EV_COMPLETED,
  CC_EV_TEXT_DELTA,
  CC_EV_TOOL_RESULT,
  CC_EV_USER_MESSAGE,
  makeConversationId,
  makeTurnId,
  type CloudChatEvent
} from "@openagentsinc/shared/cloud-wire.ts"
import {
  CloudToLocalHydrationRequestV1Schema,
  HandoffProjectContextSchema,
  HandoffSymbolicStateLedgerSchema,
  LocalToCloudPromotionRequestV1Schema,
  OPENAGENTS_HANDOFF_CLOUD_TO_LOCAL_BUNDLE_SCHEMA_ID,
  OPENAGENTS_HANDOFF_LEDGER_TOOL_NAME,
  OPENAGENTS_HANDOFF_LOCAL_TO_CLOUD_RECEIPT_SCHEMA_ID,
  OPENAGENTS_HANDOFF_PROJECT_CONTEXT_TOOL_NAME,
  admitLocalToCloudPromotion,
  buildLocalToCloudPreview,
  formatHandoffUsdMicros,
  type CloudToLocalHydrationBundleV1,
  type HandoffMessage,
  type HandoffProjectContext,
  type HandoffSymbolicStateLedger,
  type LocalToCloudPromotionReceiptV1
} from "@openagentsinc/shared/openagents-handoff.ts"
import { Auth, AuthError } from "../Auth.ts"
import { CreditLedgerService } from "../CreditLedgerService.ts"
import {
  EventStoreError,
  SessionEventStore,
  loadAllConversationEvents
} from "../SessionEventStore.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_LOCAL_TO_CLOUD: DeclaredRouteSpec = {
  method: "POST",
  path: "/v1/handoff/local-to-cloud",
  authScope: "authenticated",
  summary:
    "Explicitly promote selected Local Agent Q thread messages and QSymbolicStateLedger to OpenAgents Cloud with secret scrubbing and USD spend-cap admission"
}

const ROUTE_CLOUD_TO_LOCAL: DeclaredRouteSpec = {
  method: "POST",
  path: "/v1/handoff/cloud-to-local",
  authScope: "authenticated",
  summary:
    "Export a Cloud conversation and its QSymbolicStateLedger as a local offline hydration bundle ($0.00 Agent Q continuation)"
}

export const OPENAGENTS_HANDOFF_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_LOCAL_TO_CLOUD,
  ROUTE_CLOUD_TO_LOCAL
]

const NO_STORE_HEADERS = { "cache-control": "no-store" } as const
const JsonUnknownSchema = Schema.fromJsonString(Schema.Unknown)
const decodeJsonUnknownOption = Schema.decodeUnknownOption(JsonUnknownSchema)

const jsonResponse = (
  body: unknown,
  status = 200
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, { status, headers: NO_STORE_HEADERS }).pipe(Effect.orDie)

const toLowercaseHeaders = (
  headers: Readonly<Record<string, string | ReadonlyArray<string> | undefined>>
): Record<string, string | undefined> => {
  const out: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(headers)) {
    out[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : typeof v === "string" ? v : undefined
  }
  return out
}

const extractHydratedThreadFromEvents = (
  events: ReadonlyArray<CloudChatEvent>,
  includeSymbolicLedger: boolean
): {
  readonly messages: ReadonlyArray<HandoffMessage>
  readonly symbolicLedger: HandoffSymbolicStateLedger | undefined
  readonly projectContext: HandoffProjectContext | undefined
} => {
  const messages: Array<HandoffMessage> = []
  let symbolicLedger: HandoffSymbolicStateLedger | undefined
  let projectContext: HandoffProjectContext | undefined

  let pendingTurn: string | null = null
  let pendingId = ""
  let pendingRole: "assistant" | "system" = "assistant"
  let pendingChunks: Array<string> = []
  let pendingCreatedAtMs = 0

  const flushPending = (): void => {
    if (pendingTurn === null || pendingChunks.length === 0) {
      pendingTurn = null
      pendingChunks = []
      return
    }
    messages.push({
      id: pendingId || `cloud_${pendingTurn}`,
      role: pendingRole,
      content: pendingChunks.join(""),
      createdAtMs: pendingCreatedAtMs
    })
    pendingTurn = null
    pendingId = ""
    pendingRole = "assistant"
    pendingChunks = []
    pendingCreatedAtMs = 0
  }

  for (const ev of events) {
    if (ev.kind === CC_EV_USER_MESSAGE) {
      flushPending()
      messages.push({
        id: ev.toolId.trim() || `cloud_ev_${ev.eventId}`,
        role: "user",
        content: ev.text,
        createdAtMs: ev.createdAtMs ?? Date.now()
      })
      continue
    }

    if (ev.kind === CC_EV_TEXT_DELTA) {
      if (pendingTurn !== null && pendingTurn !== ev.turn) {
        flushPending()
      }
      if (pendingTurn === null) {
        pendingTurn = ev.turn
        pendingId = ev.toolId.trim() || `cloud_${ev.turn}`
        pendingRole = ev.toolName === "system" ? "system" : "assistant"
        pendingCreatedAtMs = ev.createdAtMs ?? Date.now()
      }
      if (ev.text.length > 0) {
        pendingChunks.push(ev.text)
      }
      continue
    }

    if (ev.kind === CC_EV_COMPLETED) {
      flushPending()
      continue
    }

    if (ev.kind === CC_EV_TOOL_RESULT) {
      if (includeSymbolicLedger && ev.toolName === OPENAGENTS_HANDOFF_LEDGER_TOOL_NAME) {
        const parsedJson = decodeJsonUnknownOption(ev.toolArgs || ev.text)
        if (parsedJson._tag === "Some") {
          const decoded = Schema.decodeUnknownOption(HandoffSymbolicStateLedgerSchema)(
            parsedJson.value
          )
          if (decoded._tag === "Some") {
            symbolicLedger = decoded.value
          }
        }
      } else if (ev.toolName === OPENAGENTS_HANDOFF_PROJECT_CONTEXT_TOOL_NAME) {
        const parsedJson = decodeJsonUnknownOption(ev.toolArgs || ev.text)
        if (parsedJson._tag === "Some") {
          const decoded = Schema.decodeUnknownOption(HandoffProjectContextSchema)(parsedJson.value)
          if (decoded._tag === "Some") {
            projectContext = decoded.value
          }
        }
      }
    }
  }

  flushPending()
  return { messages, symbolicLedger, projectContext }
}

export const makeOpenAgentsHandoffRoutes = () =>
  HttpRouter.addAll(
    Effect.gen(function*() {
      const auth = yield* Auth
      const store = yield* SessionEventStore
      const creditsOpt = yield* Effect.serviceOption(CreditLedgerService)
      const promotionReceiptsByKey = new Map<string, LocalToCloudPromotionReceiptV1>()

      const authenticate = (request: HttpServerRequest.HttpServerRequest) =>
        auth.resolveHeaders(toLowercaseHeaders(request.headers), request.method)

      const mapRouteError = (err: unknown) => {
        if (err instanceof AuthError) {
          return jsonResponse({ ok: false, error: err.message }, err.status)
        }
        if (err instanceof EventStoreError) {
          return jsonResponse({ ok: false, error: err.message }, err.status)
        }
        return jsonResponse({ ok: false, error: "Handoff request failed." }, 500)
      }

      return [
        declareRoute(
          ROUTE_LOCAL_TO_CLOUD,
          (request: HttpServerRequest.HttpServerRequest) =>
            Effect.gen(function*() {
              const principal = yield* authenticate(request)
              const raw = yield* request.json.pipe(Effect.catch(() => Effect.succeed(null)))
              const parsed = Schema.decodeUnknownOption(LocalToCloudPromotionRequestV1Schema)(raw)
              if (parsed._tag === "None") {
                return yield* jsonResponse(
                  {
                    ok: false,
                    verdict: "deny_invalid",
                    error: "Invalid LocalToCloudPromotionRequestV1 payload."
                  },
                  400
                )
              }
              const body = parsed.value
              const localThreadId = body.localThreadId.trim()
              if (localThreadId.length === 0) {
                return yield* jsonResponse(
                  {
                    ok: false,
                    verdict: "deny_invalid",
                    error: "localThreadId must be non-empty."
                  },
                  400
                )
              }

              const idempotencyKey = body.idempotencyKey?.trim() || ""
              const cacheKey = idempotencyKey ? `${principal.accountId}:${idempotencyKey}` : ""
              if (cacheKey) {
                const existing = promotionReceiptsByKey.get(cacheKey)
                if (existing) {
                  return yield* jsonResponse({ ...existing, replayed: true }, 200)
                }
              }

              // Scrub secrets via canonical Agent Q secretScrubber BEFORE admitting or persisting.
              const preview = buildLocalToCloudPreview(
                {
                  messageIds: body.messageIds,
                  messages: body.messages,
                  includeSymbolicLedger: body.includeSymbolicLedger,
                  symbolicLedger: body.symbolicLedger,
                  includeProjectContext: body.includeProjectContext,
                  projectContext: body.projectContext
                },
                scrubSplitEgressText
              )

              const balanceUsdMicros =
                creditsOpt._tag === "Some"
                  ? (yield* creditsOpt.value.getAccountSummary(principal.accountId)).balanceUsdMicros
                  : (body.balanceUsdMicros ?? 0)
              const estimatedCostUsdMicros = body.estimatedCostUsdMicros ?? 0

              const admission = admitLocalToCloudPromotion({
                hasAuthenticatedSession: body.hasAuthenticatedSession,
                explicitUserConfirmed: body.explicitUserConfirmed,
                offlineForced: body.offlineForced,
                selectedMessageCount: preview.selectedMessages.length,
                balanceUsdMicros,
                estimatedCostUsdMicros,
                maxUsdCostMicros: body.maxUsdCostMicros
              })

              if (!admission.allowed) {
                return yield* jsonResponse(
                  {
                    ok: false,
                    verdict: admission.verdict,
                    error: admission.reason,
                    balanceUsdMicros,
                    balanceUsdFormatted: admission.balanceUsdFormatted,
                    estimatedCostUsdMicros,
                    estimatedCostUsdFormatted: admission.estimatedCostUsdFormatted,
                    maxUsdCostMicros: body.maxUsdCostMicros,
                    maxUsdCostFormatted: admission.maxUsdCostFormatted
                  },
                  admission.httpStatus
                )
              }

              const cloudConversationId = makeConversationId()
              const title =
                body.title?.trim() ||
                preview.selectedMessages[0]?.content.slice(0, 64).trim() ||
                `Promoted thread (${localThreadId})`

              yield* store.createConversation(principal.accountId, {
                id: cloudConversationId,
                title,
                sourceDevice: "desktop"
              })

              const handoffTurnId = makeTurnId()
              for (const msg of preview.selectedMessages) {
                if (msg.role === "user") {
                  yield* store.appendEvent(principal.accountId, {
                    conversation: cloudConversationId,
                    turn: makeTurnId(),
                    sourceDevice: "desktop",
                    event: {
                      kind: CC_EV_USER_MESSAGE,
                      text: msg.content,
                      toolId: msg.id
                    }
                  })
                } else {
                  const turnId = makeTurnId()
                  yield* store.appendEvent(principal.accountId, {
                    conversation: cloudConversationId,
                    turn: turnId,
                    sourceDevice: "desktop",
                    event: {
                      kind: CC_EV_TEXT_DELTA,
                      text: msg.content,
                      toolId: msg.id,
                      toolName: msg.role
                    }
                  })
                  yield* store.appendEvent(principal.accountId, {
                    conversation: cloudConversationId,
                    turn: turnId,
                    sourceDevice: "desktop",
                    event: {
                      kind: CC_EV_COMPLETED,
                      stopReason: "local_to_cloud_handoff"
                    }
                  })
                }
              }

              if (preview.symbolicLedger) {
                yield* store.appendEvent(principal.accountId, {
                  conversation: cloudConversationId,
                  turn: handoffTurnId,
                  sourceDevice: "desktop",
                  event: {
                    kind: CC_EV_TOOL_RESULT,
                    toolName: OPENAGENTS_HANDOFF_LEDGER_TOOL_NAME,
                    toolArgs: JSON.stringify(preview.symbolicLedger)
                  }
                })
              }

              if (preview.projectContext) {
                yield* store.appendEvent(principal.accountId, {
                  conversation: cloudConversationId,
                  turn: handoffTurnId,
                  sourceDevice: "desktop",
                  event: {
                    kind: CC_EV_TOOL_RESULT,
                    toolName: OPENAGENTS_HANDOFF_PROJECT_CONTEXT_TOOL_NAME,
                    toolArgs: JSON.stringify(preview.projectContext)
                  }
                })
              }

              const receipt: LocalToCloudPromotionReceiptV1 = {
                schema: OPENAGENTS_HANDOFF_LOCAL_TO_CLOUD_RECEIPT_SCHEMA_ID,
                ok: true,
                cloudConversationId,
                localThreadId,
                mode: "cloud",
                uploadedMessageIds: preview.selectedMessages.map((m) => m.id),
                redactedSecretCount: preview.redactedSecretCount,
                symbolicLedgerPreserved: preview.symbolicLedger !== undefined,
                projectContextIncluded: preview.projectContext !== undefined,
                previewSummary: preview.previewSummary,
                maxUsdCostMicros: body.maxUsdCostMicros,
                estimatedCostUsdMicros,
                balanceUsdMicros,
                balanceUsdFormatted: formatHandoffUsdMicros(balanceUsdMicros),
                promotedAtMs: Date.now()
              }

              if (cacheKey) {
                promotionReceiptsByKey.set(cacheKey, receipt)
              }

              return yield* jsonResponse(receipt, 200)
            }).pipe(Effect.catch(mapRouteError))
        ),

        declareRoute(
          ROUTE_CLOUD_TO_LOCAL,
          (request: HttpServerRequest.HttpServerRequest) =>
            Effect.gen(function*() {
              const principal = yield* authenticate(request)
              const raw = yield* request.json.pipe(Effect.catch(() => Effect.succeed(null)))
              const parsed = Schema.decodeUnknownOption(CloudToLocalHydrationRequestV1Schema)(raw)
              if (parsed._tag === "None") {
                return yield* jsonResponse(
                  {
                    ok: false,
                    error: "Invalid CloudToLocalHydrationRequestV1 payload."
                  },
                  400
                )
              }
              const body = parsed.value
              const cloudConversationId = body.cloudConversationId.trim()
              if (cloudConversationId.length === 0) {
                return yield* jsonResponse(
                  { ok: false, error: "cloudConversationId must be non-empty." },
                  400
                )
              }

              const conv = yield* store.getConversation(principal.accountId, cloudConversationId)
              if (conv === null) {
                return yield* jsonResponse(
                  { ok: false, error: `Cloud conversation not found: ${cloudConversationId}` },
                  404
                )
              }

              const events = yield* loadAllConversationEvents(
                store,
                principal.accountId,
                cloudConversationId
              )
              const extracted = extractHydratedThreadFromEvents(
                events,
                body.includeSymbolicLedger !== false
              )

              const bundle: CloudToLocalHydrationBundleV1 = {
                schema: OPENAGENTS_HANDOFF_CLOUD_TO_LOCAL_BUNDLE_SCHEMA_ID,
                cloudConversationId,
                localThreadId: body.localThreadId?.trim() || `local_${cloudConversationId}`,
                title: conv.title || cloudConversationId,
                mode: "local",
                costUsdMicros: 0,
                offlineCapable: true,
                messages: [...extracted.messages],
                ...(extracted.symbolicLedger !== undefined
                  ? { symbolicLedger: extracted.symbolicLedger }
                  : {}),
                ...(extracted.projectContext !== undefined
                  ? { projectContext: extracted.projectContext }
                  : {}),
                hydratedAtMs: Date.now()
              }

              return yield* jsonResponse(bundle, 200)
            }).pipe(Effect.catch(mapRouteError))
        )
      ]
    })
  )

export const OpenAgentsHandoffRoutes = makeOpenAgentsHandoffRoutes()
