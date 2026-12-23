/**
 * Opt-In Mode-2 `OA3E v3` Cloud Mirror, Passkey `PRF` Key-Ring, and Lid-Closed
 * `Continue in Cloud` (`oa-sandbox:trixie-coax`) HTTP Routes (`#15046`).
 */
import { Effect, Option } from "effect"
import { HttpRouter, type HttpServerRequest } from "effect/http"
import { redactAtifContent } from "@openagentsinc/shared/atif-traces.ts"
import { makeTurnId } from "@openagentsinc/shared/cloud-wire.ts"
import {
  ContinueMirroredSessionInCloudRequest,
  UpsertCloudMirroredSessionRequest,
  UpsertCloudMirrorKeyRingRequest
} from "@openagentsinc/shared/cloud-mirror.ts"
import { Auth } from "../Auth.ts"
import { CloudMirrorStore, CloudMirrorStoreError } from "../CloudMirrorStore.ts"
import {
  decodeJsonBody,
  jsonError,
  jsonResponse,
  mapAnyError
} from "../http/apiRouteHelpers.ts"
import { SessionEventStore } from "../SessionEventStore.ts"
import {
  CLOUD_MIRROR_ROUTE_AUTH_SPECS,
  CLOUD_MIRROR_ROUTE_SPECS,
  declareRoute
} from "./routeAuth.ts"

export { CLOUD_MIRROR_ROUTE_SPECS }

const NOSTORE_HEADERS = {
  "cache-control": "no-store"
} as const

const decodeUrlSegment = (raw: string | undefined): string => {
  if (!raw) return ""
  try {
    return decodeURIComponent(raw).trim()
  } catch {
    return raw.trim()
  }
}

const mapCloudMirrorError = (err: unknown) => {
  if (err instanceof CloudMirrorStoreError) {
    return jsonResponse(
      { ok: false, error: err.message, code: err.code },
      err.status,
      NOSTORE_HEADERS
    )
  }
  return mapAnyError(err)
}

export const CloudMirrorRoutes = HttpRouter.addAll(
  Effect.gen(function* () {
    const auth = yield* Auth
    const mirrorOpt = yield* Effect.serviceOption(CloudMirrorStore)
    const mirror = Option.isSome(mirrorOpt) ? mirrorOpt.value : CloudMirrorStore.makeMemory()
    const eventStoreOpt = yield* Effect.serviceOption(SessionEventStore)

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(
        req.headers as Readonly<Record<string, string | undefined>>,
        req.method,
        req.originalUrl || req.url
      )

    return [
      declareRoute(CLOUD_MIRROR_ROUTE_AUTH_SPECS.getKeyRing, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const keyRing = yield* mirror.getKeyRing(principal.accountId)
          return yield* jsonResponse({ ok: true, keyRing }, 200, NOSTORE_HEADERS)
        }).pipe(Effect.catch(mapCloudMirrorError))
      ),

      declareRoute(CLOUD_MIRROR_ROUTE_AUTH_SPECS.putKeyRing, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const body = yield* decodeJsonBody(UpsertCloudMirrorKeyRingRequest, req)
          const keyRing = yield* mirror.upsertKeyRing({
            ownerAccountId: principal.accountId,
            keyEpoch: body.keyEpoch,
            wrappedKeyBase64Url: body.wrappedKeyBase64Url,
            ivBase64Url: body.ivBase64Url,
            prfSaltBase64Url: body.prfSaltBase64Url,
            credentialId: body.credentialId
          })
          return yield* jsonResponse({ ok: true, keyRing }, 200, NOSTORE_HEADERS)
        }).pipe(Effect.catch(mapCloudMirrorError))
      ),

      declareRoute(CLOUD_MIRROR_ROUTE_AUTH_SPECS.listSessions, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const url = new URL(req.url, "http://localhost")
          const originHostId = url.searchParams.get("originHostId")?.trim() || undefined
          const rawLimit = Number(url.searchParams.get("limit") ?? "")
          const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : undefined
          const sessions = yield* mirror.listMirroredSessions({
            ownerAccountId: principal.accountId,
            originHostId,
            limit
          })
          return yield* jsonResponse({ ok: true, sessions }, 200, NOSTORE_HEADERS)
        }).pipe(Effect.catch(mapCloudMirrorError))
      ),

      declareRoute(CLOUD_MIRROR_ROUTE_AUTH_SPECS.upsertSession, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const body = yield* decodeJsonBody(UpsertCloudMirroredSessionRequest, req)
          const scrubbedCheckpoint = body.handoffCheckpoint
            ? {
                ...body.handoffCheckpoint,
                ...(body.handoffCheckpoint.uncommittedPatch !== undefined
                  ? {
                      uncommittedPatch: redactAtifContent(body.handoffCheckpoint.uncommittedPatch)
                    }
                  : {})
              }
            : undefined
          const session = yield* mirror.upsertMirroredSession({
            ...body,
            ...(scrubbedCheckpoint !== undefined ? { handoffCheckpoint: scrubbedCheckpoint } : {}),
            ownerAccountId: principal.accountId
          })
          return yield* jsonResponse({ ok: true, session }, 200, NOSTORE_HEADERS)
        }).pipe(Effect.catch(mapCloudMirrorError))
      ),

      declareRoute(CLOUD_MIRROR_ROUTE_AUTH_SPECS.getSession, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const originHostId = decodeUrlSegment(params["originHostId"])
          const originSessionId = decodeUrlSegment(params["originSessionId"])
          if (!originHostId || !originSessionId) {
            return yield* jsonError(400, "Missing originHostId or originSessionId.")
          }
          const session = yield* mirror.getMirroredSession({
            ownerAccountId: principal.accountId,
            originHostId,
            originSessionId
          })
          if (!session) {
            return yield* jsonError(404, "Mirrored session not found.")
          }
          return yield* jsonResponse({ ok: true, session }, 200, NOSTORE_HEADERS)
        }).pipe(Effect.catch(mapCloudMirrorError))
      ),

      declareRoute(CLOUD_MIRROR_ROUTE_AUTH_SPECS.deleteSession, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const originHostId = decodeUrlSegment(params["originHostId"])
          const originSessionId = decodeUrlSegment(params["originSessionId"])
          if (!originHostId || !originSessionId) {
            return yield* jsonError(400, "Missing originHostId or originSessionId.")
          }
          const deleted = yield* mirror.deleteMirroredSession({
            ownerAccountId: principal.accountId,
            originHostId,
            originSessionId
          })
          return yield* jsonResponse(
            { ok: true, originHostId, originSessionId, deleted },
            200,
            NOSTORE_HEADERS
          )
        }).pipe(Effect.catch(mapCloudMirrorError))
      ),

      declareRoute(CLOUD_MIRROR_ROUTE_AUTH_SPECS.continueInCloud, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const body = yield* decodeJsonBody(ContinueMirroredSessionInCloudRequest, req)
          const workspace =
            body.cwd?.trim() ||
            body.handoffCheckpoint?.cwd?.trim() ||
            "cloud-sandbox"
          const model = body.model?.trim() || "psionic/inkling-mini"
          const cleanTitle = redactAtifContent(body.title.trim() || "Continued session").slice(
            0,
            160
          )

          let conversationId = `conv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
          let hydratedTurns = 0

          if (Option.isSome(eventStoreOpt)) {
            const store = eventStoreOpt.value
            const created = yield* store.createConversation(principal.accountId, {
              title: cleanTitle,
              workspace,
              sourceDevice: `continue-in-cloud:${body.originHostId}`,
              executionTarget: "cloud",
              ...(body.handoffCheckpoint?.gitBranch
                ? { branchName: body.handoffCheckpoint.gitBranch }
                : {})
            })
            conversationId = created.id

            const nowMs = Date.now()
            const batchEvents: Array<{
              readonly turn: string
              readonly event: {
                readonly kind:
                  | "started"
                  | "user_message"
                  | "text_delta"
                  | "tool_call"
                  | "tool_result"
                  | "completed"
                readonly text: string
                readonly toolId: string
                readonly toolName: string
                readonly toolArgs: string
                readonly diff: string
                readonly failed: boolean
                readonly approvalStatus: ""
                readonly usage: null
                readonly stopReason: string
                readonly createdAtMs: number
              }
              readonly compute: "sandbox"
              readonly model: string
              readonly costMsat: number
              readonly sourceDevice: string
              readonly workspace: string
            }> = []

            let currentTurnId = makeTurnId()
            let openTurn = false

            if (body.handoffCheckpoint) {
              const cp = body.handoffCheckpoint
              const repoSummary = [
                "Hydrated workspace into oa-sandbox:trixie-coax.",
                ...(cp.gitRepoUrl ? [`Repository: ${cp.gitRepoUrl}`] : []),
                ...(cp.gitBranch ? [`Branch: ${cp.gitBranch}`] : []),
                ...(cp.headCommitSha ? [`HEAD: ${cp.headCommitSha}`] : []),
                ...(cp.uncommittedPatch
                  ? [`Uncommitted patch (${cp.uncommittedPatch.length} chars) staged.`]
                  : []),
                ...(cp.handoffGitBundleBase64
                  ? [`Git handoff bundle (${cp.handoffGitBundleBase64.length} base64 chars) staged.`]
                  : [])
              ].join("\n")
              const cpTurn = makeTurnId()
              batchEvents.push(
                {
                  turn: cpTurn,
                  event: {
                    kind: "started",
                    text: "",
                    toolId: "",
                    toolName: "",
                    toolArgs: "",
                    diff: "",
                    failed: false,
                    approvalStatus: "",
                    usage: null,
                    stopReason: "phase:sandbox_hydrated",
                    createdAtMs: nowMs
                  },
                  compute: "sandbox",
                  model,
                  costMsat: 0,
                  sourceDevice: `continue-in-cloud:${body.originHostId}`,
                  workspace
                },
                {
                  turn: cpTurn,
                  event: {
                    kind: "tool_result",
                    text: redactAtifContent(repoSummary),
                    toolId: "sandbox_hydrate_1",
                    toolName: "sandbox_hydrate",
                    toolArgs: "",
                    diff: cp.uncommittedPatch ? redactAtifContent(cp.uncommittedPatch) : "",
                    failed: false,
                    approvalStatus: "",
                    usage: null,
                    stopReason: "",
                    createdAtMs: nowMs + 1
                  },
                  compute: "sandbox",
                  model,
                  costMsat: 0,
                  sourceDevice: `continue-in-cloud:${body.originHostId}`,
                  workspace
                },
                {
                  turn: cpTurn,
                  event: {
                    kind: "completed",
                    text: "",
                    toolId: "",
                    toolName: "",
                    toolArgs: "",
                    diff: "",
                    failed: false,
                    approvalStatus: "",
                    usage: null,
                    stopReason: "end_turn",
                    createdAtMs: nowMs + 2
                  },
                  compute: "sandbox",
                  model,
                  costMsat: 0,
                  sourceDevice: `continue-in-cloud:${body.originHostId}`,
                  workspace
                }
              )
            }

            let offsetMs = 10
            for (const item of body.decryptedItems) {
              const safeText = redactAtifContent(item.text)
              if (item.kind === "user") {
                if (openTurn) {
                  batchEvents.push({
                    turn: currentTurnId,
                    event: {
                      kind: "completed",
                      text: "",
                      toolId: "",
                      toolName: "",
                      toolArgs: "",
                      diff: "",
                      failed: false,
                      approvalStatus: "",
                      usage: null,
                      stopReason: "end_turn",
                      createdAtMs: nowMs + offsetMs++
                    },
                    compute: "sandbox",
                    model,
                    costMsat: 0,
                    sourceDevice: `mirror:${body.originHostId}`,
                    workspace
                  })
                }
                currentTurnId = makeTurnId()
                openTurn = true
                hydratedTurns += 1
                batchEvents.push({
                  turn: currentTurnId,
                  event: {
                    kind: "user_message",
                    text: safeText,
                    toolId: "",
                    toolName: "",
                    toolArgs: "",
                    diff: "",
                    failed: false,
                    approvalStatus: "",
                    usage: null,
                    stopReason: "",
                    createdAtMs: nowMs + offsetMs++
                  },
                  compute: "sandbox",
                  model,
                  costMsat: 0,
                  sourceDevice: `mirror:${body.originHostId}`,
                  workspace
                })
              } else if (item.kind === "assistant") {
                if (!openTurn) {
                  currentTurnId = makeTurnId()
                  openTurn = true
                  hydratedTurns += 1
                }
                batchEvents.push({
                  turn: currentTurnId,
                  event: {
                    kind: "text_delta",
                    text: safeText,
                    toolId: "",
                    toolName: "",
                    toolArgs: "",
                    diff: "",
                    failed: false,
                    approvalStatus: "",
                    usage: null,
                    stopReason: "",
                    createdAtMs: nowMs + offsetMs++
                  },
                  compute: "sandbox",
                  model,
                  costMsat: 0,
                  sourceDevice: `mirror:${body.originHostId}`,
                  workspace
                })
              } else if (item.kind === "tool") {
                if (!openTurn) {
                  currentTurnId = makeTurnId()
                  openTurn = true
                }
                batchEvents.push({
                  turn: currentTurnId,
                  event: {
                    kind: "tool_result",
                    text: item.toolOutput ? redactAtifContent(item.toolOutput) : safeText,
                    toolId: item.id,
                    toolName: item.toolName ?? "tool",
                    toolArgs: item.toolArgs ? redactAtifContent(item.toolArgs) : "",
                    diff: "",
                    failed: item.toolStatus === "error",
                    approvalStatus: "",
                    usage: null,
                    stopReason: "",
                    createdAtMs: nowMs + offsetMs++
                  },
                  compute: "sandbox",
                  model,
                  costMsat: 0,
                  sourceDevice: `mirror:${body.originHostId}`,
                  workspace
                })
              }
            }

            if (openTurn) {
              batchEvents.push({
                turn: currentTurnId,
                event: {
                  kind: "completed",
                  text: "",
                  toolId: "",
                  toolName: "",
                  toolArgs: "",
                  diff: "",
                  failed: false,
                  approvalStatus: "",
                  usage: null,
                  stopReason: "end_turn",
                  createdAtMs: nowMs + offsetMs++
                },
                compute: "sandbox",
                model,
                costMsat: 0,
                sourceDevice: `mirror:${body.originHostId}`,
                workspace
              })
            }

            if (batchEvents.length > 0) {
              if (store.appendEventsBatch !== undefined) {
                yield* store.appendEventsBatch(principal.accountId, conversationId, batchEvents, {
                  workspace,
                  sourceDevice: `continue-in-cloud:${body.originHostId}`
                })
              } else {
                for (const ev of batchEvents) {
                  yield* store.appendEvent(principal.accountId, {
                    conversation: conversationId,
                    ...ev
                  })
                }
              }
            }
          } else {
            hydratedTurns = body.decryptedItems.filter((i) => i.kind === "user").length
          }

          yield* mirror
            .markContinuedConversation({
              ownerAccountId: principal.accountId,
              originHostId: body.originHostId,
              originSessionId: body.originSessionId,
              continuedConversationId: conversationId
            })
            .pipe(Effect.ignore)

          return yield* jsonResponse(
            {
              ok: true as const,
              conversationId,
              originHostId: body.originHostId,
              originSessionId: body.originSessionId,
              sandboxImage: "oa-sandbox:trixie-coax",
              hydratedTurns,
              status: "idle" as const
            },
            201,
            NOSTORE_HEADERS
          )
        }).pipe(Effect.catch(mapCloudMirrorError))
      )
    ]
  })
)
