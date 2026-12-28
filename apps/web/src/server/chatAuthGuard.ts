import { randomUUID } from "node:crypto"
import { Effect } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { isAdminEmail, isAdminUiPath } from "@openagentsinc/shared/admin.ts"
import { AGENT_PLAYBOOKS } from "./AgentOnboardingDocs.ts"
import { Auth, resolvePrincipalSessionId } from "./Auth.ts"
import {
  isApiConsoleApiPath,
  isApiConsoleLegalPath,
  isApiConsolePagePath,
  isApiConsolePublicEnabled,
  isPrereleaseApiPath,
  isPrereleaseApprovedPrincipal,
  isPrereleaseBypassPath,
  isPrereleaseModeEnabled,
  isSimpleDec14LaunchEnabled,
  renderPrereleaseSplashHtml
} from "./prereleaseGate.ts"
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

const SIMPLE_DEC14_STATIC_EXT_RE =
  /\.(?:js|mjs|cjs|css|svg|png|jpe?g|webp|gif|avif|ico|woff2?|ttf|otf|map|txt|xml|webmanifest)$/i

export const isSimpleDec14AllowedPath = (pathname: string): boolean => {
  if (
    pathname === "/" ||
    pathname === "" ||
    pathname === "/login" ||
    pathname === "/login/" ||
    pathname === "/docs" ||
    pathname === "/docs.md" ||
    pathname.startsWith("/docs/") ||
    pathname === "/models" ||
    pathname.startsWith("/models/") ||
    pathname === "/status" ||
    pathname.startsWith("/status/") ||
    pathname === "/effuse/tps" ||
    pathname.startsWith("/effuse/tps/") ||
    pathname === "/declaude" ||
    pathname === "/declaude/" ||
    pathname === "/declaude.md" ||
    pathname === "/changelog" ||
    pathname === "/changelog.md" ||
    pathname.startsWith("/changelog/") ||
    pathname === "/openagents" ||
    pathname === "/openagents/" ||
    pathname.startsWith("/openagents/") ||
    pathname === "/p" ||
    pathname === "/p/" ||
    pathname.startsWith("/p/") ||
    pathname.startsWith("/s/") ||
    pathname === "/explorer" ||
    pathname === "/explorer/" ||
    pathname === "/explorer.md" ||
    pathname.startsWith("/explorer/") ||
    pathname === "/plugins" ||
    pathname === "/plugins/" ||
    pathname.startsWith("/plugins/") ||
    pathname === "/psionic-code" ||
    pathname === "/psionic-code/" ||
    pathname === "/psionic-code/minimal" ||
    pathname === "/psionic-code/minimal/" ||
    pathname === "/psionic-code/changelog" ||
    pathname === "/psionic-code/changelog.md" ||
    pathname === "/terms" ||
    pathname === "/terms.md" ||
    pathname === "/privacy" ||
    pathname === "/privacy.md" ||
    pathname === "/AGENTS.md" ||
    pathname === "/agents.md" ||
    pathname === "/skill.md" ||
    pathname === "/SKILL.md" ||
    pathname === "/auth.md" ||
    pathname === "/import.md" ||
    (pathname.startsWith("/agents/") && pathname.endsWith(".md")) ||
    pathname === "/llms.txt" ||
    pathname === "/llms-full.txt" ||
    pathname === "/index.md" ||
    pathname === "/ask" ||
    pathname === "/ask/" ||
    pathname === "/activate" ||
    pathname.startsWith("/activate/") ||
    pathname === "/claim" ||
    pathname.startsWith("/claim/") ||
    pathname === "/openapi.json" ||
    pathname === "/sitemap.xml" ||
    pathname === "/robots.txt" ||
    pathname === "/health" ||
    pathname === "/healthz" ||
    pathname.startsWith("/.well-known/") ||
    pathname === "/mcp" ||
    pathname.startsWith("/mcp/") ||
    pathname.startsWith("/update/") ||
    pathname.startsWith("/sites/") ||
    pathname.startsWith("/api/") ||
    pathname.startsWith("/v1/") ||
    pathname.startsWith("/assets/") ||
    pathname.startsWith("/@") ||
    pathname.startsWith("/src/") ||
    pathname.startsWith("/node_modules/") ||
    pathname.startsWith("/fonts/") ||
    pathname.startsWith("/images/") ||
    isAdminUiPath(pathname)
  ) {
    return true
  }
  return SIMPLE_DEC14_STATIC_EXT_RE.test(pathname)
}

export const isSimpleDec14SignedInOnlyPath = (pathname: string): boolean =>
  pathname === "/playground" ||
  pathname === "/playground/" ||
  pathname === "/chat" ||
  pathname === "/chat/" ||
  pathname.startsWith("/chat/")

export const isProtectedChatPagePath = (pathname: string): boolean =>
  pathname === "/console" ||
  pathname === "/console/" ||
  pathname === "/claim" ||
  pathname.startsWith("/claim/") ||
  pathname === "/activate" ||
  pathname.startsWith("/activate/") ||
  pathname === "/chat" ||
  pathname.startsWith("/chat/") ||
  pathname === "/c" ||
  pathname.startsWith("/c/") ||
  pathname === "/projects" ||
  pathname.startsWith("/projects/") ||
  pathname === "/inbox" ||
  pathname.startsWith("/inbox/") ||
  pathname === "/teams" ||
  pathname.startsWith("/teams/") ||
  pathname === "/environments" ||
  pathname.startsWith("/environments/") ||
  pathname === "/settings" ||
  pathname.startsWith("/settings/")

const isRetiredStandaloneRedirectPath = (pathname: string): boolean =>
  pathname === "/projects" ||
  pathname.startsWith("/projects/") ||
  pathname === "/inbox" ||
  pathname.startsWith("/inbox/") ||
  pathname === "/teams" ||
  pathname.startsWith("/teams/") ||
  pathname === "/environments" ||
  pathname.startsWith("/environments/")

/**
 * Global HTTP middleware guarding `/`, `/chat`, `/chat/:id`, `/c/:id`, and admin-only `/ui*` routes.
 * 1. When `Auth` runs in `required` mode, `/ui` and `/ui/*` are only registered for
 *    the admin email (`chris@openagents.com`); any other request receives `404 Not Found`.
 * 2. Signed-in requests to `/` stay on `/` and render the user's Home Dashboard in the SPA
 *    (unauthenticated visitors on `/` see the public marketing landing page).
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
export const makeChatAuthGuard = (options?: {
  readonly prereleaseDefault?: boolean | undefined
  readonly apiConsoleDefault?: boolean | undefined
  readonly simpleDec14LaunchDefault?: boolean | undefined
}) =>
  HttpRouter.use((router) =>
  Effect.gen(function*() {
    const auth = yield* Auth
    const storeOpt = yield* Effect.serviceOption(SessionEventStore)
    const syncTokensOpt = yield* Effect.serviceOption(SyncTokenService)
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
        if (
          isPrereleaseModeEnabled(process.env, options?.prereleaseDefault === true) &&
          !isPrereleaseBypassPath(url.pathname)
        ) {
          const apiConsolePublic = isApiConsolePublicEnabled(
            process.env,
            options?.apiConsoleDefault === true
          )
          const principal = yield* resolveActivePrincipal(req.headers, req.method)
          const isApproved = isPrereleaseApprovedPrincipal(principal, process.env)
          if (!isApproved) {
            if (apiConsolePublic) {
              // Keep `/` as the countdown homepage for both unauthenticated and non-admin visitors.
              if (
                (req.method === "GET" || req.method === "HEAD") &&
                (url.pathname === "/" || url.pathname === "")
              ) {
                return HttpServerResponse.text(renderPrereleaseSplashHtml(), {
                  status: 200,
                  contentType: "text/html; charset=utf-8",
                  headers: {
                    "cache-control": "no-store",
                    "x-robots-tag": "noindex, nofollow",
                    vary: "Cookie"
                  }
                })
              }

              // Allow legal pages linked from `/login` without auth.
              if (
                (req.method === "GET" || req.method === "HEAD") &&
                isApiConsoleLegalPath(url.pathname)
              ) {
                return yield* httpEffect
              }

              // Route workspace invitation email links (`/teams?tab=invitations&invite=...`)
              // cleanly into the API Console Workspaces panel.
              if (
                (req.method === "GET" || req.method === "HEAD") &&
                (url.pathname === "/teams" || url.pathname === "/teams/") &&
                (url.searchParams.has("invite") || url.searchParams.get("tab") === "invitations")
              ) {
                return HttpServerResponse.empty({
                  status: 302,
                  headers: {
                    location: `/settings/workspaces${url.search}`,
                    "cache-control": "no-store"
                  }
                })
              }

              // API Console UI pages: require authentication (redirect to /login?next=...) and allow any signed-in user.
              if (
                (req.method === "GET" || req.method === "HEAD") &&
                isApiConsolePagePath(url.pathname)
              ) {
                if (principal === null) {
                  const next = `${url.pathname}${url.search}`
                  return HttpServerResponse.empty({
                    status: 302,
                    headers: {
                      location: `/login?next=${encodeURIComponent(next)}`,
                      "cache-control": "no-store"
                    }
                  })
                }
                return yield* httpEffect
              }

              // API Console & OpenAI/Anthropic inference endpoints: require authentication.
              if (isApiConsoleApiPath(url.pathname)) {
                if (req.method === "OPTIONS" || principal !== null) {
                  return yield* httpEffect
                }
                return HttpServerResponse.text(
                  JSON.stringify({
                    code: "unauthenticated",
                    error: "Authentication required."
                  }),
                  {
                    status: 401,
                    contentType: "application/json",
                    headers: { "cache-control": "no-store" }
                  }
                )
              }
            }

            if (isPrereleaseApiPath(url.pathname) || (req.method !== "GET" && req.method !== "HEAD")) {
              return HttpServerResponse.text(
                JSON.stringify({
                  code: "prerelease_restricted",
                  error: "OpenAgents is in private preview."
                }),
                {
                  status: 403,
                  contentType: "application/json",
                  headers: {
                    "cache-control": "no-store",
                    "x-robots-tag": "noindex, nofollow"
                  }
                }
              )
            }
            if (principal !== null && principal.authMethod !== "dev_local") {
              return HttpServerResponse.text(
                renderPrereleaseSplashHtml({
                  signedInEmail: principal.email ?? principal.label,
                  ...(apiConsolePublic ? { consoleHref: "/console" } : {})
                }),
                {
                  status: 403,
                  contentType: "text/html; charset=utf-8",
                  headers: {
                    "cache-control": "no-store",
                    "x-robots-tag": "noindex, nofollow",
                    vary: "Cookie"
                  }
                }
              )
            }
            if (url.pathname === "/" || url.pathname === "") {
              return HttpServerResponse.text(renderPrereleaseSplashHtml(), {
                status: 200,
                contentType: "text/html; charset=utf-8",
                headers: {
                  "cache-control": "no-store",
                  "x-robots-tag": "noindex, nofollow",
                  vary: "Cookie"
                }
              })
            }
            return HttpServerResponse.empty({
              status: 302,
              headers: {
                location: "/",
                "cache-control": "no-store",
                "x-robots-tag": "noindex, nofollow"
              }
            })
          }
        }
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
            url.pathname === "/p/zealots" ||
            url.pathname === "/p/zealots/" ||
            url.pathname === "/openagents/zealots" ||
            url.pathname === "/openagents/zealots/"
          ) {
            return HttpServerResponse.empty({
              status: 302,
              headers: {
                location: `/openagents/psionic-zealot${url.search}`,
                "cache-control": "public, max-age=60"
              }
            })
          }
          const simpleDec14 = isSimpleDec14LaunchEnabled(
            process.env,
            options?.simpleDec14LaunchDefault === true
          )
          if (simpleDec14 && isSimpleDec14SignedInOnlyPath(url.pathname)) {
            if (auth.mode === "required") {
              const principal = yield* resolveActivePrincipal(req.headers, "GET")
              if (principal === null) {
                return HttpServerResponse.empty({
                  status: 302,
                  headers: {
                    location: "/",
                    "cache-control": "no-store"
                  }
                })
              }
            }
          } else if (simpleDec14 && !isSimpleDec14AllowedPath(url.pathname)) {
            const keepSearch = url.pathname === "/console" || url.pathname === "/console/"
            return HttpServerResponse.empty({
              status: 302,
              headers: {
                location: keepSearch ? `/${url.search}` : "/",
                "cache-control": "no-store"
              }
            })
          }
          if (
            url.pathname === "/agents" ||
            (url.pathname.startsWith("/agents/") &&
              !AGENT_PLAYBOOKS.some((playbook) => playbook.path === url.pathname)) ||
            // The Attention page is gone. Asks show in their thread.
            url.pathname === "/attention" ||
            url.pathname.startsWith("/attention/") ||
            url.pathname === "/pull-requests" ||
            url.pathname.startsWith("/pull-requests/") ||
            url.pathname === "/issues" ||
            url.pathname.startsWith("/issues/")
          ) {
            return HttpServerResponse.empty({
              status: 302,
              headers: {
                location: "/chat",
                "cache-control": "no-store"
              }
            })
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

              if (isRetiredStandaloneRedirectPath(url.pathname)) {
                const targetId = yield* resolveCanonicalUuid(false)
                return HttpServerResponse.empty({
                  status: 302,
                  headers: {
                    location: `/chat/${encodeURIComponent(targetId)}`,
                    "cache-control": "no-store"
                  }
                })
              }

              if (!simpleDec14 && (url.pathname === "/chat" || url.pathname === "/chat/")) {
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
            } else if (isRetiredStandaloneRedirectPath(url.pathname)) {
              return HttpServerResponse.empty({
                status: 302,
                headers: {
                  location: "/chat",
                  "cache-control": "no-store"
                }
              })
            }
          }
        }
        return yield* httpEffect
      })
    )
  })
)

export const ChatAuthGuard = makeChatAuthGuard()
