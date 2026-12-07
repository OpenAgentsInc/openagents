/**
 * Projects, Project Workspace, Coordinator, Threads, Library, Routines, Connectors, and Project Memory HTTP routes.
 */
import { timingSafeEqual } from "node:crypto"
import { Effect, Layer, Schema } from "effect"
import { HttpRouter, HttpServerResponse } from "effect/http"
import { ProposedPlanTask } from "@openagentsinc/shared/coordinator-planning.ts"
import {
  inferLibraryMimeType,
  isExtractableDocumentLibraryMimeType,
  isTextLibraryMimeType,
  MAX_LIBRARY_UPLOAD_BYTES
} from "@openagentsinc/shared/project-library-files.ts"
import { DocumentText } from "../DocumentText.ts"
import { InteractionService } from "../InteractionService.ts"
import { ProContextService } from "../ProContextService.ts"
import { ProGovernanceService } from "../ProGovernanceService.ts"
import { ProWorkAndSurfaceService } from "../ProWorkAndSurfaceService.ts"
import {
  AddLibraryCommentRequest,
  CoordinatorMessageRequest,
  PatchProjectRequest,
  PatchProjectThreadRequest,
  SpawnProjectThreadRequest,
  ToggleConnectorRequest,
  UpdateMemoryRequest,
  UpsertLibraryItemRequest,
  UpsertProjectRequest,
  UpsertRoutineRequest
} from "@openagentsinc/shared/teams-projects.ts"
import { applyMemoryInstruction } from "../ProjectWorkspaceStore.ts"
import {
  ApiRouteSharedContext,
  ApiRouteSharedContextLive,
  decodeJsonBody,
  jsonError,
  jsonResponse,
  lookupCachedIdempotentResponse,
  mapAnyError,
  readIdempotencyKey,
  readSessionId,
  resolveSandboxCallbackUrl,
  storeCachedIdempotentResponse
} from "../http/apiRouteHelpers.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_LIST_PROJECTS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/projects",
  authScope: "authenticated",
  summary: "List projects accessible to the authenticated account"
}

const ROUTE_UPSERT_PROJECT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects",
  authScope: "authenticated",
  summary: "Create or update a project definition"
}

const ROUTE_GET_PROJECT: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/projects/:id",
  authScope: "team_member",
  summary: "Fetch project configuration and metadata"
}

const ROUTE_PATCH_PROJECT: DeclaredRouteSpec = {
  method: "PATCH",
  path: "/api/projects/:id",
  authScope: "team_member",
  summary: "Patch project settings, models, budgets, or path policies"
}

const ROUTE_DELETE_PROJECT: DeclaredRouteSpec = {
  method: "DELETE",
  path: "/api/projects/:id",
  authScope: "team_member",
  summary: "Delete a project"
}

const ROUTE_GET_WORKSPACE: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/projects/:id/workspace",
  authScope: "team_member",
  summary: "Fetch full project workspace bundle (threads, PRs, library, routines, connectors)"
}

const ROUTE_COORDINATOR_MESSAGE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/coordinator/message",
  authScope: "team_member",
  summary: "Send a message to the project coordinator and trigger triage/dispatch"
}

const ROUTE_COORDINATOR_LAUNCH_PLAN: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/coordinator/launch-plan",
  authScope: "team_member",
  summary: "Launch approved parallel tasks from a coordinator proposed plan"
}

const ROUTE_ANSWER_THREAD: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/threads/:threadId/answer",
  authScope: "team_member",
  summary: "Answer a blocked question on a project worker thread and resume execution"
}

const ROUTE_SPAWN_THREAD: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/threads",
  authScope: "team_member",
  summary: "Spawn and start a new project worker thread"
}

const ROUTE_PATCH_THREAD: DeclaredRouteSpec = {
  method: "PATCH",
  path: "/api/projects/:id/threads/:threadId",
  authScope: "team_member",
  summary: "Update project worker thread triage state, branch, or metadata"
}

const ROUTE_UPSERT_LIBRARY: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/library",
  authScope: "team_member",
  summary: "Create or update a project library document or artifact"
}

const ROUTE_ADD_LIBRARY_COMMENT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/library/:itemId/comments",
  authScope: "team_member",
  summary: "Add a team member comment to a project library item"
}

const ROUTE_UPLOAD_LIBRARY: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/library/upload",
  authScope: "team_member",
  summary: "Upload a binary or text file into the project library"
}

const ROUTE_GET_LIBRARY_BLOB: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/projects/:id/library/:itemId/blob",
  authScope: "team_member",
  summary: "Download or redirect to a project library item's stored blob"
}

const ROUTE_DELETE_LIBRARY_ITEM: DeclaredRouteSpec = {
  method: "DELETE",
  path: "/api/projects/:id/library/:itemId",
  authScope: "team_member",
  summary: "Remove an item from the project library"
}

const ROUTE_UPSERT_ROUTINE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/routines",
  authScope: "team_member",
  summary: "Create or update a scheduled project routine"
}

const ROUTE_TOGGLE_ROUTINE: DeclaredRouteSpec = {
  method: "PATCH",
  path: "/api/projects/:id/routines/:routineId",
  authScope: "team_member",
  summary: "Enable or disable a scheduled project routine"
}

const ROUTE_RUN_ROUTINE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/routines/:routineId/run",
  authScope: "team_member",
  summary: "Immediately trigger a project routine execution thread"
}

const ROUTE_DELETE_ROUTINE: DeclaredRouteSpec = {
  method: "DELETE",
  path: "/api/projects/:id/routines/:routineId",
  authScope: "team_member",
  summary: "Delete a scheduled project routine"
}

const ROUTE_TOGGLE_CONNECTOR: DeclaredRouteSpec = {
  method: "PUT",
  path: "/api/projects/:id/connectors/:slug",
  authScope: "team_member",
  summary: "Enable or configure a connector for a project"
}

const ROUTE_UPDATE_MEMORY: DeclaredRouteSpec = {
  method: "PUT",
  path: "/api/projects/:id/memory",
  authScope: "team_member",
  summary: "Replace or apply an instruction to the project memory document"
}

const ROUTE_INTERNAL_ROUTINES_TICK: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/internal/projects/routines/tick",
  authScope: "internal_secret",
  summary: "Dispatch claimed scheduled project routines from Convex cron tick"
}

export const PROJECTS_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_LIST_PROJECTS,
  ROUTE_UPSERT_PROJECT,
  ROUTE_GET_PROJECT,
  ROUTE_PATCH_PROJECT,
  ROUTE_DELETE_PROJECT,
  ROUTE_GET_WORKSPACE,
  ROUTE_COORDINATOR_MESSAGE,
  ROUTE_COORDINATOR_LAUNCH_PLAN,
  ROUTE_ANSWER_THREAD,
  ROUTE_SPAWN_THREAD,
  ROUTE_PATCH_THREAD,
  ROUTE_UPSERT_LIBRARY,
  ROUTE_ADD_LIBRARY_COMMENT,
  ROUTE_UPLOAD_LIBRARY,
  ROUTE_GET_LIBRARY_BLOB,
  ROUTE_DELETE_LIBRARY_ITEM,
  ROUTE_UPSERT_ROUTINE,
  ROUTE_TOGGLE_ROUTINE,
  ROUTE_RUN_ROUTINE,
  ROUTE_DELETE_ROUTINE,
  ROUTE_TOGGLE_CONNECTOR,
  ROUTE_UPDATE_MEMORY,
  ROUTE_INTERNAL_ROUTINES_TICK
]

export const ProjectsRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const {
      teamProjectStore,
      projectWorkspaceStore,
      projectCoordinator,
      authenticate
    } = yield* ApiRouteSharedContext
    const interactionServiceOpt = yield* Effect.serviceOption(InteractionService)
    const proContextOpt = yield* Effect.serviceOption(ProContextService)
    const proGovernanceOpt = yield* Effect.serviceOption(ProGovernanceService)
    const proWorkAndSurfaceOpt = yield* Effect.serviceOption(ProWorkAndSurfaceService)

    return [
      declareRoute(
        ROUTE_LIST_PROJECTS,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const url = new URL(req.url, "http://localhost")
            const teamId = (url.searchParams.get("teamId") ?? "").trim() || undefined
            const includeArchived =
              url.searchParams.get("includeArchived") === "true" ||
              url.searchParams.get("includeArchived") === "1"
            const projects = yield* teamProjectStore.listProjects(principal.accountId, {
              teamId,
              includeArchived
            })
            return yield* jsonResponse({ projects }, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_UPSERT_PROJECT,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const payload = yield* decodeJsonBody(UpsertProjectRequest, req)
            const project = yield* teamProjectStore.upsertProject(principal.accountId, payload)
            return yield* jsonResponse({ project }, 200)
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_GET_PROJECT,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const project = yield* teamProjectStore.getProject(principal.accountId, id)
            if (!project) return yield* jsonError(404, "Project not found")
            return yield* jsonResponse({ project }, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_PATCH_PROJECT,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const payload = yield* decodeJsonBody(PatchProjectRequest, req)
            const project = yield* teamProjectStore.patchProject(principal.accountId, id, payload)
            return yield* jsonResponse({ project }, 200)
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_DELETE_PROJECT,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const deleted = yield* teamProjectStore.removeProject(principal.accountId, id)
            return yield* jsonResponse({ ok: deleted, id }, deleted ? 200 : 404)
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_GET_WORKSPACE,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const workspaceData = yield* projectWorkspaceStore.getWorkspace(principal.accountId, id)
            if (!workspaceData) return yield* jsonError(404, "Project not found")
            return yield* jsonResponse({ workspace: workspaceData }, 200, {
              "cache-control": "no-store"
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_COORDINATOR_MESSAGE,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const payload = yield* decodeJsonBody(CoordinatorMessageRequest, req)
            const callbackUrl = resolveSandboxCallbackUrl(req)
            const sessionCtx = {
              accountId: principal.accountId,
              accountKind: principal.kind,
              workosUserId: principal.workosUserId,
              organizationId: principal.organizationId,
              label: principal.label,
              email: principal.email,
              callbackUrl
            }
            if (interactionServiceOpt._tag === "Some") {
              const host = (req.headers["x-forwarded-host"] ?? req.headers["host"] ?? "").trim()
              const proto = (req.headers["x-forwarded-proto"] ?? "").split(",")[0]?.trim() ||
                (host.startsWith("127.0.0.1") || host.startsWith("localhost") ? "http" : "https")
              const reqOrigin = host ? `${proto}://${host}` : "https://openagents.com"
              const slashHandled = yield* interactionServiceOpt.value.tryHandleCoordinatorSlashCommand(
                principal.accountId,
                id,
                payload.text,
                { origin: reqOrigin, ctx: sessionCtx }
              )
              if (slashHandled) {
                return yield* jsonResponse(slashHandled, 200, { "cache-control": "no-store" })
              }
            }
            if (proContextOpt._tag === "Some") {
              const rememberHandled = yield* proContextOpt.value.tryHandleCoordinatorRememberSlash(
                principal.accountId,
                id,
                payload.text,
                sessionCtx
              )
              if (rememberHandled) {
                return yield* jsonResponse(rememberHandled, 200, { "cache-control": "no-store" })
              }
            }
            if (proGovernanceOpt._tag === "Some") {
              const consultHandled = yield* proGovernanceOpt.value.tryHandleCoordinatorConsultSlash(
                principal.accountId,
                id,
                payload.text,
                sessionCtx
              )
              if (consultHandled) {
                return yield* jsonResponse(consultHandled, 200, { "cache-control": "no-store" })
              }
            }
            if (proWorkAndSurfaceOpt._tag === "Some") {
              const surfaceHandled = yield* proWorkAndSurfaceOpt.value.tryHandleCoordinatorSurfaceSlash(
                principal.accountId,
                id,
                payload.text,
                sessionCtx
              )
              if (surfaceHandled) {
                return yield* jsonResponse(surfaceHandled, 200, { "cache-control": "no-store" })
              }
            }
            const result = yield* projectCoordinator.handleMessage(
              principal.accountId,
              id,
              payload,
              sessionCtx
            )
            return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_COORDINATOR_LAUNCH_PLAN,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const payload = yield* decodeJsonBody(
              Schema.Struct({
                tasks: Schema.Array(ProposedPlanTask)
              }),
              req
            )
            const callbackUrl = resolveSandboxCallbackUrl(req)
            const result = yield* projectCoordinator.launchProposedPlan(
              principal.accountId,
              id,
              payload.tasks,
              {
                accountId: principal.accountId,
                accountKind: principal.kind,
                workosUserId: principal.workosUserId,
                organizationId: principal.organizationId,
                label: principal.label,
                email: principal.email,
                callbackUrl
              }
            )
            return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_ANSWER_THREAD,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const params = yield* HttpRouter.params
            const threadId = (params["threadId"] ?? "").trim()
            if (threadId.length === 0) return yield* jsonError(400, "Invalid thread id")
            const idemKey = readIdempotencyKey(req)
            const cacheKey = idemKey
              ? `${principal.accountId}:thread-answer:${id}:${threadId}:${idemKey}`
              : null
            if (cacheKey) {
              const cached = lookupCachedIdempotentResponse(cacheKey)
              if (cached) {
                return yield* jsonResponse(cached.body, cached.status, {
                  "cache-control": "no-store",
                  "x-idempotency-replayed": "true"
                })
              }
            }
            const payload = yield* decodeJsonBody(
              Schema.Struct({ answer: Schema.String }),
              req
            )
            const callbackUrl = resolveSandboxCallbackUrl(req)
            const out = yield* projectCoordinator.answerThreadQuick(
              principal.accountId,
              id,
              threadId,
              payload.answer,
              {
                accountId: principal.accountId,
                accountKind: principal.kind,
                workosUserId: principal.workosUserId,
                organizationId: principal.organizationId,
                label: principal.label,
                email: principal.email,
                callbackUrl
              }
            )
            if (cacheKey) storeCachedIdempotentResponse(cacheKey, 200, out)
            return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_SPAWN_THREAD,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const payload = yield* decodeJsonBody(SpawnProjectThreadRequest, req)
            const callbackUrl = resolveSandboxCallbackUrl(req)
            const thread = yield* projectCoordinator.spawnAndStartThread(
              principal.accountId,
              id,
              payload,
              {
                accountId: principal.accountId,
                accountKind: principal.kind,
                workosUserId: principal.workosUserId,
                organizationId: principal.organizationId,
                label: principal.label,
                email: principal.email,
                callbackUrl
              }
            )
            return yield* jsonResponse({ thread }, 201, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_PATCH_THREAD,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const params = yield* HttpRouter.params
            const threadId = (params["threadId"] ?? "").trim()
            if (threadId.length === 0) return yield* jsonError(400, "Invalid thread id")
            const idemKey = readIdempotencyKey(req)
            const cacheKey = idemKey
              ? `${principal.accountId}:thread-patch:${id}:${threadId}:${idemKey}`
              : null
            if (cacheKey) {
              const cached = lookupCachedIdempotentResponse(cacheKey)
              if (cached) {
                return yield* jsonResponse(cached.body, cached.status, {
                  "x-idempotency-replayed": "true"
                })
              }
            }
            const payload = yield* decodeJsonBody(PatchProjectThreadRequest, req)
            const thread = yield* projectWorkspaceStore.updateThreadState(
              principal.accountId,
              id,
              threadId,
              payload
            )
            if (!thread) return yield* jsonError(404, "Thread not found")
            const body = { thread }
            if (cacheKey) storeCachedIdempotentResponse(cacheKey, 200, body)
            return yield* jsonResponse(body, 200)
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_UPSERT_LIBRARY,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const payload = yield* decodeJsonBody(UpsertLibraryItemRequest, req)
            const item = yield* projectWorkspaceStore.upsertLibraryItem(
              principal.accountId,
              id,
              payload
            )
            return yield* jsonResponse({ item }, 201)
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_ADD_LIBRARY_COMMENT,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const params = yield* HttpRouter.params
            const itemId = (params["itemId"] ?? "").trim()
            if (itemId.length === 0) return yield* jsonError(400, "Invalid library item id")
            const payload = yield* decodeJsonBody(AddLibraryCommentRequest, req)
            const item = yield* projectWorkspaceStore.addLibraryComment(
              principal.accountId,
              id,
              itemId,
              principal.label || principal.email || "Member",
              payload.text
            )
            if (!item) return yield* jsonError(404, "Library item not found")
            return yield* jsonResponse({ item }, 200)
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_UPLOAD_LIBRARY,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const payload = yield* decodeJsonBody(
              Schema.Struct({
                fileName: Schema.String,
                mimeType: Schema.optional(Schema.String),
                dataBase64: Schema.String,
                title: Schema.optional(Schema.String),
                folder: Schema.optional(Schema.String),
                kind: Schema.optional(Schema.Literals(["upload", "artifact"])),
                pinned: Schema.optional(Schema.Boolean)
              }),
              req
            )
            const fileName = payload.fileName.trim().slice(0, 180)
            if (fileName.length === 0) {
              return yield* jsonError(400, "fileName is required")
            }
            const cleanBase64 = payload.dataBase64.replace(/^data:[^;]+;base64,/i, "").trim()
            const bytes = new Uint8Array(Buffer.from(cleanBase64, "base64"))
            if (bytes.byteLength === 0) {
              return yield* jsonError(400, "Uploaded file cannot be empty")
            }
            if (bytes.byteLength > MAX_LIBRARY_UPLOAD_BYTES) {
              return yield* jsonError(
                413,
                `Uploaded file exceeds the ${Math.round(MAX_LIBRARY_UPLOAD_BYTES / (1024 * 1024))}MB limit.`
              )
            }
            const mimeType = inferLibraryMimeType(fileName, payload.mimeType)
            let storageId: string | undefined
            if (projectWorkspaceStore.storeLibraryBlob) {
              const stored = yield* projectWorkspaceStore.storeLibraryBlob(
                principal.accountId,
                id,
                { bytes, mimeType }
              )
              storageId = stored.storageId
            }
            const isText = isTextLibraryMimeType(mimeType, fileName)
            let content = isText
              ? new TextDecoder("utf-8", { fatal: false }).decode(bytes).slice(0, 120000)
              : `Binary file: ${fileName} (${mimeType}, ${bytes.byteLength.toLocaleString("en-US")} bytes)`
            let summary = isText
              ? content.replace(/\s+/g, " ").trim().slice(0, 160)
              : `${fileName} · ${mimeType} · ${Math.max(1, Math.round(bytes.byteLength / 1024))} KB`

            if (!isText && isExtractableDocumentLibraryMimeType(mimeType, fileName)) {
              const docTextOpt = yield* Effect.serviceOption(DocumentText)
              const docText = docTextOpt._tag === "Some" ? docTextOpt.value : DocumentText.make()
              const extracted = yield* docText
                .extractBuffer(bytes, fileName)
                .pipe(Effect.orElseSucceed(() => null))
              if (extracted && extracted.text.trim().length > 0) {
                content = extracted.text.slice(0, 120000)
                const pagePrefix =
                  typeof extracted.pageCount === "number" && extracted.pageCount > 0
                    ? `${extracted.pageCount} ${extracted.pageCount === 1 ? "page" : "pages"} · `
                    : ""
                summary = `${pagePrefix}${content.replace(/\s+/g, " ").trim()}`.slice(0, 160)
              } else if (extracted && typeof extracted.pageCount === "number" && extracted.pageCount > 0) {
                summary = `${fileName} · ${extracted.pageCount} ${extracted.pageCount === 1 ? "page" : "pages"} · ${Math.max(1, Math.round(bytes.byteLength / 1024))} KB`
              }
            }

            const title = (payload.title ?? "").trim() || fileName
            const item = yield* projectWorkspaceStore.upsertLibraryItem(principal.accountId, id, {
              kind: payload.kind ?? "upload",
              folder: (payload.folder ?? "").trim() || "Uploads",
              title,
              mimeType,
              content,
              summary,
              ...(storageId !== undefined ? { storageId } : {}),
              byteLength: bytes.byteLength,
              fileName,
              ...(payload.pinned !== undefined ? { pinned: payload.pinned } : {})
            })
            return yield* jsonResponse({ item }, 201)
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_GET_LIBRARY_BLOB,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const params = yield* HttpRouter.params
            const itemId = (params["itemId"] ?? "").trim()
            if (itemId.length === 0) return yield* jsonError(400, "Invalid library item id")
            const workspaceData = yield* projectWorkspaceStore.getWorkspace(principal.accountId, id)
            if (!workspaceData) return yield* jsonError(404, "Project not found")
            const item = workspaceData.libraryItems.find((i) => i.id === itemId)
            if (!item) return yield* jsonError(404, "Library item not found")

            const safeName = (item.fileName || item.title || "library-item")
              .replace(/[^a-zA-Z0-9._-]+/g, "-")
              .slice(0, 120)

            if (item.storageId) {
              if (projectWorkspaceStore.getLibraryBlobUrl) {
                const url = yield* projectWorkspaceStore
                  .getLibraryBlobUrl(principal.accountId, id, item.storageId)
                  .pipe(Effect.orElseSucceed(() => null))
                if (url) {
                  return HttpServerResponse.empty({
                    status: 302,
                    headers: {
                      location: url,
                      "cache-control": "private, no-store"
                    }
                  })
                }
              }
              const memBlob = projectWorkspaceStore.getMemoryLibraryBlob?.(item.storageId) ?? null
              if (memBlob) {
                return HttpServerResponse.uint8Array(memBlob.bytes, {
                  status: 200,
                  headers: {
                    "content-type": memBlob.mimeType || item.mimeType || "application/octet-stream",
                    "content-disposition": `inline; filename="${safeName}"`,
                    "cache-control": "private, no-store"
                  }
                })
              }
            }

            return HttpServerResponse.text(item.content, {
              status: 200,
              headers: {
                "content-type": `${item.mimeType || "text/plain"}; charset=utf-8`,
                "content-disposition": `inline; filename="${safeName}"`,
                "cache-control": "private, no-store"
              }
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_DELETE_LIBRARY_ITEM,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const params = yield* HttpRouter.params
            const itemId = (params["itemId"] ?? "").trim()
            if (itemId.length === 0) return yield* jsonError(400, "Invalid library item id")
            const ok = yield* projectWorkspaceStore.removeLibraryItem(
              principal.accountId,
              id,
              itemId
            )
            return yield* jsonResponse({ ok, id: itemId }, ok ? 200 : 404)
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_UPSERT_ROUTINE,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const payload = yield* decodeJsonBody(UpsertRoutineRequest, req)
            const routine = yield* projectWorkspaceStore.upsertRoutine(
              principal.accountId,
              id,
              payload
            )
            return yield* jsonResponse({ routine }, 201)
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_TOGGLE_ROUTINE,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const params = yield* HttpRouter.params
            const routineId = (params["routineId"] ?? "").trim()
            if (routineId.length === 0) return yield* jsonError(400, "Invalid routine id")
            const payload = yield* decodeJsonBody(
              Schema.Struct({ enabled: Schema.Boolean }),
              req
            )
            const routine = yield* projectWorkspaceStore.toggleRoutine(
              principal.accountId,
              id,
              routineId,
              payload.enabled
            )
            if (!routine) return yield* jsonError(404, "Routine not found")
            return yield* jsonResponse({ routine }, 200)
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_RUN_ROUTINE,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const params = yield* HttpRouter.params
            const routineId = (params["routineId"] ?? "").trim()
            if (routineId.length === 0) return yield* jsonError(400, "Invalid routine id")
            const callbackUrl = resolveSandboxCallbackUrl(req)
            const out = yield* projectCoordinator.runRoutineNow(
              principal.accountId,
              id,
              routineId,
              {
                accountId: principal.accountId,
                accountKind: principal.kind,
                workosUserId: principal.workosUserId,
                organizationId: principal.organizationId,
                label: principal.label,
                email: principal.email,
                callbackUrl
              }
            )
            return yield* jsonResponse(out, 200)
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_DELETE_ROUTINE,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const params = yield* HttpRouter.params
            const routineId = (params["routineId"] ?? "").trim()
            if (routineId.length === 0) return yield* jsonError(400, "Invalid routine id")
            const ok = yield* projectWorkspaceStore.removeRoutine(
              principal.accountId,
              id,
              routineId
            )
            return yield* jsonResponse({ ok, id: routineId }, ok ? 200 : 404)
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_TOGGLE_CONNECTOR,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const params = yield* HttpRouter.params
            const slug = (params["slug"] ?? "").trim()
            if (slug.length === 0) return yield* jsonError(400, "Invalid connector slug")
            const payload = yield* decodeJsonBody(ToggleConnectorRequest, req)
            const connector = yield* projectWorkspaceStore.toggleConnector(
              principal.accountId,
              id,
              slug,
              payload
            )
            return yield* jsonResponse({ connector }, 200)
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_UPDATE_MEMORY,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const payload = yield* decodeJsonBody(UpdateMemoryRequest, req)
            const existing = yield* teamProjectStore.getProject(principal.accountId, id)
            if (!existing) return yield* jsonError(404, "Project not found")
            const nextDoc =
              payload.mode === "instruction"
                ? applyMemoryInstruction(existing.memoryDoc ?? "", payload.text)
                : payload.text
            const project = yield* projectWorkspaceStore.updateMemory(
              principal.accountId,
              id,
              nextDoc
            )
            return yield* jsonResponse({ project }, 200)
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_INTERNAL_ROUTINES_TICK,
        (req) =>
          Effect.gen(function*() {
            const expectedSecret = (process.env["OA_CONVEX_INTERNAL_SECRET"] ?? "").trim()
            if (expectedSecret.length === 0) {
              return yield* jsonError(503, "internal_secret_unconfigured")
            }
            const direct = (req.headers["x-oa-convex-secret"] ?? "").trim()
            const authHeader = (req.headers["authorization"] ?? "").trim()
            const presented =
              direct.length > 0
                ? direct
                : /^bearer\s+/i.test(authHeader)
                  ? authHeader.replace(/^bearer\s+/i, "").trim()
                  : ""
            const expectedBuf = Buffer.from(expectedSecret, "utf8")
            const presentedBuf = Buffer.from(presented, "utf8")
            if (
              presentedBuf.length !== expectedBuf.length ||
              !timingSafeEqual(presentedBuf, expectedBuf)
            ) {
              return yield* jsonError(401, "unauthorized")
            }

            const payload = yield* decodeJsonBody(
              Schema.Struct({
                routines: Schema.Array(
                  Schema.Struct({
                    routineId: Schema.String,
                    projectId: Schema.String,
                    accountId: Schema.String,
                    runId: Schema.optional(Schema.String),
                    idempotencyKey: Schema.optional(Schema.String),
                    scheduledSlotUtc: Schema.optional(Schema.Number),
                    attempt: Schema.optional(Schema.Number),
                    name: Schema.optional(Schema.String),
                    prompt: Schema.optional(Schema.String),
                    cronExpression: Schema.optional(Schema.String),
                    timezone: Schema.optional(Schema.String),
                    nextRunMs: Schema.optional(Schema.Number)
                  })
                )
              }),
              req
            )
            const callbackUrl = resolveSandboxCallbackUrl(req)
            let dispatched = 0
            const failed: Array<{ readonly routineId: string; readonly error: string }> = []
            const results: Array<{
              readonly routineId: string
              readonly runId?: string | undefined
              readonly conversationId: string
            }> = []
            for (const item of payload.routines) {
              const res = yield* projectCoordinator
                .runRoutineNow(item.accountId, item.projectId, item.routineId, {
                  accountId: item.accountId,
                  accountKind: "person",
                  callbackUrl,
                  ...(item.nextRunMs !== undefined ? { nextRunMs: item.nextRunMs } : {})
                })
                .pipe(Effect.result)
              if (res._tag === "Success") {
                dispatched += 1
                results.push({
                  routineId: item.routineId,
                  ...(item.runId !== undefined ? { runId: item.runId } : {}),
                  conversationId: res.success.thread.conversationId
                })
              } else {
                failed.push({ routineId: item.routineId, error: res.failure.message })
              }
            }
            return yield* jsonResponse(
              {
                ok: true,
                claimed: payload.routines.length,
                dispatched,
                failed,
                results
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      )
    ]
  })
).pipe(Layer.provide(ApiRouteSharedContextLive))
