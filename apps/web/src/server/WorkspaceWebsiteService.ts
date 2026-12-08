import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import path from "node:path"
import { Context, Effect, Layer } from "effect"
import { admitCasRevision, type ActionScopeKind } from "@openagentsinc/shared/action-catalog.ts"
import {
  admitWebsiteAccess,
  isValidWebsiteRoutePrefix,
  isValidWebsiteSlug,
  isWebsitePayloadWithinBounds,
  isWebsitePublicNoindexRequired,
  lintPublicWebsitePayload,
  matchWebsiteRouteByPrefix,
  type WebsiteAccessMode,
  type WebsiteRouteTargetKind
} from "@openagentsinc/shared/workspace-websites.ts"
import {
  type ActionCallerContext,
  ActionInvokeError,
  ActionInvokeService,
  type ActionInvokeServiceApi,
  callerFromAuthPrincipal,
  type RegisteredActionHandlerSpec
} from "./ActionInvokeService.ts"
import { PersistedMap, type SubstratePersistenceAdapter } from "./substrateSqliteStore.ts"
import { WorkspaceMachineService, type WorkspaceMachineServiceApi } from "./WorkspaceMachineService.ts"

export interface WorkspaceWebsiteRouteRecord {
  readonly route_id: string
  readonly path_prefix: string
  readonly access_mode: WebsiteAccessMode
  readonly allow_indexing: boolean
  readonly target_kind: WebsiteRouteTargetKind
  readonly content_type: string
  readonly function_id: string | null
  readonly machine_ref: string | null
  readonly machine_path: string | null
  readonly byte_length: number
  readonly updated_at_ms: number
}

export interface WorkspaceWebsiteRecord {
  readonly website_id: string
  readonly scope: ActionScopeKind
  readonly scope_id: string
  readonly slug: string
  readonly title: string
  readonly custom_domain: string | null
  readonly published: boolean
  readonly published_revision: number | null
  readonly revision: number
  readonly serve_path: string
  readonly routes: ReadonlyArray<WorkspaceWebsiteRouteRecord>
  readonly created_at_ms: number
  readonly updated_at_ms: number
}

interface StoredWebsiteRouteDoc {
  readonly routeId: string
  readonly pathPrefix: string
  readonly accessMode: WebsiteAccessMode
  readonly accessCodeSha256: string | null
  readonly allowIndexing: boolean
  readonly targetKind: WebsiteRouteTargetKind
  readonly contentType: string
  readonly staticBodyBase64: string | null
  readonly byteLength: number
  readonly functionId: string | null
  readonly machineRef: string | null
  readonly machinePath: string | null
  readonly updatedAtMs: number
}

interface StoredWebsiteDoc {
  readonly websiteId: string
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly ownerAccountId: string
  readonly slug: string
  title: string
  customDomain: string | null
  published: boolean
  publishedRevision: number | null
  revision: number
  routes: Array<StoredWebsiteRouteDoc>
  readonly createdAtMs: number
  updatedAtMs: number
}

export interface WebsiteHttpServeInput {
  readonly siteSlug: string
  readonly subpath: string
  readonly method: string
  readonly query: Readonly<Record<string, string>>
  readonly headers: Readonly<Record<string, string | undefined>>
  readonly caller: ActionCallerContext | null
}

export interface WebsiteHttpServeResponse {
  readonly status: number
  readonly contentType: string
  readonly headers: Readonly<Record<string, string>>
  readonly body: Uint8Array
}

export interface WorkspaceWebsiteServiceApi {
  readonly serveWebsiteRequest: (
    req: WebsiteHttpServeInput
  ) => Effect.Effect<WebsiteHttpServeResponse>
}

const objSchema = (required: ReadonlyArray<string> = []): Record<string, unknown> => ({
  type: "object",
  additionalProperties: true,
  ...(required.length > 0 ? { required } : {})
})

const sha256Hex = (input: string): string =>
  createHash("sha256").update(input, "utf8").digest("hex")

const inferContentTypeFromPath = (relPath: string): string => {
  const ext = path.extname(relPath).toLowerCase()
  if (ext === ".html" || ext === ".htm") return "text/html; charset=utf-8"
  if (ext === ".json") return "application/json; charset=utf-8"
  if (ext === ".svg") return "image/svg+xml"
  if (ext === ".css") return "text/css; charset=utf-8"
  if (ext === ".js" || ext === ".mjs") return "text/javascript; charset=utf-8"
  if (ext === ".md") return "text/markdown; charset=utf-8"
  if (ext === ".txt") return "text/plain; charset=utf-8"
  return "application/octet-stream"
}

const isTextualContentType = (ct: string): boolean => {
  const lower = ct.toLowerCase()
  return (
    lower.startsWith("text/") ||
    lower.includes("json") ||
    lower.includes("svg") ||
    lower.includes("xml") ||
    lower.includes("javascript")
  )
}

const verifyAccessCodeDigest = (expectedHex: string | null, candidate: string | undefined): boolean => {
  if (!expectedHex || !candidate || candidate.trim().length === 0) return false
  const gotHex = sha256Hex(candidate.trim())
  const a = Buffer.from(expectedHex, "utf8")
  const b = Buffer.from(gotHex, "utf8")
  return a.length === b.length && timingSafeEqual(a, b)
}

export const makeWorkspaceWebsiteServiceImpl = (deps: {
  readonly actionInvoke: ActionInvokeServiceApi
  readonly machineService?: WorkspaceMachineServiceApi | undefined
  readonly persistence?: SubstratePersistenceAdapter | undefined
}): WorkspaceWebsiteServiceApi => {
  const { actionInvoke, machineService, persistence } = deps
  const store = persistence ?? actionInvoke.persistence
  const websites = new PersistedMap<StoredWebsiteDoc>(store, "workspace_website.websites")

  const persistWebsite = (doc: StoredWebsiteDoc): void => {
    websites.set(`${doc.scope}:${doc.scopeId}:${doc.websiteId}`, doc)
  }

  const findWebsiteInScope = (
    scope: ActionScopeKind,
    scopeId: string,
    slugOrId: string
  ): StoredWebsiteDoc | undefined => {
    const clean = slugOrId.trim()
    if (!clean) return undefined
    const direct = websites.get(`${scope}:${scopeId}:${clean}`)
    if (direct) return direct
    for (const doc of websites.values()) {
      if (doc.scope === scope && doc.scopeId === scopeId && doc.slug === clean) {
        return doc
      }
    }
    return undefined
  }

  const findWebsiteBySlugGlobal = (slug: string): StoredWebsiteDoc | undefined => {
    const clean = slug.trim()
    for (const doc of websites.values()) {
      if (doc.slug === clean || doc.websiteId === clean) return doc
    }
    return undefined
  }

  const toPublicRoute = (r: StoredWebsiteRouteDoc): WorkspaceWebsiteRouteRecord => ({
    route_id: r.routeId,
    path_prefix: r.pathPrefix,
    access_mode: r.accessMode,
    allow_indexing: r.allowIndexing,
    target_kind: r.targetKind,
    content_type: r.contentType,
    function_id: r.functionId,
    machine_ref: r.machineRef,
    machine_path: r.machinePath,
    byte_length: r.byteLength,
    updated_at_ms: r.updatedAtMs
  })

  const toPublicWebsite = (doc: StoredWebsiteDoc): WorkspaceWebsiteRecord => ({
    website_id: doc.websiteId,
    scope: doc.scope,
    scope_id: doc.scopeId,
    slug: doc.slug,
    title: doc.title,
    custom_domain: doc.customDomain,
    published: doc.published,
    published_revision: doc.publishedRevision,
    revision: doc.revision,
    serve_path: `/sites/${doc.slug}`,
    routes: doc.routes.map(toPublicRoute),
    created_at_ms: doc.createdAtMs,
    updated_at_ms: doc.updatedAtMs
  })

  const specs: ReadonlyArray<RegisteredActionHandlerSpec> = [
    {
      name: "openagents.website.lint_public_payload",
      version: 1,
      description: "Run the `#authority` public website secret & internal-ID leak scanner over candidate content.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(["content"]),
      invoke: ({ input }) =>
        Effect.sync(() => {
          const text = typeof input["content"] === "string" ? input["content"] : ""
          return lintPublicWebsitePayload(text)
        })
    },
    {
      name: "openagents.website.create",
      version: 1,
      description: "Create a multi-route workspace website served under `/sites/<slug>`.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["slug"]),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.sync(() => {
          const slug = typeof input["slug"] === "string" ? input["slug"].trim() : ""
          if (!isValidWebsiteSlug(slug)) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "Website slug must match ^[a-z][a-z0-9-]{0,46}[a-z0-9]$."
            })
          }
          if (findWebsiteBySlugGlobal(slug)) {
            throw new ActionInvokeError({
              status: 409,
              code: "conflict",
              message: `Website slug '${slug}' is already in use.`
            })
          }
          const customDomain =
            typeof input["custom_domain"] === "string" && input["custom_domain"].trim()
              ? input["custom_domain"].trim().toLowerCase()
              : null
          if (
            customDomain !== null &&
            !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(
              customDomain
            )
          ) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "Invalid custom_domain hostname."
            })
          }
          const nowMs = Date.now()
          const websiteId = `site_${randomBytes(8).toString("hex")}`
          const doc: StoredWebsiteDoc = {
            websiteId,
            scope,
            scopeId,
            ownerAccountId: caller.accountId,
            slug,
            title:
              typeof input["title"] === "string" && input["title"].trim()
                ? input["title"].trim().slice(0, 120)
                : slug,
            customDomain,
            published: input["publish"] !== false,
            publishedRevision: input["publish"] !== false ? 1 : null,
            revision: 1,
            routes: [],
            createdAtMs: nowMs,
            updatedAtMs: nowMs
          }
          persistWebsite(doc)
          actionInvoke.registerWorkspaceResourceForListing({
            id: websiteId,
            resourceType: "website",
            scope,
            scopeId,
            displayName: doc.title,
            visibility: input["visibility"] === "protected" ? "protected" : "workspace",
            ownerAccountId: caller.accountId,
            configuration: { slug, serve_path: `/sites/${slug}` },
            createdAtMs: nowMs
          })
          return { website: toPublicWebsite(doc) }
        })
    },
    {
      name: "openagents.website.list",
      version: 1,
      description: "List multi-route websites in the workspace scope.",
      effect: "view",
      idempotency: "no_side_effects",
      inputSchema: objSchema(),
      invoke: ({ scope, scopeId }) =>
        Effect.sync(() => {
          const items = Array.from(websites.values())
            .filter((w) => w.scope === scope && w.scopeId === scopeId)
            .sort((a, b) => a.createdAtMs - b.createdAtMs)
            .map(toPublicWebsite)
          return { websites: items, count: items.length }
        })
    },
    {
      name: "openagents.website.get",
      version: 1,
      description: "Inspect a workspace website and its mounted route table.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(["website"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const ref = typeof input["website"] === "string" ? input["website"].trim() : ""
          const doc = findWebsiteInScope(scope, scopeId, ref)
          if (!doc) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Website '${ref}' not found.`
            })
          }
          return { website: toPublicWebsite(doc) }
        })
    },
    {
      name: "openagents.website.upsert_route",
      version: 1,
      description:
        "Mount or update a website path prefix (`/`, `/ext`, `/api/...`) targeting static content, a serverless Function, or a Machine file under `authenticated | access_code | public` access.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["website", "path_prefix", "target_kind"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const ref = typeof input["website"] === "string" ? input["website"].trim() : ""
          const doc = findWebsiteInScope(scope, scopeId, ref)
          if (!doc) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Website '${ref}' not found.`
            })
          }
          const pathPrefix =
            typeof input["path_prefix"] === "string" ? input["path_prefix"].trim() : ""
          if (!isValidWebsiteRoutePrefix(pathPrefix)) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message:
                "Invalid path_prefix (must start with '/', length 1..128, no trailing '/', '..', '?', or whitespace)."
            })
          }
          const accessMode = (
            typeof input["access_mode"] === "string" ? input["access_mode"].trim() : "authenticated"
          ) as WebsiteAccessMode
          if (
            accessMode !== "authenticated" &&
            accessMode !== "access_code" &&
            accessMode !== "public"
          ) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "access_mode must be 'authenticated', 'access_code', or 'public'."
            })
          }
          const rawAccessCode =
            typeof input["access_code"] === "string" ? input["access_code"].trim() : ""
          if (accessMode === "access_code" && rawAccessCode.length < 6) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "access_code routes require an access_code of at least 6 characters."
            })
          }

          const targetKind = (
            typeof input["target_kind"] === "string" ? input["target_kind"].trim() : ""
          ) as WebsiteRouteTargetKind
          if (
            targetKind !== "static" &&
            targetKind !== "function" &&
            targetKind !== "machine_file"
          ) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "target_kind must be 'static', 'function', or 'machine_file'."
            })
          }

          let staticBuf: Buffer | null = null
          let contentType =
            typeof input["content_type"] === "string" && input["content_type"].trim()
              ? input["content_type"].trim()
              : "text/html; charset=utf-8"
          let functionId: string | null = null
          let machineRef: string | null = null
          let machinePath: string | null = null

          if (targetKind === "static") {
            staticBuf =
              typeof input["content_base64"] === "string"
                ? Buffer.from(input["content_base64"], "base64")
                : Buffer.from(typeof input["body"] === "string" ? input["body"] : "", "utf8")
            if (accessMode === "public" && isTextualContentType(contentType)) {
              const scan = lintPublicWebsitePayload(staticBuf.toString("utf8"))
              if (!scan.clean) {
                throw new ActionInvokeError({
                  status: 422,
                  code: "public_leak_detected",
                  message:
                    "Public route rejected by #authority leak scanner: remove secrets and internal workspace IDs before publishing publicly.",
                  reason: scan.findings.map((f) => f.rule).join(",")
                })
              }
            }
          } else if (targetKind === "function") {
            functionId =
              typeof input["function_id"] === "string" ? input["function_id"].trim() : ""
            if (!functionId) {
              throw new ActionInvokeError({
                status: 400,
                code: "invalid_input",
                message: "target_kind 'function' requires function_id."
              })
            }
            if (!input["content_type"]) contentType = "application/json; charset=utf-8"
          } else {
            machineRef = typeof input["machine"] === "string" ? input["machine"].trim() : ""
            machinePath =
              typeof input["machine_path"] === "string" ? input["machine_path"].trim() : ""
            if (!machineRef || !machinePath) {
              throw new ActionInvokeError({
                status: 400,
                code: "invalid_input",
                message: "target_kind 'machine_file' requires machine and machine_path."
              })
            }
            if (!input["content_type"]) {
              contentType = inferContentTypeFromPath(machinePath)
            }
          }

          const existingIdx = doc.routes.findIndex((r) => r.pathPrefix === pathPrefix)
          const nextCount = existingIdx >= 0 ? doc.routes.length : doc.routes.length + 1
          const payloadBytes = staticBuf ? staticBuf.byteLength : 0
          if (!isWebsitePayloadWithinBounds(payloadBytes, nextCount)) {
            throw new ActionInvokeError({
              status: 413,
              code: "invalid_input",
              message: "Route payload exceeds 2 MiB inline limit or 64 routes per website."
            })
          }

          const nowMs = Date.now()
          const routeDoc: StoredWebsiteRouteDoc = {
            routeId:
              existingIdx >= 0
                ? doc.routes[existingIdx]!.routeId
                : `wroute_${randomBytes(6).toString("hex")}`,
            pathPrefix,
            accessMode,
            accessCodeSha256: accessMode === "access_code" ? sha256Hex(rawAccessCode) : null,
            allowIndexing: accessMode === "public" && input["allow_indexing"] === true,
            targetKind,
            contentType,
            staticBodyBase64: staticBuf ? staticBuf.toString("base64") : null,
            byteLength: payloadBytes,
            functionId,
            machineRef,
            machinePath,
            updatedAtMs: nowMs
          }

          if (existingIdx >= 0) doc.routes[existingIdx] = routeDoc
          else doc.routes.push(routeDoc)
          doc.routes.sort((a, b) => b.pathPrefix.length - a.pathPrefix.length)
          doc.revision += 1
          if (doc.published) doc.publishedRevision = doc.revision
          doc.updatedAtMs = nowMs
          persistWebsite(doc)

          return {
            website: toPublicWebsite(doc),
            route: toPublicRoute(routeDoc)
          }
        })
    },
    {
      name: "openagents.website.delete_route",
      version: 1,
      description: "Remove a mounted path prefix from a workspace website.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["website", "path_prefix"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const ref = typeof input["website"] === "string" ? input["website"].trim() : ""
          const doc = findWebsiteInScope(scope, scopeId, ref)
          if (!doc) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Website '${ref}' not found.`
            })
          }
          const pathPrefix =
            typeof input["path_prefix"] === "string" ? input["path_prefix"].trim() : ""
          const before = doc.routes.length
          doc.routes = doc.routes.filter((r) => r.pathPrefix !== pathPrefix)
          if (doc.routes.length === before) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Route '${pathPrefix}' not found on website '${doc.slug}'.`
            })
          }
          doc.revision += 1
          doc.updatedAtMs = Date.now()
          persistWebsite(doc)
          return { website: toPublicWebsite(doc) }
        })
    },
    {
      name: "openagents.website.publish",
      version: 1,
      description: "Publish or unpublish a workspace website.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["website"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const ref = typeof input["website"] === "string" ? input["website"].trim() : ""
          const doc = findWebsiteInScope(scope, scopeId, ref)
          if (!doc) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Website '${ref}' not found.`
            })
          }
          const pub = input["published"] !== false
          doc.published = pub
          doc.revision += 1
          if (pub) doc.publishedRevision = doc.revision
          doc.updatedAtMs = Date.now()
          persistWebsite(doc)
          return { website: toPublicWebsite(doc) }
        })
    },
    {
      name: "openagents.website.delete",
      version: 1,
      description: "Delete a workspace website with CAS `expected_revision`.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["website", "expected_revision"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const ref = typeof input["website"] === "string" ? input["website"].trim() : ""
          const doc = findWebsiteInScope(scope, scopeId, ref)
          if (!doc) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Website '${ref}' not found.`
            })
          }
          const cas = admitCasRevision(
            true,
            typeof input["expected_revision"] === "number" ? input["expected_revision"] : undefined,
            doc.revision
          )
          if (cas !== "ok") {
            throw new ActionInvokeError({
              status: cas === "missing" ? 400 : 409,
              code: cas === "missing" ? "invalid_input" : "conflict",
              message: `Website revision mismatch (current ${doc.revision}).`,
              currentRevision: doc.revision
            })
          }
          websites.delete(`${doc.scope}:${doc.scopeId}:${doc.websiteId}`)
          return { deleted: true, website_id: doc.websiteId }
        })
    }
  ]

  actionInvoke.registerActions(specs)

  const serveWebsiteRequest: WorkspaceWebsiteServiceApi["serveWebsiteRequest"] = (req) =>
    Effect.gen(function*() {
      const baseHeaders: Record<string, string> = {
        "x-content-type-options": "nosniff",
        "cache-control": "no-store"
      }
      const makeJson = (status: number, payload: unknown, extra: Record<string, string> = {}) => ({
        status,
        contentType: "application/json; charset=utf-8",
        headers: { ...baseHeaders, "x-robots-tag": "noindex, nofollow", ...extra },
        body: new Uint8Array(Buffer.from(JSON.stringify(payload), "utf8"))
      })

      const site = findWebsiteBySlugGlobal(req.siteSlug)
      if (!site || !site.published) {
        return makeJson(404, { error: "Website not found.", code: "website_not_found" })
      }

      const matched = matchWebsiteRouteByPrefix(
        site.routes.map((r) => ({ ...r, path_prefix: r.pathPrefix })),
        req.subpath
      )
      if (!matched) {
        return makeJson(404, { error: "Website route not found.", code: "route_not_found" })
      }
      const route = matched.route

      const hasWorkspaceAuth =
        req.caller !== null &&
        (!req.caller.pinnedScope ||
          (req.caller.pinnedScope.scope === site.scope &&
            req.caller.pinnedScope.scopeId === site.scopeId)) &&
        (site.scope !== "account" || req.caller.accountId === site.scopeId)

      const providedCode =
        req.headers["x-oa-access-code"] ?? req.query["access_code"] ?? undefined
      const accessCodeValid = verifyAccessCodeDigest(route.accessCodeSha256, providedCode)

      // Pre-check auth/code gates BEFORE invoking compute for non-public routes!
      if (route.accessMode !== "public") {
        const preAuthDecision = admitWebsiteAccess({
          accessMode: route.accessMode,
          hasWorkspaceAuth,
          accessCodeValid,
          leakScanClean: true
        })
        if (preAuthDecision === "deny_auth") {
          return makeJson(401, {
            error: "Workspace authentication required for this route.",
            code: "authentication_required"
          })
        }
        if (preAuthDecision === "deny_code") {
          return makeJson(401, {
            error: "Valid access code required for this route.",
            code: "access_code_required"
          })
        }
      }

      let outContentType = route.contentType
      let outBytes: Buffer

      if (route.targetKind === "static") {
        outBytes = Buffer.from(route.staticBodyBase64 ?? "", "base64")
      } else if (route.targetKind === "machine_file") {
        if (!machineService) {
          return makeJson(503, { error: "Machine file service unavailable.", code: "unavailable" })
        }
        const relTarget =
          matched.remainderPath && route.machinePath?.endsWith("/")
            ? `${route.machinePath}${matched.remainderPath}`
            : (route.machinePath ?? "")
        const readRes = machineService.readMachineFileForWebsite({
          scope: site.scope,
          scopeId: site.scopeId,
          machineSlugOrId: route.machineRef ?? "",
          relativePath: relTarget
        })
        if (!readRes.ok) {
          return makeJson(readRes.status, {
            error: readRes.message,
            code: "machine_file_not_found"
          })
        }
        outBytes = readRes.bytes
        if (!route.contentType || route.contentType === "application/octet-stream") {
          outContentType = inferContentTypeFromPath(relTarget)
        }
      } else {
        const ownerCaller = callerFromAuthPrincipal(
          {
            accountId: site.ownerAccountId,
            kind: "person",
            authMethod: "session_cookie",
            label: `website:${site.websiteId}`
          },
          "http://127.0.0.1"
        )
        const fnRes = yield* actionInvoke
          .invoke({
            caller: ownerCaller,
            request: {
              action: "openagents.function.invoke",
              scope: site.scope,
              scope_id: site.scopeId,
              input: {
                function_id: route.functionId,
                mode: "sync",
                input: {
                  method: req.method,
                  path: req.subpath,
                  remainder_path: matched.remainderPath,
                  query: req.query
                }
              },
              options: { version: 1 }
            }
          })
          .pipe(
            Effect.map((env) => ({ ok: true as const, result: env.result as Record<string, any> })),
            Effect.catch((err) =>
              Effect.succeed({
                ok: false as const,
                status: err.status,
                message: err.message
              })
            )
          )
        if (!fnRes.ok) {
          return makeJson(fnRes.status, {
            error: fnRes.message,
            code: "website_function_failed"
          })
        }
        const fnOut = fnRes.result?.run?.output
        if (
          fnOut &&
          typeof fnOut === "object" &&
          !Array.isArray(fnOut) &&
          typeof (fnOut as Record<string, unknown>)["body"] === "string"
        ) {
          const custom = fnOut as Record<string, unknown>
          if (typeof custom["content_type"] === "string" && custom["content_type"].trim()) {
            outContentType = custom["content_type"].trim()
          }
          outBytes = Buffer.from(String(custom["body"]), "utf8")
        } else {
          outContentType = "application/json; charset=utf-8"
          outBytes = Buffer.from(JSON.stringify(fnOut ?? null), "utf8")
        }
      }

      // Unbypassable #authority leak scan on EVERY public text/HTML/JSON/SVG response!
      let leakScanClean = true
      let leakFindings: ReadonlyArray<unknown> = []
      if (route.accessMode === "public" && isTextualContentType(outContentType)) {
        const scan = lintPublicWebsitePayload(outBytes.toString("utf8"))
        leakScanClean = scan.clean
        leakFindings = scan.findings
      }

      const finalDecision = admitWebsiteAccess({
        accessMode: route.accessMode,
        hasWorkspaceAuth,
        accessCodeValid,
        leakScanClean
      })
      if (finalDecision === "block_leak") {
        return makeJson(422, {
          error: "Public route response blocked by #authority leak scanner.",
          code: "public_leak_detected",
          findings: leakFindings
        })
      }
      if (finalDecision !== "allow") {
        return makeJson(403, { error: "Access denied.", code: "forbidden" })
      }

      const respHeaders: Record<string, string> = {
        ...baseHeaders,
        "content-security-policy": "default-src 'self' 'unsafe-inline' data:; frame-ancestors 'self'"
      }
      if (isWebsitePublicNoindexRequired(route.accessMode, route.allowIndexing)) {
        respHeaders["x-robots-tag"] = "noindex, nofollow"
      }

      return {
        status: 200,
        contentType: outContentType,
        headers: respHeaders,
        body: new Uint8Array(outBytes)
      }
    })

  return { serveWebsiteRequest }
}

export class WorkspaceWebsiteService extends Context.Service<
  WorkspaceWebsiteService,
  WorkspaceWebsiteServiceApi
>()("openagents/server/WorkspaceWebsiteService") {
  static readonly makeMemory = makeWorkspaceWebsiteServiceImpl

  static readonly layerFromEnv = Layer.effect(
    WorkspaceWebsiteService,
    Effect.gen(function*() {
      const actionInvoke = yield* ActionInvokeService
      const machineOpt = yield* Effect.serviceOption(WorkspaceMachineService)
      return makeWorkspaceWebsiteServiceImpl({
        actionInvoke,
        machineService: machineOpt._tag === "Some" ? machineOpt.value : undefined
      })
    })
  )
}
