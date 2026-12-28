/**
 * Effuse Sync HTTP RPC & Blob Routes (`/api/sync/query`, `/api/sync/mutate`,
 * `/api/sync/mutation`, `/api/sync/blobs/*` — `#15135`, `EC-M3a`).
 */
import { Clock, Effect } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import { BlobRegistryError } from "../db/index.ts"
import {
  createEffuseWebSyncRuntime, EffuseWebSyncRuntimeService
} from "../effuseRealtimeRuntime.ts"
import {
  lookupCachedIdempotentResponse, readIdempotencyKey, resolveRequestOrigin,
  storeCachedIdempotentResponse
} from "../http/apiRouteHelpers.ts"
import {
  buildPresignedBlobUploadDescriptor, dispatchEffuseSyncRpc, SyncRpcHttpError,
  verifySyncBlobTicket
} from "./effuseSyncRpcDispatch.ts"
import {
  declareRoute, EFFUSE_SYNC_RPC_ROUTE_AUTH_SPECS, EFFUSE_SYNC_RPC_ROUTE_SPECS
} from "./routeAuth.ts"

export { EFFUSE_SYNC_RPC_ROUTE_SPECS }

const syncJson = (body: unknown, status = 200) =>
  HttpServerResponse.json(body, {
    status,
    headers: { "cache-control": "no-store" }
  }).pipe(
    Effect.orElseSucceed(() =>
      HttpServerResponse.text(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
      })
    )
  )

const syncError = (status: number, errorMessage: string, errorData?: unknown) =>
  Effect.succeed(
    HttpServerResponse.text(
      JSON.stringify({
        status: "error",
        errorMessage,
        ...(errorData !== undefined ? { errorData } : {})
      }),
      {
        status,
        headers: {
          "content-type":
            status === 401
              ? "application/problem+json; charset=utf-8"
              : "application/json; charset=utf-8",
          "cache-control": "no-store"
        }
      }
    )
  )

const extractActingAsSubject = (raw: unknown): string | undefined => {
  if (typeof raw === "string" && raw.trim().length > 0) return raw.trim()
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>
    const candidate = rec["subject"] ?? rec["accountId"] ?? rec["id"]
    if (typeof candidate === "string" && candidate.trim().length > 0) return candidate.trim()
  }
  return undefined
}

const parseBlobTicketQuery = (req: HttpServerRequest.HttpServerRequest) => {
  try {
    const u = new URL(req.url, "http://localhost")
    return {
      acct: (u.searchParams.get("acct") ?? "").trim(),
      expiresMs: Number(u.searchParams.get("expires") ?? "0"),
      sig: (u.searchParams.get("sig") ?? "").trim()
    }
  } catch (err) {
    void err
    return { acct: "", expiresMs: 0, sig: "" }
  }
}

export const EffuseSyncRpcRoutes = HttpRouter.addAll(
  Effect.gen(function* () {
    const runtimeOpt = yield* Effect.serviceOption(EffuseWebSyncRuntimeService)
    const runtime = runtimeOpt._tag === "Some" ? runtimeOpt.value : createEffuseWebSyncRuntime()

    const handleRpc = (kind: "query" | "mutate") => (req: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function* () {
        const rawBody = yield* req.json.pipe(Effect.orElseSucceed(() => null))
        if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
          return yield* syncError(400, "Invalid JSON request body.", { code: "invalid_json" })
        }
        const body = rawBody as Record<string, unknown>
        const fnPath = typeof body["path"] === "string" ? body["path"].trim() : ""
        if (!fnPath || !fnPath.includes(":")) {
          return yield* syncError(400, "Missing or invalid sync RPC path (expected '<module>:<fn>').", {
            code: "invalid_path"
          })
        }
        const rawArgs = body["args"]
        const args: Record<string, unknown> =
          rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
            ? (rawArgs as Record<string, unknown>)
            : {}

        const actingAsSubject = extractActingAsSubject(body["actingAs"])
        const actor = yield* runtime.resolveCallerAuth({
          headers: req.headers,
          method: req.method,
          url: req.url,
          actingAsSubject
        })
        if (!actor) {
          return yield* syncError(401, "Authentication required.", {
            _tag: "UnauthenticatedError",
            code: "unauthenticated"
          })
        }

        const idemKey = kind === "mutate" ? readIdempotencyKey(req) : null
        const cacheKey = idemKey ? `effuse-sync:${actor.accountId}:${fnPath}:${idemKey}` : null
        if (cacheKey) {
          const cached = lookupCachedIdempotentResponse(cacheKey)
          if (cached) return yield* syncJson(cached.body, cached.status)
        }

        const booted = yield* runtime.ensureBooted.pipe(Effect.orDie)
        const origin = resolveRequestOrigin(req)
        return yield* dispatchEffuseSyncRpc({
          kind,
          path: fnPath,
          args,
          actor,
          booted,
          encryption: runtime.getEncryption(),
          requestOrigin: origin
        }).pipe(
          Effect.flatMap((value) => {
            const payload = { status: "success" as const, value: value === undefined ? null : value }
            if (cacheKey) storeCachedIdempotentResponse(cacheKey, 200, payload)
            return syncJson(payload, 200)
          }),
          Effect.catch((err: SyncRpcHttpError) => syncError(err.status, err.message, err.errorData))
        )
      })

    const handleGenerateUploadUrl = (req: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function* () {
        const rawBody = yield* req.json.pipe(Effect.orElseSucceed(() => ({})))
        const body =
          rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
            ? (rawBody as Record<string, unknown>)
            : {}
        const actor = yield* runtime.resolveCallerAuth({
          headers: req.headers,
          method: req.method,
          url: req.url,
          actingAsSubject: extractActingAsSubject(body["actingAs"])
        })
        if (!actor) {
          return yield* syncError(401, "Authentication required.", {
            _tag: "UnauthenticatedError",
            code: "unauthenticated"
          })
        }
        const nowMs = Math.round(yield* Clock.currentTimeMillis)
        const origin = resolveRequestOrigin(req)
        return yield* syncJson(
          buildPresignedBlobUploadDescriptor({ origin, accountId: actor.accountId, nowMs }),
          200
        )
      })

    const handleUploadBlob = (req: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function* () {
        const params = yield* HttpRouter.params
        const blobId = (params["blobId"] ?? "").trim()
        if (!blobId) return yield* syncError(400, "Missing blobId.")
        const nowMs = Math.round(yield* Clock.currentTimeMillis)
        const ticket = parseBlobTicketQuery(req)
        let resolvedAcct: string | null = null
        if (
          ticket.sig &&
          ticket.acct &&
          verifySyncBlobTicket({
            mode: "upload",
            blobId,
            accountId: ticket.acct,
            expiresMs: ticket.expiresMs,
            sig: ticket.sig,
            nowMs
          })
        ) {
          resolvedAcct = ticket.acct
        } else {
          const actor = yield* runtime.resolveCallerAuth({
            headers: req.headers,
            method: req.method,
            url: req.url
          })
          if (actor) resolvedAcct = actor.accountId
        }
        if (!resolvedAcct) return yield* syncError(401, "Authentication required for blob upload.")

        const rawBuf = yield* req.arrayBuffer.pipe(Effect.orElseSucceed(() => new ArrayBuffer(0)))
        const bytes = new Uint8Array(rawBuf)
        const contentType =
          typeof req.headers["content-type"] === "string" && req.headers["content-type"].trim()
            ? req.headers["content-type"].trim()
            : "application/octet-stream"
        const booted = yield* runtime.ensureBooted.pipe(Effect.orDie)
        const saved = yield* booted.blobRegistry
          .putBlob({ blobId, accountId: resolvedAcct, contentType, bytes, createdAtMs: nowMs })
          .pipe(Effect.orDie)
        return yield* syncJson(
          {
            storageId: saved.blobId,
            blobId: saved.blobId,
            byteLength: saved.byteLength,
            sha256: saved.sha256
          },
          200
        )
      })

    const handleDownloadBlob = (req: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function* () {
        const params = yield* HttpRouter.params
        const blobId = (params["blobId"] ?? "").trim()
        if (!blobId) return yield* syncError(400, "Missing blobId.")
        const nowMs = Math.round(yield* Clock.currentTimeMillis)
        const ticket = parseBlobTicketQuery(req)
        const ticketOk =
          Boolean(ticket.sig) &&
          Boolean(ticket.acct) &&
          verifySyncBlobTicket({
            mode: "download",
            blobId,
            accountId: ticket.acct,
            expiresMs: ticket.expiresMs,
            sig: ticket.sig,
            nowMs
          })
        const actor = ticketOk
          ? null
          : yield* runtime.resolveCallerAuth({ headers: req.headers, method: req.method, url: req.url })
        if (!ticketOk && !actor) {
          return yield* syncError(401, "Authentication required for blob download.")
        }

        const booted = yield* runtime.ensureBooted.pipe(Effect.orDie)
        return yield* booted.blobRegistry.getBlobBytes(blobId).pipe(
          Effect.flatMap(({ metadata, bytes }) => {
            const callerAcct = ticketOk ? ticket.acct : actor!.accountId
            const isAdmin = actor?.isInternalAdmin === true
            if (metadata.accountId && metadata.accountId !== callerAcct && !isAdmin) {
              return syncError(403, "Forbidden blob access.")
            }
            return Effect.succeed(
              HttpServerResponse.uint8Array(bytes, {
                status: 200,
                headers: {
                  "content-type": metadata.contentType,
                  "content-length": String(bytes.byteLength),
                  "cache-control": "private, max-age=300"
                }
              })
            )
          }),
          Effect.catch((err) =>
            err instanceof BlobRegistryError && (err.code === "not_found" || err.code === "expired")
              ? syncError(404, err.message)
              : syncError(500, String(err))
          )
        )
      })

    return [
      declareRoute(EFFUSE_SYNC_RPC_ROUTE_AUTH_SPECS.query, handleRpc("query")),
      declareRoute(EFFUSE_SYNC_RPC_ROUTE_AUTH_SPECS.mutate, handleRpc("mutate")),
      declareRoute(EFFUSE_SYNC_RPC_ROUTE_AUTH_SPECS.mutationAlias, handleRpc("mutate")),
      declareRoute(EFFUSE_SYNC_RPC_ROUTE_AUTH_SPECS.generateUploadUrl, handleGenerateUploadUrl),
      declareRoute(EFFUSE_SYNC_RPC_ROUTE_AUTH_SPECS.putBlobUpload, handleUploadBlob),
      declareRoute(EFFUSE_SYNC_RPC_ROUTE_AUTH_SPECS.postBlobUpload, handleUploadBlob),
      declareRoute(EFFUSE_SYNC_RPC_ROUTE_AUTH_SPECS.getBlob, handleDownloadBlob)
    ]
  })
)
