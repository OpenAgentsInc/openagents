/**
 * Composer power-user API routes:
 * - Follow-up queue CRUD + Send-Now promotion (`/api/sessions/:id/queue*`)
 * - Multi-format session uploads with isolated document text extraction (`/api/sessions/:id/uploads*`)
 * - Fuzzy mention data endpoints (`/api/sessions/:id/mentions/{files,prs}`)
 */
import { Effect, Schema } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { EditQueuedTurnRequest, EnqueueTurnRequest } from "@openagentsinc/shared/api.ts"
import {
  fuzzyMatchScore,
  MAX_DOCUMENT_UPLOAD_BYTES,
  type ComposerMentionFile,
  type ComposerMentionPr
} from "@openagentsinc/shared/composer.ts"
import { Auth, AuthError, resolvePrincipalSessionId, type AuthPrincipal } from "../Auth.ts"
import { ProjectWorkspaceStore } from "../ProjectWorkspaceStore.ts"
import { WorkerBackend } from "../SandboxBridge.ts"
import { EventStoreError, SessionEventStore } from "../SessionEventStore.ts"
import { SessionHub, SessionHubError, type SessionContext } from "../SessionHub.ts"
import { SessionUploadError, SessionUploadStore } from "../SessionUploadStore.ts"
import { SyncTokenService } from "../SyncTokenService.ts"
import { TeamProjectStore } from "../TeamProjectStore.ts"
import { WorkspaceService } from "../WorkspaceService.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_QUEUE_LIST: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/sessions/:id/queue",
  authScope: "authenticated",
  summary: "List persisted follow-up queued turns for a session"
}

const ROUTE_QUEUE_ADD: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/sessions/:id/queue",
  authScope: "authenticated",
  summary: "Append a follow-up turn to a session queue"
}

const ROUTE_QUEUE_EDIT: DeclaredRouteSpec = {
  method: "PATCH",
  path: "/api/sessions/:id/queue/:queuedId",
  authScope: "authenticated",
  summary: "Edit a queued follow-up turn without disturbing the active turn"
}

const ROUTE_QUEUE_DELETE: DeclaredRouteSpec = {
  method: "DELETE",
  path: "/api/sessions/:id/queue/:queuedId",
  authScope: "authenticated",
  summary: "Remove a queued follow-up turn from the session queue"
}

const ROUTE_QUEUE_PROMOTE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/sessions/:id/queue/:queuedId/send-now",
  authScope: "authenticated",
  summary: "Promote a queued follow-up turn immediately via mid-turn steer or immediate turn start"
}

const ROUTE_UPLOADS_CREATE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/sessions/:id/uploads",
  authScope: "authenticated",
  summary: "Upload multi-format attachment outside project git tree and extract document text in an isolated child process"
}

const ROUTE_UPLOADS_LIST: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/sessions/:id/uploads",
  authScope: "authenticated",
  summary: "List uploaded file attachments for a session"
}

const ROUTE_UPLOADS_GET: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/sessions/:id/uploads/:uploadId",
  authScope: "authenticated",
  summary: "Read uploaded file attachment metadata or raw bytes for a session"
}

const ROUTE_MENTIONS_FILES: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/sessions/:id/mentions/files",
  authScope: "authenticated",
  summary: "List and fuzzy-search workspace files for @file composer mentions"
}

const ROUTE_MENTIONS_PRS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/sessions/:id/mentions/prs",
  authScope: "authenticated",
  summary: "List and fuzzy-search project pull requests for #PR composer mentions"
}

export const COMPOSER_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_QUEUE_LIST,
  ROUTE_QUEUE_ADD,
  ROUTE_QUEUE_EDIT,
  ROUTE_QUEUE_DELETE,
  ROUTE_QUEUE_PROMOTE,
  ROUTE_UPLOADS_CREATE,
  ROUTE_UPLOADS_LIST,
  ROUTE_UPLOADS_GET,
  ROUTE_MENTIONS_FILES,
  ROUTE_MENTIONS_PRS
]

const NO_STORE_HEADERS = { "cache-control": "no-store" } as const

const toLowercaseHeaders = (
  headers: Readonly<Record<string, string | ReadonlyArray<string> | undefined>>
): Record<string, string | undefined> => {
  const out: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(headers)) {
    out[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : typeof v === "string" ? v : undefined
  }
  return out
}

const jsonResponse = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: NO_STORE_HEADERS })

const mapError = (err: unknown): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  if (err instanceof AuthError) {
    return Effect.succeed(jsonResponse({ error: err.message }, err.status))
  }
  if (err instanceof SessionHubError) {
    return Effect.succeed(jsonResponse({ error: err.message }, err.status))
  }
  if (err instanceof SessionUploadError) {
    return Effect.succeed(jsonResponse({ error: err.message, code: err.code }, err.status))
  }
  if (err instanceof EventStoreError) {
    return Effect.succeed(jsonResponse({ error: err.message }, err.status))
  }
  return Effect.logError(`composer_routes.unhandled_error err=${String(err)}`).pipe(
    Effect.andThen(Effect.succeed(jsonResponse({ error: "Request failed" }, 500)))
  )
}

const IGNORED_MENTION_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  ".vercel",
  ".next",
  "target",
  "build",
  ".turbo",
  "coverage",
  "__pycache__"
])

const walkWorkspaceMentionFiles = (
  listDir: (dir: string) => Effect.Effect<ReadonlyArray<{ readonly path: string; readonly name: string; readonly kind: "file" | "dir"; readonly size?: number | undefined }>>,
  maxFiles = 300,
  maxDepth = 4
): Effect.Effect<ReadonlyArray<ComposerMentionFile>> =>
  Effect.gen(function*() {
    const out: Array<ComposerMentionFile> = []
    const queue: Array<{ readonly dir: string; readonly depth: number }> = [{ dir: "", depth: 0 }]
    let dirsVisited = 0

    while (queue.length > 0 && out.length < maxFiles && dirsVisited < 40) {
      const next = queue.shift()!
      dirsVisited += 1
      const entries = yield* listDir(next.dir).pipe(Effect.orElseSucceed(() => []))
      for (const entry of entries) {
        if (entry.kind === "dir") {
          if (
            next.depth < maxDepth &&
            !IGNORED_MENTION_DIRS.has(entry.name) &&
            !entry.name.startsWith(".")
          ) {
            queue.push({ dir: entry.path, depth: next.depth + 1 })
          }
          continue
        }
        out.push({
          path: entry.path,
          name: entry.name,
          kind: "file",
          ...(entry.size !== undefined ? { size: entry.size } : {})
        })
        if (out.length >= maxFiles) break
      }
    }
    return out
  })

const parseUploadPayload = (
  req: HttpServerRequest.HttpServerRequest
): Effect.Effect<
  {
    readonly fileName: string
    readonly mimeType?: string | undefined
    readonly bytes: Uint8Array
    readonly source?: "upload" | "pasted-text" | undefined
  },
  SessionUploadError
> =>
  Effect.gen(function*() {
    const headers = toLowercaseHeaders(req.headers)
    const contentType = (headers["content-type"] ?? "").toLowerCase()

    if (contentType.includes("application/json")) {
      const raw = yield* req.json.pipe(
        Effect.mapError(
          () => new SessionUploadError("Invalid JSON upload body.", 400, "invalid_body")
        )
      )
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        return yield* Effect.fail(
          new SessionUploadError("Expected JSON object upload body.", 400, "invalid_body")
        )
      }
      const rec = raw as Record<string, unknown>
      const fileName =
        typeof rec["fileName"] === "string" && rec["fileName"].trim().length > 0
          ? rec["fileName"].trim()
          : typeof rec["name"] === "string" && rec["name"].trim().length > 0
            ? rec["name"].trim()
            : ""
      if (fileName.length === 0) {
        return yield* Effect.fail(
          new SessionUploadError("fileName is required.", 400, "missing_filename")
        )
      }
      const mimeType =
        typeof rec["mimeType"] === "string" && rec["mimeType"].trim().length > 0
          ? rec["mimeType"].trim()
          : undefined
      const source = rec["source"] === "pasted-text" ? ("pasted-text" as const) : ("upload" as const)

      let bytes: Uint8Array
      if (typeof rec["dataBase64"] === "string") {
        // Rough pre-check before Buffer.from to avoid allocating giant buffers on oversized payloads
        if (rec["dataBase64"].length > Math.ceil(MAX_DOCUMENT_UPLOAD_BYTES * 1.4)) {
          return yield* Effect.fail(
            new SessionUploadError(
              `File "${fileName}" exceeds the 16 MiB upload limit.`,
              413,
              "oversized"
            )
          )
        }
        bytes = new Uint8Array(Buffer.from(rec["dataBase64"], "base64"))
      } else if (typeof rec["text"] === "string") {
        bytes = new TextEncoder().encode(rec["text"])
      } else {
        return yield* Effect.fail(
          new SessionUploadError(
            "Provide either dataBase64 or text in JSON upload body.",
            400,
            "missing_data"
          )
        )
      }
      return {
        fileName,
        ...(mimeType !== undefined ? { mimeType } : {}),
        bytes,
        source
      }
    }

    if (contentType.includes("multipart/form-data")) {
      const ab = yield* req.arrayBuffer.pipe(
        Effect.mapError(
          () => new SessionUploadError("Failed to read multipart upload body.", 400, "invalid_body")
        )
      )
      if (ab.byteLength > MAX_DOCUMENT_UPLOAD_BYTES + 256 * 1024) {
        return yield* Effect.fail(
          new SessionUploadError("Upload exceeds the 16 MiB limit.", 413, "oversized")
        )
      }
      const webReq = new Request("http://localhost/upload", {
        method: "POST",
        headers: { "content-type": headers["content-type"] ?? "multipart/form-data" },
        body: ab
      })
      const form = yield* Effect.tryPromise({
        try: () => webReq.formData(),
        catch: () => new SessionUploadError("Invalid multipart/form-data body.", 400, "invalid_body")
      })
      const fileEntry = form.get("file")
      if (!(fileEntry instanceof File)) {
        return yield* Effect.fail(
          new SessionUploadError("Multipart form requires a 'file' field.", 400, "missing_file")
        )
      }
      const bytes = new Uint8Array(
        yield* Effect.tryPromise({
          try: () => fileEntry.arrayBuffer(),
          catch: () => new SessionUploadError("Failed to read uploaded file.", 400, "invalid_body")
        })
      )
      const sourceField = form.get("source")
      const source = sourceField === "pasted-text" ? ("pasted-text" as const) : ("upload" as const)
      return {
        fileName: fileEntry.name || "attachment.bin",
        ...(fileEntry.type ? { mimeType: fileEntry.type } : {}),
        bytes,
        source
      }
    }

    // Raw binary body with x-file-name header
    const fileName = (headers["x-file-name"] ?? "").trim()
    if (fileName.length === 0) {
      return yield* Effect.fail(
        new SessionUploadError(
          "Unsupported content-type; send JSON, multipart/form-data, or binary with x-file-name header.",
          400,
          "invalid_body"
        )
      )
    }
    const ab = yield* req.arrayBuffer.pipe(
      Effect.mapError(
        () => new SessionUploadError("Failed to read binary upload body.", 400, "invalid_body")
      )
    )
    return {
      fileName: decodeURIComponent(fileName),
      ...(contentType.length > 0 ? { mimeType: contentType } : {}),
      bytes: new Uint8Array(ab),
      source: headers["x-upload-source"] === "pasted-text" ? "pasted-text" : "upload"
    }
  })

export const ComposerRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const hub = yield* SessionHub
    const store = yield* SessionEventStore
    const uploadStoreOpt = yield* Effect.serviceOption(SessionUploadStore)
    const uploadStore =
      uploadStoreOpt._tag === "Some" ? uploadStoreOpt.value : SessionUploadStore.make()
    const syncTokensOpt = yield* Effect.serviceOption(SyncTokenService)
    const syncTokens =
      syncTokensOpt._tag === "Some" ? syncTokensOpt.value : SyncTokenService.makeEphemeral()
    const workspaceOpt = yield* Effect.serviceOption(WorkspaceService)
    const workspace = workspaceOpt._tag === "Some" ? workspaceOpt.value : null
    const backendOpt = yield* Effect.serviceOption(WorkerBackend)
    const backend = backendOpt._tag === "Some" ? backendOpt.value : null
    const projectWorkspaceOpt = yield* Effect.serviceOption(ProjectWorkspaceStore)
    const projectWorkspace =
      projectWorkspaceOpt._tag === "Some" ? projectWorkspaceOpt.value : null
    const teamProjectOpt = yield* Effect.serviceOption(TeamProjectStore)
    const teamProject = teamProjectOpt._tag === "Some" ? teamProjectOpt.value : null

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(toLowercaseHeaders(req.headers), req.method).pipe(
        Effect.flatMap((principal) => {
          const sid = resolvePrincipalSessionId(principal)
          if (principal.authMethod !== "dev_local" && syncTokens.isSessionRevoked(sid)) {
            return Effect.fail(new AuthError("Session has been revoked", 401))
          }
          return Effect.succeed(principal)
        })
      )

    const toSessionCtx = (principal: AuthPrincipal): SessionContext => ({
      accountId: principal.accountId,
      accountKind: principal.authMethod === "dev_local" ? "dev" : "person",
      ...(principal.workosUserId !== undefined ? { workosUserId: principal.workosUserId } : {}),
      ...(principal.organizationId !== undefined
        ? { organizationId: principal.organizationId }
        : {}),
      ...(principal.label !== undefined ? { label: principal.label } : {}),
      ...(principal.email !== undefined ? { email: principal.email } : {})
    })

    const readSessionIdParam = Effect.gen(function*() {
      const params = yield* HttpRouter.params
      const id = (params["id"] ?? "").trim()
      if (id.length === 0 || id.length > 160) {
        return yield* Effect.fail(new SessionHubError("Invalid session id", 400))
      }
      return id
    })

    return [
      declareRoute(ROUTE_QUEUE_LIST, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const sessionId = yield* readSessionIdParam
          const queuedTurns = yield* hub.listQueue(sessionId, toSessionCtx(principal))
          return jsonResponse({ queuedTurns })
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_QUEUE_ADD, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const sessionId = yield* readSessionIdParam
          const rawBody = yield* req.json.pipe(
            Effect.mapError(() => new SessionHubError("Invalid JSON request body", 400))
          )
          const decoded = Schema.decodeUnknownOption(EnqueueTurnRequest)(rawBody)
          if (decoded._tag === "None") {
            return yield* Effect.fail(new SessionHubError("Invalid queued turn payload", 400))
          }
          const result = yield* hub.enqueueTurn(sessionId, decoded.value, toSessionCtx(principal))
          return jsonResponse(
            {
              item: result.item,
              queuedTurns: result.queue,
              snapshot: result.snapshot
            },
            201
          )
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_QUEUE_EDIT, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const sessionId = (params["id"] ?? "").trim()
          const queuedId = (params["queuedId"] ?? "").trim()
          if (sessionId.length === 0 || queuedId.length === 0) {
            return yield* Effect.fail(new SessionHubError("Missing sessionId or queuedId", 400))
          }
          const rawBody = yield* req.json.pipe(
            Effect.mapError(() => new SessionHubError("Invalid JSON request body", 400))
          )
          const decoded = Schema.decodeUnknownOption(EditQueuedTurnRequest)(rawBody)
          if (decoded._tag === "None") {
            return yield* Effect.fail(new SessionHubError("Invalid edit queued turn payload", 400))
          }
          const result = yield* hub.editQueuedTurn(
            sessionId,
            queuedId,
            decoded.value,
            toSessionCtx(principal)
          )
          return jsonResponse({
            item: result.item,
            queuedTurns: result.queue,
            snapshot: result.snapshot
          })
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_QUEUE_DELETE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const sessionId = (params["id"] ?? "").trim()
          const queuedId = (params["queuedId"] ?? "").trim()
          if (sessionId.length === 0 || queuedId.length === 0) {
            return yield* Effect.fail(new SessionHubError("Missing sessionId or queuedId", 400))
          }
          const result = yield* hub.removeQueuedTurn(
            sessionId,
            queuedId,
            toSessionCtx(principal)
          )
          return jsonResponse({
            removed: result.removed,
            queuedTurns: result.queue,
            snapshot: result.snapshot
          })
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_QUEUE_PROMOTE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const sessionId = (params["id"] ?? "").trim()
          const queuedId = (params["queuedId"] ?? "").trim()
          if (sessionId.length === 0 || queuedId.length === 0) {
            return yield* Effect.fail(new SessionHubError("Missing sessionId or queuedId", 400))
          }
          const result = yield* hub.promoteQueuedTurn(
            sessionId,
            queuedId,
            toSessionCtx(principal)
          )
          return jsonResponse({
            mode: result.mode,
            queuedTurns: result.queue,
            snapshot: result.snapshot
          })
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_UPLOADS_CREATE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const sessionId = yield* readSessionIdParam
          const parsed = yield* parseUploadPayload(req)
          const saved = yield* uploadStore.saveUpload({
            accountId: principal.accountId,
            sessionId,
            fileName: parsed.fileName,
            ...(parsed.mimeType !== undefined ? { mimeType: parsed.mimeType } : {}),
            bytes: parsed.bytes,
            ...(parsed.source !== undefined ? { source: parsed.source } : {})
          })
          return jsonResponse({ attachment: saved.attachment }, 201)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_UPLOADS_LIST, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const sessionId = yield* readSessionIdParam
          const uploads = yield* uploadStore.listSessionUploads(principal.accountId, sessionId)
          return jsonResponse({ uploads })
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_UPLOADS_GET, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const sessionId = (params["id"] ?? "").trim()
          const uploadId = (params["uploadId"] ?? "").trim()
          if (sessionId.length === 0 || uploadId.length === 0) {
            return yield* Effect.fail(new SessionUploadError("Missing uploadId", 400, "invalid_id"))
          }
          const url = new URL(req.url, "http://localhost")
          if (url.searchParams.get("raw") === "1") {
            const blob = yield* uploadStore.readUploadBytes(
              principal.accountId,
              sessionId,
              uploadId
            )
            if (blob === null) {
              return jsonResponse({ error: "Upload not found" }, 404)
            }
            return HttpServerResponse.uint8Array(blob.bytes, {
              status: 200,
              headers: {
                "content-type": blob.mimeType,
                "x-content-type-options": "nosniff",
                "cache-control": "private, max-age=300"
              }
            })
          }
          const stored = yield* uploadStore.getUpload(principal.accountId, sessionId, uploadId)
          if (stored === null) {
            return jsonResponse({ error: "Upload not found" }, 404)
          }
          return jsonResponse({ attachment: stored.attachment })
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_MENTIONS_FILES, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const sessionId = yield* readSessionIdParam
          const url = new URL(req.url, "http://localhost")
          const query = (url.searchParams.get("q") ?? "").trim()
          const limit = Math.max(1, Math.min(200, Number(url.searchParams.get("limit") ?? 80) || 80))

          let files: ReadonlyArray<ComposerMentionFile> = []
          if (backend?.mode === "remote_sandbox" && backend.workspace !== undefined) {
            const client = backend.workspace
            files = yield* walkWorkspaceMentionFiles((dir) =>
              client.listTree(sessionId, dir).pipe(
                Effect.map((res) =>
                  res.entries.map((e) => ({
                    path: e.path,
                    name: e.name,
                    kind: e.kind,
                    ...(e.size !== undefined ? { size: e.size } : {})
                  }))
                ),
                Effect.orElseSucceed(() => [])
              )
            )
          } else if (workspace !== null) {
            files = yield* walkWorkspaceMentionFiles((dir) =>
              workspace.listTree(dir).pipe(
                Effect.map((res) =>
                  res.entries.map((e) => ({
                    path: e.path,
                    name: e.name,
                    kind: e.kind,
                    ...(e.size !== undefined ? { size: e.size } : {})
                  }))
                ),
                Effect.orElseSucceed(() => [])
              )
            )
          }
          void principal

          if (query.length > 0) {
            const scored = files
              .map((f) => {
                const sName = fuzzyMatchScore(f.name, query)
                const sPath = fuzzyMatchScore(f.path, query)
                const score =
                  sName !== null && sPath !== null
                    ? Math.min(sName, sPath + 3)
                    : sName !== null
                      ? sName
                      : sPath !== null
                        ? sPath + 3
                        : null
                return score !== null ? { f, score } : null
              })
              .filter((x): x is { readonly f: ComposerMentionFile; readonly score: number } => x !== null)
              .sort((a, b) => a.score - b.score || a.f.path.localeCompare(b.f.path))
            files = scored.slice(0, limit).map((x) => x.f)
          } else {
            files = files.slice(0, limit)
          }
          return jsonResponse({ files })
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_MENTIONS_PRS, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const sessionId = yield* readSessionIdParam
          const url = new URL(req.url, "http://localhost")
          const query = (url.searchParams.get("q") ?? "").trim()
          let projectId = (url.searchParams.get("projectId") ?? "").trim()

          if (projectId.length === 0) {
            const conv = yield* store
              .getConversation(principal.accountId, sessionId)
              .pipe(Effect.orElseSucceed(() => null))
            projectId = (conv?.projectId ?? "").trim()
          }

          const collected: Array<ComposerMentionPr> = []
          if (projectWorkspace !== null) {
            if (projectId.length > 0) {
              const bundle = yield* projectWorkspace
                .getWorkspace(principal.accountId, projectId)
                .pipe(Effect.orElseSucceed(() => null))
              for (const pr of bundle?.pullRequests ?? []) {
                collected.push({
                  id: pr.id,
                  prNumber: pr.prNumber,
                  title: pr.title,
                  repoSlug: pr.repoSlug,
                  ...(pr.branchName ? { branchName: pr.branchName } : {}),
                  status: pr.status,
                  ...(pr.url ? { url: pr.url } : {})
                })
              }
            } else if (teamProject !== null) {
              const projects = yield* teamProject
                .listProjects(principal.accountId)
                .pipe(Effect.orElseSucceed(() => []))
              for (const proj of projects.slice(0, 8)) {
                const bundle = yield* projectWorkspace
                  .getWorkspace(principal.accountId, proj.id)
                  .pipe(Effect.orElseSucceed(() => null))
                for (const pr of bundle?.pullRequests ?? []) {
                  collected.push({
                    id: pr.id,
                    prNumber: pr.prNumber,
                    title: pr.title,
                    repoSlug: pr.repoSlug,
                    ...(pr.branchName ? { branchName: pr.branchName } : {}),
                    status: pr.status,
                    ...(pr.url ? { url: pr.url } : {})
                  })
                }
              }
            }
          }

          const prs =
            query.length > 0
              ? collected.filter(
                  (pr) =>
                    fuzzyMatchScore(String(pr.prNumber), query) !== null ||
                    fuzzyMatchScore(pr.title, query) !== null ||
                    fuzzyMatchScore(pr.repoSlug, query) !== null
                )
              : collected

          return jsonResponse({ prs })
        }).pipe(Effect.catch(mapError))
      )
    ]
  })
)
