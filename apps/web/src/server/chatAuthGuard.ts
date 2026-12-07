import { randomUUID } from "node:crypto"
import { Effect } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { isAdminEmail, isAdminUiPath } from "@openagentsinc/shared/admin.ts"
import {
  ENABLE_TEAMS_AND_PROJECTS_UI,
  ENABLE_WEB_EXTENDED_WORKSPACE_UI
} from "@openagentsinc/shared/workspace-flags.ts"
import { Auth, resolvePrincipalSessionId } from "./Auth.ts"
import { CreditLedgerService } from "./CreditLedgerService.ts"
import { SessionEventStore } from "./SessionEventStore.ts"
import { SyncTokenService } from "./SyncTokenService.ts"

export { isAdminEmail, isAdminUiPath }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const isUuid = (value: string): boolean => UUID_RE.test(value.trim())

const extractChatRouteSegment = (
  pathname: string
): { readonly prefix: "/chat" | "/c"; readonly rawId: string } | null => {
  if (pathname.startsWith("/chat/")) {
    const rest = pathname.slice("/chat/".length).replace(/\/+$/, "")
    if (rest.length > 0 && !rest.includes("/")) {
      return { prefix: "/chat", rawId: rest }
    }
  }
  if (pathname.startsWith("/c/")) {
    const rest = pathname.slice("/c/".length).replace(/\/+$/, "")
    if (rest.length > 0 && !rest.includes("/")) {
      return { prefix: "/c", rawId: rest }
    }
  }
  return null
}

const decodeSegmentSafe = (raw: string): string => {
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

export const isProtectedChatPagePath = (pathname: string): boolean =>
  pathname === "/claim" ||
  pathname.startsWith("/claim/") ||
  pathname === "/chat" ||
  pathname.startsWith("/chat/") ||
  pathname === "/c" ||
  pathname.startsWith("/c/") ||
  pathname === "/projects" ||
  pathname.startsWith("/projects/") ||
  pathname === "/pull-requests" ||
  pathname.startsWith("/pull-requests/") ||
  pathname === "/issues" ||
  pathname.startsWith("/issues/") ||
  pathname === "/teams" ||
  pathname.startsWith("/teams/") ||
  pathname === "/environments" ||
  pathname.startsWith("/environments/") ||
  pathname === "/settings" ||
  pathname.startsWith("/settings/")

/**
 * Global HTTP middleware guarding `/`, `/chat`, `/chat/:id`, `/c/:id`, and admin-only `/ui*` routes.
 * 1. When `Auth` runs in `required` mode, `/ui` and `/ui/*` are only registered for
 *    the admin email (`chris@openagents.com`); any other request receives `404 Not Found`.
 * 2. When a signed-in user (non-`dev_local`, non-revoked session) requests `GET` / `HEAD` `/`,
 *    redirects `302 Found` to `/chat` (`Cache-Control: no-store`) before SSR renders the landing page.
 * 3. When `Auth` runs in `required` mode, any unauthenticated `GET` / `HEAD`
 *    request to a chat page is redirected with `302 Found` straight to
 *    `/login?next=<encoded path>` before SSR renders any HTML.
 * 4. When an authenticated user visits bare `/chat` (without a thread UUID),
 *    redirects `302` to their most recent non-empty UUID `/chat/<uuid>` or a
 *    fresh UUID so accounts never collide on `"demo"` or legacy non-UUID IDs.
 * 5. When an authenticated user visits `/chat/:id` or `/c/:id` with a non-UUID
 *    ID (e.g. legacy `thr_*` / `cnv_*` / `demo`), redirects `302` to a canonical
 *    `/chat/<uuid>`; valid UUID `/c/<uuid>` links also redirect to `/chat/<uuid>`.
 */
export const ChatAuthGuard = HttpRouter.use((router) =>
  Effect.gen(function*() {
    const auth = yield* Auth
    const storeOpt = yield* Effect.serviceOption(SessionEventStore)
    const syncTokensOpt = yield* Effect.serviceOption(SyncTokenService)
    const creditLedgerOpt = yield* Effect.serviceOption(CreditLedgerService)
    const resolveActivePrincipal = (
      headers: HttpServerRequest.HttpServerRequest["headers"],
      method: string
    ) =>
      auth.resolveHeaders(headers, method).pipe(
        Effect.map((principal) => {
          if (
            principal.authMethod !== "dev_local" &&
            syncTokensOpt._tag === "Some" &&
            syncTokensOpt.value.isSessionRevoked(resolvePrincipalSessionId(principal))
          ) {
            return null
          }
          return principal
        }),
        Effect.orElseSucceed(() => null)
      )
    yield* router.addGlobalMiddleware((httpEffect) =>
      Effect.gen(function*() {
        const req = yield* HttpServerRequest.HttpServerRequest
        const url = new URL(req.url, "http://localhost")
        if (isAdminUiPath(url.pathname) && auth.mode === "required") {
          const principal = yield* resolveActivePrincipal(req.headers, req.method)
          if (principal === null || !isAdminEmail(principal.email)) {
            return HttpServerResponse.text("Not Found", {
              status: 404,
              headers: { "cache-control": "no-store" }
            })
          }
        }
        if (req.method === "GET" || req.method === "HEAD") {
          if (
            url.pathname === "/agents" ||
            url.pathname.startsWith("/agents/") ||
            // The Attention page is gone. Asks show in their thread.
            url.pathname === "/attention" ||
            url.pathname.startsWith("/attention/") ||
            url.pathname === "/models" ||
            url.pathname.startsWith("/models/")
          ) {
            return HttpServerResponse.empty({
              status: 302,
              headers: {
                location: "/chat",
                "cache-control": "no-store"
              }
            })
          }
          if (url.pathname === "/") {
            const principal = yield* resolveActivePrincipal(req.headers, "GET")
            if (principal !== null && principal.authMethod !== "dev_local") {
              return HttpServerResponse.empty({
                status: 302,
                headers: {
                  location: "/chat",
                  "cache-control": "no-store"
                }
              })
            }
          }
          if (isProtectedChatPagePath(url.pathname)) {
            const principal = yield* resolveActivePrincipal(req.headers, "GET")
            if (auth.mode === "required" && principal === null) {
              const hasCookie = auth.readCookie(req.headers, "oa_session") !== null
              if (hasCookie) {
                yield* Effect.logWarning(`chatAuthGuard rejected oa_session cookie on ${url.pathname}`)
              }
              const next = `${url.pathname}${url.search}`
              return HttpServerResponse.empty({
                status: 302,
                headers: {
                  location: `/login?next=${encodeURIComponent(next)}`,
                  "cache-control": "no-store"
                }
              })
            }

            if (auth.mode === "required" && principal !== null) {
              const resolveCanonicalUuid = (forceNew: boolean) =>
                Effect.gen(function*() {
                  if (storeOpt._tag === "Some" && !forceNew) {
                    const recent = yield* storeOpt.value
                      .listConversations(principal.accountId, { includeArchived: false, limit: 50 })
                      .pipe(Effect.orElseSucceed(() => []))
                    const nonEmptyUuid = recent.find(
                      (c) => isUuid(c.id) && c.lastEventId > 0
                    )
                    if (nonEmptyUuid) {
                      return nonEmptyUuid.id
                    }
                  }
                  return randomUUID()
                })

              const isParkedExtendedRoute =
                !ENABLE_WEB_EXTENDED_WORKSPACE_UI &&
                (url.pathname === "/pull-requests" ||
                  url.pathname.startsWith("/pull-requests/") ||
                  url.pathname === "/issues" ||
                  url.pathname.startsWith("/issues/"))
              const isParkedTeamsProjectsRoute =
                !ENABLE_TEAMS_AND_PROJECTS_UI &&
                !ENABLE_WEB_EXTENDED_WORKSPACE_UI &&
                (url.pathname === "/teams" ||
                  url.pathname.startsWith("/teams/") ||
                  url.pathname === "/projects" ||
                  url.pathname.startsWith("/projects/"))

              if (isParkedExtendedRoute || isParkedTeamsProjectsRoute) {
                const targetId = yield* resolveCanonicalUuid(false)
                return HttpServerResponse.empty({
                  status: 302,
                  headers: {
                    location: `/chat/${encodeURIComponent(targetId)}`,
                    "cache-control": "no-store"
                  }
                })
              }

              if (
                (url.pathname === "/claim" || url.pathname === "/claim/") &&
                url.searchParams.get("auto_claim") !== "1" &&
                creditLedgerOpt._tag === "Some"
              ) {
                const summary = yield* creditLedgerOpt.value
                  .getAccountSummary(principal.accountId)
                  .pipe(Effect.orElseSucceed(() => null))
                if (summary !== null && (summary.starterClaimed || summary.balanceUsdMicros > 0)) {
                  const targetId = yield* resolveCanonicalUuid(false)
                  return HttpServerResponse.empty({
                    status: 302,
                    headers: {
                      location: `/chat/${encodeURIComponent(targetId)}`,
                      "cache-control": "no-store"
                    }
                  })
                }
              }

              if (url.pathname === "/chat" || url.pathname === "/chat/") {
                const targetId = yield* resolveCanonicalUuid(url.searchParams.get("new") === "1")
                return HttpServerResponse.empty({
                  status: 302,
                  headers: {
                    location: `/chat/${encodeURIComponent(targetId)}`,
                    "cache-control": "no-store"
                  }
                })
              }

              const chatSeg = extractChatRouteSegment(url.pathname)
              if (chatSeg !== null) {
                const decodedId = decodeSegmentSafe(chatSeg.rawId).trim()
                if (!isUuid(decodedId)) {
                  const targetId = yield* resolveCanonicalUuid(false)
                  return HttpServerResponse.empty({
                    status: 302,
                    headers: {
                      location: `/chat/${encodeURIComponent(targetId)}`,
                      "cache-control": "no-store"
                    }
                  })
                }
                if (chatSeg.prefix === "/c") {
                  return HttpServerResponse.empty({
                    status: 302,
                    headers: {
                      location: `/chat/${encodeURIComponent(decodedId)}`,
                      "cache-control": "no-store"
                    }
                  })
                }
              }
            }
          }
        }
        return yield* httpEffect
      })
    )
  })
)
