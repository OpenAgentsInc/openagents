import { Effect, Layer } from "effect"
import { HttpRouter, HttpServerResponse } from "effect/http"
import { isAdminEmail } from "@openagentsinc/shared/admin.ts"
import { UpsertEnvironmentRequest } from "@openagentsinc/shared/environments.ts"
import { PrereleaseGateConfig, resolvePrereleaseSurfaceState } from "./prereleaseGate.ts"
import { resolveLaunchV1CreditGateState } from "./launchStarterCredits.ts"
import {
  ApiRouteSharedContext,
  ApiRouteSharedContextLive,
  decodeJsonBody,
  jsonResponse,
  mapAnyError,
  readSessionId
} from "./http/apiRouteHelpers.ts"
import { AuthWorkosRoutes } from "./routes/authWorkosRoutes.ts"
import { ConversationSyncRoutes } from "./routes/conversationSyncRoutes.ts"
import { DesktopHostRoutes } from "./routes/desktopHostRoutes.ts"
import { GithubAuthRoutes } from "./routes/githubAuthRoutes.ts"
import { MemoryChatInternalRoutes } from "./routes/memoryChatInternalRoutes.ts"
import { OperatorInboxRoutes } from "./routes/operatorInboxRoutes.ts"
import { OperatorRolesRoutes } from "./routes/operatorRolesRoutes.ts"
import { PreviewRoutes } from "./routes/previewRoutes.ts"
import { ProjectAutomationRoutes } from "./routes/projectAutomationRoutes.ts"
import { ProjectsRoutes } from "./routes/projectsRoutes.ts"
import { SessionControlRoutes } from "./routes/sessionControlRoutes.ts"
import { TeamDocsRoutes } from "./routes/teamDocsRoutes.ts"
import { TeamsRoutes } from "./routes/teamsRoutes.ts"
import { TraceRoutes } from "./routes/traceRoutes.ts"


const CoreApiRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const {
      auth,
      hub,
      envStore,
      workos,
      creditLedger,
      syncTokens,
      authenticate,
      resolveGitHubStatus
    } = yield* ApiRouteSharedContext
    const prereleaseCfgOpt = yield* Effect.serviceOption(PrereleaseGateConfig)
    const prereleaseCfg =
      prereleaseCfgOpt._tag === "Some"
        ? prereleaseCfgOpt.value
        : {
            prereleaseDefault: false,
            apiConsoleDefault: false,
            simpleDec14LaunchDefault: false
          }

    return [
      HttpRouter.route(
        "GET",
        "/api/health",
        (req) =>
          Effect.gen(function*() {
            const data = yield* hub.health()
            const status = data.controlPlaneOk ? 200 : 503
            let allowDiagnostics = auth.mode === "dev"
            if (!allowDiagnostics) {
              const principal = yield* authenticate(req).pipe(Effect.orElseSucceed(() => null))
              allowDiagnostics = Boolean(principal && isAdminEmail(principal.email))
            }
            if (!allowDiagnostics) {
              return yield* jsonResponse(
                {
                  ok: data.ok,
                  controlPlaneOk: data.controlPlaneOk
                },
                status,
                { "cache-control": "no-store" }
              )
            }
            const sanitizedWorker = {
              ...data.worker,
              binary: /^https?:\/\//i.test(data.worker.binary)
                ? data.worker.source
                : data.worker.binary
            }
            return yield* jsonResponse(
              {
                ...data,
                worker: sanitizedWorker
              },
              status,
              { "cache-control": "no-store" }
            )
          })
      ),

      HttpRouter.route(
        "GET",
        "/.well-known/jwks.json",
        () =>
          jsonResponse(syncTokens.getJwks(), 200, {
            "cache-control": "public, max-age=300",
            "access-control-allow-origin": "*"
          })
      ),

      HttpRouter.route(
        "POST",
        "/api/auth/sync-token",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const minted = yield* syncTokens.mintSyncToken(principal)
            yield* syncTokens
              .syncAccountProfile(principal, minted)
              .pipe(Effect.orElseSucceed(() => false))
            return yield* jsonResponse(
              {
                token: minted.token,
                expiresAtMs: minted.expiresAtMs,
                issuer: minted.issuer,
                audience: minted.audience,
                accountId: minted.accountId,
                sid: minted.sid,
                convexUrl: minted.convexUrl
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "GET",
        "/api/auth/me",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req).pipe(Effect.orElseSucceed(() => null))
            const authenticated = principal !== null
            const signedIn = Boolean(
              principal &&
                principal.authMethod !== "dev_local" &&
                (principal.workosUserId || principal.npub)
            )
            const isAdmin = Boolean(principal && isAdminEmail(principal.email))
            const surface = resolvePrereleaseSurfaceState({
              principal,
              prereleaseDefault: prereleaseCfg.prereleaseDefault,
              apiConsoleDefault: prereleaseCfg.apiConsoleDefault,
              simpleDec14LaunchDefault: prereleaseCfg.simpleDec14LaunchDefault
            })
            const github = yield* resolveGitHubStatus(principal)
            const creditSummary =
              signedIn && principal
                ? yield* creditLedger.getAccountSummary(principal.accountId)
                : null
            const launchGate =
              signedIn && principal
                ? yield* resolveLaunchV1CreditGateState({
                    principal,
                    githubConnected: github.connected,
                    balanceUsdMicros: creditSummary?.balanceUsdMicros ?? 0,
                    creditLedger
                  })
                : {
                    launchStarterClaimed: false,
                    thirdPartyLinked: false,
                    needsThirdPartyLink: false,
                    linkedProvider: null
                  }
            return yield* jsonResponse({
              authenticated,
              signedIn,
              isAdmin,
              apiConsoleOnly: surface.apiConsoleOnly,
              apiConsoleLaunch: surface.apiConsoleLaunch,
              simpleDec14Launch: surface.simpleDec14Launch,
              launchStarterClaimed: launchGate.launchStarterClaimed,
              thirdPartyLinked: launchGate.thirdPartyLinked,
              needsThirdPartyLink: launchGate.needsThirdPartyLink,
              mode: auth.mode,
              workosEnabled: workos.enabled,
              principal,
              github,
              credits: creditSummary
                ? {
                    balanceUsdMicros: creditSummary.balanceUsdMicros,
                    starterClaimed: creditSummary.starterClaimed,
                    starterClaimsUsed: creditSummary.starterClaimsUsed,
                    starterClaimsCap: creditSummary.starterClaimsCap,
                    starterCapReached: true,
                    nearestExpiryMs: creditSummary.nearestExpiryMs,
                    claimRequired: false
                  }
                : null
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "GET",
        "/api/auth/account",
        (req) =>
          Effect.gen(function*() {
            const url = new URL(req.url, "http://localhost")
            const asLines = url.searchParams.get("as") === "lines"
            const principal = yield* authenticate(req).pipe(Effect.orElseSucceed(() => null))
            const signedIn = Boolean(
              principal &&
                principal.authMethod !== "dev_local" &&
                (principal.workosUserId || principal.npub)
            )
            const github = signedIn
              ? yield* resolveGitHubStatus(principal)
              : {
                  connected: false,
                  needsReauth: false,
                  scopes: [],
                  missingScopes: [],
                  login: null,
                  accountIdentifier: null
                }
            const creditSummary =
              signedIn && principal
                ? yield* creditLedger.getAccountSummary(principal.accountId)
                : null
            const email = signedIn ? (principal?.email ?? "") : ""
            if (asLines) {
              const lines = [
                `logged_in ${signedIn ? 1 : 0}`,
                ...(email ? [`primary ${email}`, `email ${email}`] : []),
                `github_connected ${github.connected ? 1 : 0}`,
                ...(github.login ? [`github_login ${github.login}`] : []),
                `credits_usd_micros ${creditSummary?.balanceUsdMicros ?? 0}`,
                `starter_claimed ${creditSummary?.starterClaimed ? 1 : 0}`,
                `onboarding_required 0`
              ].join("\n") + "\n"
              return HttpServerResponse.text(lines, { status: 200 })
            }
            return yield* jsonResponse({
              logged_in: signedIn,
              account: signedIn ? (principal?.accountId ?? null) : null,
              email: email || null,
              emails: email ? [email] : [],
              keys: [],
              primary: email || null,
              label: signedIn ? (principal?.label ?? email) : null,
              workos_user_id: signedIn ? (principal?.workosUserId ?? null) : null,
              github_connected: github.connected,
              github_login: github.login,
              usd_credits_micros: creditSummary?.balanceUsdMicros ?? 0,
              credits_expires_at_ms: creditSummary?.nearestExpiryMs ?? null,
              starter_claimed: creditSummary?.starterClaimed ?? false,
              starter_cap_reached: true,
              credits_claim_required: false,
              onboarding_required: false
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "GET",
        "/api/environments",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const url = new URL(req.url, "http://localhost")
            const rawTeamId = url.searchParams.get("teamId")
            const teamFilter =
              rawTeamId === null
                ? undefined
                : rawTeamId.trim().length === 0 || rawTeamId.trim() === "__personal__"
                  ? null
                  : rawTeamId.trim()
            const [environments, health] = yield* Effect.all([
              envStore.list(
                principal.accountId,
                teamFilter !== undefined ? { teamId: teamFilter } : undefined
              ),
              hub.health()
            ])
            return yield* jsonResponse({
              environments,
              cachedRepos: health.cachedRepos
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/environments",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const payload = yield* decodeJsonBody(UpsertEnvironmentRequest, req)
            const environment = yield* envStore.upsert(principal.accountId, payload)
            return yield* jsonResponse({ environment }, 200)
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "DELETE",
        "/api/environments/:id",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const deleted = yield* envStore.remove(principal.accountId, id)
            return yield* jsonResponse({ ok: deleted, id }, deleted ? 200 : 404)
          }).pipe(Effect.catch(mapAnyError))
      )
    ]
  })
).pipe(Layer.provide(ApiRouteSharedContextLive))

export const ApiRoutes = Layer.mergeAll(
  CoreApiRoutes,
  PreviewRoutes,
  AuthWorkosRoutes,
  GithubAuthRoutes,
  ConversationSyncRoutes,
  SessionControlRoutes,
  TeamsRoutes,
  TeamDocsRoutes,
  ProjectsRoutes,
  ProjectAutomationRoutes,
  DesktopHostRoutes,
  MemoryChatInternalRoutes,
  TraceRoutes
)

export { OperatorInboxRoutes, OperatorRolesRoutes }
