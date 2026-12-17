/**
 * Headless AI Agent Self-Registration & Owner GitHub Verification HTTP Routes:
 *   - `POST /api/auth/agent/register`
 *   - `POST /api/auth/agent/register/poll`
 *   - `GET  /api/auth/agent/status`
 *   - `GET  /api/auth/agent/github/start?code=OA-XXXX-XXXX`
 */
import { Effect, Schema } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  AGENT_REGISTRATION_TOKEN_PREFIX,
  AgentSelfRegistrationError,
  AgentSelfRegistrationService,
  type CompleteAgentGitHubLinkResult
} from "../AgentSelfRegistrationService.ts"
import { Auth, AuthError, isProductionEnvironment } from "../Auth.ts"
import {
  applyCookies,
  type CookieSpec,
  ghStateCookieSpec,
  isSecureCookieRequest,
  jsonResponse,
  redirectResponse,
  resolveRequestOrigin
} from "../http/apiRouteHelpers.ts"
import {
  createMemoryRateLimiter,
  extractRateLimitClientKey,
  formatRateLimitHeaders,
  type RateLimitPolicy
} from "../RateLimitService.ts"
import {
  AGENT_SELF_REGISTRATION_ROUTE_AUTH_SPECS,
  declareRoute,
  type DeclaredRouteSpec
} from "./routeAuth.ts"

const DEV_EPHEMERAL_AGENT_GH_STATE_SECRET = "oa-dev-ephemeral-gh-state-secret-do-not-use-in-prod"
const AGENT_REGISTER_RATE_LIMIT_POLICY: RateLimitPolicy = {
  name: "agent-self-register",
  limit: 30,
  windowSeconds: 3600
}

const RegisterAgentBodySchema = Schema.Struct({
  name: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  label: Schema.optional(Schema.String),
  min_tier: Schema.optional(Schema.String),
  minTier: Schema.optional(Schema.String)
})

const PollAgentBodySchema = Schema.Struct({
  registration_token: Schema.optional(Schema.String),
  registrationToken: Schema.optional(Schema.String)
})

const AGENT_REG_CORS_HEADERS: Readonly<Record<string, string>> = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "Content-Type, Accept, Authorization"
}

const corsPreflightResponse = (allow: string) =>
  Effect.succeed(
    HttpServerResponse.empty({
      status: 204,
      headers: {
        allow,
        ...AGENT_REG_CORS_HEADERS
      }
    })
  )

const escapeHtml = (raw: string): string =>
  raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")

export const renderAgentGitHubHtmlPage = (opts: {
  readonly title: string
  readonly heading: string
  readonly summary: string
  readonly details?: ReadonlyArray<readonly [string, string]> | undefined
  readonly status?: number | undefined
}): HttpServerResponse.HttpServerResponse => {
  const rowsHtml =
    opts.details && opts.details.length > 0
      ? `<dl>${opts.details
          .map(
            ([label, value]) =>
              `<div class="row"><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`
          )
          .join("")}</dl>`
      : ""
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow" />
  <title>${escapeHtml(opts.title)}</title>
  <style>
    :root {
      color-scheme: dark;
      --oa-void: rgb(0 0 0);
      --oa-surface-1: rgb(10 10 10);
      --oa-hairline: rgb(38 38 38);
      --oa-hairline-subtle: rgb(31 31 31);
      --oa-ink-primary: rgb(245 245 245);
      --oa-ink-body: rgb(163 163 163);
      --oa-ink-muted: rgb(115 115 115);
    }
    @font-face {
      font-family: "Psionic Sans";
      font-style: normal;
      font-display: swap;
      font-weight: 100 900;
      src: url(/fonts/PsionicSans-Variable.woff2) format("woff2");
    }
    @font-face {
      font-family: "Psionic Mono";
      font-style: normal;
      font-display: swap;
      font-weight: 100 900;
      src: url(/fonts/PsionicMono-Variable.woff2) format("woff2");
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      min-height: 100%;
      background: var(--oa-void);
      color: var(--oa-ink-primary);
      font-family: "Psionic Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    body {
      display: grid;
      place-items: center;
      padding: 24px;
    }
    main {
      width: 100%;
      max-width: 440px;
      border: 1px solid var(--oa-hairline);
      border-radius: 12px;
      background: var(--oa-surface-1);
      padding: 28px;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    h1 {
      margin: 0;
      font-size: 20px;
      font-weight: 500;
      letter-spacing: -0.02em;
    }
    p {
      margin: 0;
      font-size: 14px;
      line-height: 1.5;
      color: var(--oa-ink-body);
    }
    dl {
      margin: 4px 0 0;
      border-top: 1px solid var(--oa-hairline-subtle);
      padding-top: 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .row {
      display: flex;
      justify-content: space-between;
      gap: 12px;
      font-size: 13px;
    }
    dt { color: var(--oa-ink-muted); }
    dd { margin: 0; color: var(--oa-ink-primary); font-variant-numeric: tabular-nums; }
  </style>
</head>
<body>
  <main data-testid="agent-github-link-result">
    <h1>${escapeHtml(opts.heading)}</h1>
    <p>${escapeHtml(opts.summary)}</p>
    ${rowsHtml}
  </main>
</body>
</html>`
  return HttpServerResponse.text(html, {
    status: opts.status ?? 200,
    contentType: "text/html; charset=utf-8",
    headers: {
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "x-robots-tag": "noindex, nofollow"
    }
  })
}

export const renderAgentGitHubLinkedResponse = (
  result: CompleteAgentGitHubLinkResult,
  extraCookies?: ReadonlyArray<CookieSpec>
): HttpServerResponse.HttpServerResponse => {
  const creditSummary =
    result.creditGrantStatus === "granted"
      ? `$${result.creditGrantedUsd.toFixed(2)} USD credit assigned`
      : result.creditGrantStatus === "already_claimed_for_github_user"
        ? "GitHub $5.00 onboarding credit already claimed on an earlier agent"
        : "Credit grant pending"

  const base = renderAgentGitHubHtmlPage({
    title: "OpenAgents — Agent linked",
    heading: "GitHub linked",
    summary: `Your agent "${result.agentName}" is now linked to @${result.githubLogin} and can retrieve its API key. You can close this tab.`,
    details: [
      ["Agent", result.agentName],
      ["Account", result.accountId],
      ["GitHub", `@${result.githubLogin}`],
      ["Credits", creditSummary],
      ["Balance", `$${result.balanceUsd.toFixed(2)}`],
      ["API key", `${result.apiKeyPrefix}…`]
    ],
    status: 200
  })

  return applyCookies(base, extraCookies)
}

const parseOptionalJsonObject = (
  req: HttpServerRequest.HttpServerRequest
): Effect.Effect<Record<string, unknown>, AgentSelfRegistrationError> =>
  Effect.gen(function*() {
    const raw = yield* req.text.pipe(Effect.orElseSucceed(() => ""))
    const trimmed = raw.trim()
    if (trimmed.length === 0) return {}
    return yield* Effect.try({
      try: () => {
        const parsed: unknown = JSON.parse(trimmed)
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          throw new Error("Expected JSON object")
        }
        return parsed as Record<string, unknown>
      },
      catch: () =>
        new AgentSelfRegistrationError(
          "Request body must be a valid JSON object.",
          400,
          "invalid_json"
        )
    })
  })

const extractBearerToken = (req: HttpServerRequest.HttpServerRequest): string => {
  const raw = req.headers["authorization"]
  if (typeof raw !== "string") return ""
  const trimmed = raw.trim()
  if (!trimmed.toLowerCase().startsWith("bearer ")) return ""
  return trimmed.slice(7).trim()
}

const mapRegistrationError = (
  err: unknown
): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  if (err instanceof AgentSelfRegistrationError) {
    return jsonResponse(
      { error: err.message, code: err.code },
      err.status,
      AGENT_REG_CORS_HEADERS
    )
  }
  if (err instanceof AuthError) {
    return jsonResponse(
      { error: err.message, code: err.status === 403 ? "forbidden" : "unauthorized" },
      err.status,
      AGENT_REG_CORS_HEADERS
    )
  }
  return jsonResponse(
    {
      error: err instanceof Error ? err.message : "Agent registration request failed.",
      code: "internal_error"
    },
    500,
    AGENT_REG_CORS_HEADERS
  )
}

export const AGENT_SELF_REGISTRATION_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  AGENT_SELF_REGISTRATION_ROUTE_AUTH_SPECS
)

export const AgentSelfRegistrationRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const agentReg = yield* AgentSelfRegistrationService
    const registerLimiter = createMemoryRateLimiter()

    const resolveGhStateSecret = (): string =>
      auth.sessionSecret.length > 0
        ? auth.sessionSecret
        : !isProductionEnvironment()
          ? DEV_EPHEMERAL_AGENT_GH_STATE_SECRET
          : ""

    return [
      declareRoute(AGENT_SELF_REGISTRATION_ROUTE_AUTH_SPECS.registerOptions, () =>
        corsPreflightResponse("POST, OPTIONS")
      ),
      declareRoute(AGENT_SELF_REGISTRATION_ROUTE_AUTH_SPECS.pollOptions, () =>
        corsPreflightResponse("POST, OPTIONS")
      ),
      declareRoute(AGENT_SELF_REGISTRATION_ROUTE_AUTH_SPECS.statusOptions, () =>
        corsPreflightResponse("GET, OPTIONS")
      ),

      declareRoute(AGENT_SELF_REGISTRATION_ROUTE_AUTH_SPECS.register, (req) =>
        Effect.gen(function*() {
          const clientKey = extractRateLimitClientKey(req.headers)
          const decision = registerLimiter.consume(
            `agent-self-register:${clientKey}`,
            AGENT_REGISTER_RATE_LIMIT_POLICY
          )
          const rlHeaders = formatRateLimitHeaders(decision)
          if (!decision.allowed) {
            return yield* jsonResponse(
              {
                error: "Too many agent registration attempts. Please retry later.",
                code: "rate_limited"
              },
              429,
              {
                ...AGENT_REG_CORS_HEADERS,
                ...rlHeaders
              }
            )
          }

          const rawObj = yield* parseOptionalJsonObject(req)
          const parsed = yield* Schema.decodeUnknownEffect(RegisterAgentBodySchema)(rawObj).pipe(
            Effect.mapError(
              () =>
                new AgentSelfRegistrationError(
                  "Invalid registration payload. Expected optional string fields: name, description, label, min_tier.",
                  400,
                  "invalid_request"
                )
            )
          )

          const result = yield* agentReg.register({
            origin: resolveRequestOrigin(req),
            name: parsed.name,
            description: parsed.description,
            label: parsed.label,
            minTier: parsed.min_tier ?? parsed.minTier
          })
          return yield* jsonResponse(result, 201, {
            ...AGENT_REG_CORS_HEADERS,
            ...rlHeaders
          })
        }).pipe(Effect.catch(mapRegistrationError))
      ),

      declareRoute(AGENT_SELF_REGISTRATION_ROUTE_AUTH_SPECS.poll, (req) =>
        Effect.gen(function*() {
          const bearer = extractBearerToken(req)
          const rawObj = yield* parseOptionalJsonObject(req)
          const parsed = yield* Schema.decodeUnknownEffect(PollAgentBodySchema)(rawObj).pipe(
            Effect.mapError(
              () =>
                new AgentSelfRegistrationError(
                  "Invalid poll payload. Pass Authorization: Bearer oa_reg_... or JSON {\"registration_token\": \"...\"}.",
                  400,
                  "invalid_request"
                )
            )
          )
          const token = (
            bearer ||
            parsed.registration_token ||
            parsed.registrationToken ||
            ""
          ).trim()
          if (token.length === 0) {
            return yield* Effect.fail(
              new AgentSelfRegistrationError(
                "Missing registration_token. Pass Authorization: Bearer oa_reg_... or {\"registration_token\": \"...\"}.",
                400,
                "missing_registration_token"
              )
            )
          }

          const outcome = yield* agentReg.poll({
            registrationToken: token,
            origin: resolveRequestOrigin(req)
          })
          return yield* jsonResponse(outcome.body, outcome.httpStatus, AGENT_REG_CORS_HEADERS)
        }).pipe(Effect.catch(mapRegistrationError))
      ),

      declareRoute(AGENT_SELF_REGISTRATION_ROUTE_AUTH_SPECS.status, (req) =>
        Effect.gen(function*() {
          const origin = resolveRequestOrigin(req)
          const bearer = extractBearerToken(req)
          if (bearer.startsWith(AGENT_REGISTRATION_TOKEN_PREFIX)) {
            const statusRes = yield* agentReg.getStatusByRegistrationToken({
              registrationToken: bearer,
              origin
            })
            return yield* jsonResponse(statusRes, 200, AGENT_REG_CORS_HEADERS)
          }
          const principal = yield* auth.resolveHeaders(
            req.headers,
            req.method,
            req.originalUrl || req.url
          )
          const statusRes = yield* agentReg.getStatusByPrincipal({ principal, origin })
          return yield* jsonResponse(statusRes, 200, AGENT_REG_CORS_HEADERS)
        }).pipe(Effect.catch(mapRegistrationError))
      ),

      declareRoute(AGENT_SELF_REGISTRATION_ROUTE_AUTH_SPECS.githubStart, (req) =>
        Effect.gen(function*() {
          const url = new URL(req.url, "http://localhost")
          const code = (url.searchParams.get("code") ?? "").trim()
          const started = yield* agentReg.startGitHubLink({
            claimCode: code,
            origin: resolveRequestOrigin(req),
            stateSecret: resolveGhStateSecret()
          })
          const secure = isSecureCookieRequest(req)
          return redirectResponse(started.authorizeUrl, [
            ghStateCookieSpec(started.state, secure, 600)
          ])
        }).pipe(
          Effect.catch((err) => {
            const accept = (req.headers["accept"] ?? "").toLowerCase()
            if (accept.includes("application/json")) {
              return mapRegistrationError(err)
            }
            const status = err instanceof AgentSelfRegistrationError ? err.status : 500
            const message =
              err instanceof Error ? err.message : "Could not start GitHub verification."
            return Effect.succeed(
              renderAgentGitHubHtmlPage({
                title: "OpenAgents — Link unavailable",
                heading: "Verification link unavailable",
                summary: message,
                status
              })
            )
          })
        )
      )
    ]
  })
)
