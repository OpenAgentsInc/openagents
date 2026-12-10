import { Effect, Redacted } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import { GEMINI_LIVE_DEFAULT_VOICE, VOICE_PRESETS } from "@openagentsinc/voice/contracts"
import { Auth, AuthError } from "../Auth.ts"
import { GitHubConnectionStore } from "../GitHubConnectionStore.ts"
import { SarahHostedBroker } from "../hosted/HostedSeams.ts"
import { SARAH_PROSPECT_COOKIE_NAME, SarahFunnelService } from "../SarahFunnelService.ts"
import { listGitHubReposForToken } from "../SarahRepoAndArchive.ts"
import { WorkOSService } from "../WorkOSContract.ts"
import {
  declareRoute,
  SARAH_PUBLIC_ROUTE_AUTH_SPECS,
  SARAH_PUBLIC_ROUTE_SPECS
} from "./routeAuth.ts"

export { SARAH_PUBLIC_ROUTE_SPECS }

const NO_STORE_HEADERS = {
  "cache-control": "no-store"
} as const

function readCookieValue(
  headers: HttpServerRequest.HttpServerRequest["headers"],
  name: string
): string | null {
  const rawCookie = headers["cookie"]
  if (typeof rawCookie !== "string" || rawCookie.length === 0) return null
  for (const part of rawCookie.split(";")) {
    const idx = part.indexOf("=")
    if (idx <= 0) continue
    const k = part.slice(0, idx).trim()
    if (k !== name) continue
    const v = part.slice(idx + 1).trim()
    try {
      return decodeURIComponent(v)
    } catch {
      return v
    }
  }
  return null
}

function resolveRequestOrigin(req: HttpServerRequest.HttpServerRequest): string {
  const protoRaw = req.headers["x-forwarded-proto"]
  const proto =
    typeof protoRaw === "string" && protoRaw.trim().length > 0
      ? protoRaw.split(",")[0]!.trim()
      : "https"
  const hostRaw = req.headers["x-forwarded-host"] ?? req.headers["host"]
  const host =
    typeof hostRaw === "string" && hostRaw.trim().length > 0
      ? hostRaw.split(",")[0]!.trim()
      : "openagents.com"
  return `${proto}://${host}`
}

function resolveClientIp(req: HttpServerRequest.HttpServerRequest): string {
  const xff = req.headers["x-forwarded-for"]
  if (typeof xff === "string" && xff.trim().length > 0) {
    return xff.split(",")[0]!.trim()
  }
  const realIp = req.headers["x-real-ip"]
  if (typeof realIp === "string" && realIp.trim().length > 0) {
    return realIp.trim()
  }
  return "127.0.0.1"
}

function resolveVercelOidcToken(req: HttpServerRequest.HttpServerRequest): string | null {
  const headerVal = req.headers["x-vercel-oidc-token"]
  if (typeof headerVal === "string" && headerVal.trim().length > 0) {
    return headerVal.trim()
  }
  return null
}

function isAllowedSameOrigin(req: HttpServerRequest.HttpServerRequest): boolean {
  const secFetchSite = req.headers["sec-fetch-site"]
  if (
    typeof secFetchSite === "string" &&
    secFetchSite.trim().length > 0 &&
    secFetchSite !== "same-origin" &&
    secFetchSite !== "none"
  ) {
    return false
  }
  const originHeader = req.headers["origin"]
  if (typeof originHeader !== "string" || originHeader.trim().length === 0) {
    return true
  }
  try {
    const parsedOrigin = new URL(originHeader.trim())
    const expected = new URL(resolveRequestOrigin(req))
    if (parsedOrigin.host === expected.host) return true
    if (
      parsedOrigin.hostname === "localhost" ||
      parsedOrigin.hostname === "127.0.0.1" ||
      parsedOrigin.hostname === "openagents.com" ||
      parsedOrigin.hostname === "www.openagents.com" ||
      parsedOrigin.hostname === "sarah.openagents.com"
    ) {
      return true
    }
    return false
  } catch {
    return false
  }
}

const jsonResponse = (body: unknown, status = 200, setCookieHeader?: string | null) =>
  HttpServerResponse.json(body, {
    status,
    headers: {
      ...NO_STORE_HEADERS,
      ...(setCookieHeader ? { "set-cookie": setCookieHeader } : {})
    }
  }).pipe(Effect.orDie)

const readJsonRecord = (req: HttpServerRequest.HttpServerRequest) =>
  req.json.pipe(
    Effect.map((val) =>
      val && typeof val === "object" && !Array.isArray(val)
        ? (val as Record<string, unknown>)
        : ({} as Record<string, unknown>)
    ),
    Effect.orElseSucceed(() => ({}) as Record<string, unknown>)
  )

export const SarahRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const funnel = yield* SarahFunnelService
    const broker = yield* SarahHostedBroker
    const authOpt = yield* Effect.serviceOption(Auth)
    const ghStoreOpt = yield* Effect.serviceOption(GitHubConnectionStore)
    const workosOpt = yield* Effect.serviceOption(WorkOSService)

    const requireSignedInAccount = (req: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function*() {
        if (authOpt._tag === "None") {
          return yield* Effect.fail(
            new AuthError("Log in or create an OpenAgents account first to attach a repository.", 401)
          )
        }
        const auth = authOpt.value
        const principal = yield* auth.resolveHeaders(req.headers, req.method)
        // Require a real signed-in session (cookie/bearer/oauth), never anonymous dev_local, unless explicitly overridden in local dev
        if (principal.authMethod === "dev_local") {
          return yield* Effect.fail(
            new AuthError("Create or log into an OpenAgents account to attach a repository and sync to your workspace.", 401)
          )
        }
        return principal
      })

    const resolveGitHubCredentialsForPrincipal = (principal: {
      readonly accountId: string
      readonly label: string
      readonly email?: string | undefined
      readonly workosUserId?: string | undefined
      readonly organizationId?: string | undefined
    }) =>
      Effect.gen(function*() {
        if (workosOpt._tag === "Some" && workosOpt.value.enabled && principal.workosUserId) {
          const creds = yield* workosOpt.value
            .getGitHubCredentials({
              userId: principal.workosUserId,
              organizationId: principal.organizationId,
              fallbackName: principal.label,
              fallbackEmail: principal.email
            })
            .pipe(Effect.orElseSucceed(() => null))
          if (creds) {
            return {
              connected: true,
              login: creds.login || null,
              accessToken: Redacted.value(creds.token)
            }
          }
        }
        if (ghStoreOpt._tag === "Some") {
          const stored = yield* ghStoreOpt.value
            .get(principal.accountId)
            .pipe(Effect.orElseSucceed(() => null))
          if (stored) {
            return {
              connected: true,
              login: stored.login || null,
              accessToken: Redacted.value(stored.token)
            }
          }
        }
        return { connected: false, login: null as string | null, accessToken: null as string | null }
      })

    return [
      declareRoute(SARAH_PUBLIC_ROUTE_AUTH_SPECS.initSession, (req) =>
        Effect.gen(function*() {
          const body = yield* readJsonRecord(req)
          const routeToken =
            typeof body["sessionToken"] === "string" && body["sessionToken"].trim().length > 0
              ? body["sessionToken"].trim()
              : null
          const cookieToken = readCookieValue(req.headers, SARAH_PROSPECT_COOKIE_NAME)
          const resolved = funnel.getOrCreateSession({
            cookieToken,
            routeSessionToken: routeToken
          })
          return yield* jsonResponse(
            { ok: true, snapshot: resolved.snapshot },
            200,
            resolved.setCookieHeader
          )
        })
      ),

      declareRoute(SARAH_PUBLIC_ROUTE_AUTH_SPECS.mintVoiceToken, (req) =>
        Effect.gen(function*() {
          if (!isAllowedSameOrigin(req)) {
            return yield* jsonResponse(
              { ok: false, error: "Cross-origin voice token requests are refused." },
              403
            )
          }
          const body = yield* readJsonRecord(req)
          const cookieToken = readCookieValue(req.headers, SARAH_PROSPECT_COOKIE_NAME)
          const bodyToken =
            typeof body["sessionToken"] === "string" ? body["sessionToken"].trim() : null
          const resolved = funnel.getOrCreateSession({
            cookieToken,
            routeSessionToken: bodyToken
          })
          const requestedVoice =
            typeof body["voiceName"] === "string" &&
            VOICE_PRESETS.some((p) => p.voiceName === body["voiceName"])
              ? (body["voiceName"] as string)
              : GEMINI_LIVE_DEFAULT_VOICE

          const minted = yield* broker.mintVoiceToken({
            prospectRef: resolved.session.prospectRef,
            clientIp: resolveClientIp(req),
            origin: typeof req.headers["origin"] === "string" ? req.headers["origin"] : null,
            voiceName: requestedVoice,
            oidcToken: resolveVercelOidcToken(req)
          })

          if (!minted.ok) {
            return yield* jsonResponse(
              {
                ok: false,
                error: minted.error,
                ...(minted.retryAfterSeconds ? { retryAfterSeconds: minted.retryAfterSeconds } : {}),
                snapshot: resolved.snapshot
              },
              minted.retryAfterSeconds ? 429 : 503,
              resolved.setCookieHeader
            )
          }

          return yield* jsonResponse(
            {
              ok: true,
              ...(minted.transport ? { transport: minted.transport } : {}),
              authToken: minted.authToken,
              ...(minted.wsUrl ? { wsUrl: minted.wsUrl } : {}),
              ...(minted.wsProtocols ? { wsProtocols: minted.wsProtocols } : {}),
              expiresAt: minted.expiresAt,
              model: minted.model,
              voiceName: minted.voiceName,
              mode: minted.mode,
              snapshot: resolved.snapshot
            },
            200,
            resolved.setCookieHeader
          )
        })
      ),

      declareRoute(SARAH_PUBLIC_ROUTE_AUTH_SPECS.probeTls, (req) =>
        Effect.gen(function*() {
          if (!isAllowedSameOrigin(req)) {
            return yield* jsonResponse({ ok: false, error: "Forbidden origin." }, 403)
          }
          const body = yield* readJsonRecord(req)
          const domain = typeof body["domain"] === "string" ? body["domain"] : ""
          const cookieToken = readCookieValue(req.headers, SARAH_PROSPECT_COOKIE_NAME)
          const bodyToken =
            typeof body["sessionToken"] === "string" ? body["sessionToken"].trim() : null
          const resolved = funnel.getOrCreateSession({
            cookieToken,
            routeSessionToken: bodyToken
          })
          const { probe, snapshot } = yield* funnel.probeDomainForSession(resolved.session, domain)
          return yield* jsonResponse(
            { ok: probe.reachable, probe, snapshot },
            probe.error === "Blocked non-public IP address" ? 400 : 200,
            resolved.setCookieHeader
          )
        })
      ),

      declareRoute(SARAH_PUBLIC_ROUTE_AUTH_SPECS.executeTool, (req) =>
        Effect.gen(function*() {
          if (!isAllowedSameOrigin(req)) {
            return yield* jsonResponse({ ok: false, error: "Forbidden origin." }, 403)
          }
          const body = yield* readJsonRecord(req)
          const toolName = typeof body["toolName"] === "string" ? body["toolName"].trim() : ""
          const args =
            body["args"] && typeof body["args"] === "object" && !Array.isArray(body["args"])
              ? (body["args"] as Record<string, unknown>)
              : {}
          const cookieToken = readCookieValue(req.headers, SARAH_PROSPECT_COOKIE_NAME)
          const bodyToken =
            typeof body["sessionToken"] === "string" ? body["sessionToken"].trim() : null
          const resolved = funnel.getOrCreateSession({
            cookieToken,
            routeSessionToken: bodyToken
          })
          const out = yield* funnel.executeToolForSession({
            session: resolved.session,
            origin: resolveRequestOrigin(req),
            toolName,
            args
          })
          return yield* jsonResponse(
            { ok: out.ok, result: out.result, snapshot: out.snapshot },
            200,
            resolved.setCookieHeader
          )
        })
      ),

      declareRoute(SARAH_PUBLIC_ROUTE_AUTH_SPECS.textTurn, (req) =>
        Effect.gen(function*() {
          if (!isAllowedSameOrigin(req)) {
            return yield* jsonResponse({ ok: false, error: "Forbidden origin." }, 403)
          }
          const body = yield* readJsonRecord(req)
          const message = typeof body["message"] === "string" ? body["message"].trim() : ""
          if (!message) {
            return yield* jsonResponse({ ok: false, error: "Message is required." }, 400)
          }
          const cookieToken = readCookieValue(req.headers, SARAH_PROSPECT_COOKIE_NAME)
          const bodyToken =
            typeof body["sessionToken"] === "string" ? body["sessionToken"].trim() : null
          const resolved = funnel.getOrCreateSession({
            cookieToken,
            routeSessionToken: bodyToken
          })
          const turn = yield* funnel.handleTextTurn({
            session: resolved.session,
            message,
            oidcToken: resolveVercelOidcToken(req)
          })
          return yield* jsonResponse(
            {
              ok: true,
              reply: turn.reply,
              mode: turn.mode,
              snapshot: turn.snapshot
            },
            200,
            resolved.setCookieHeader
          )
        })
      ),

      declareRoute(SARAH_PUBLIC_ROUTE_AUTH_SPECS.recordVoiceTurn, (req) =>
        Effect.gen(function*() {
          if (!isAllowedSameOrigin(req)) {
            return yield* jsonResponse({ ok: false, error: "Forbidden origin." }, 403)
          }
          const body = yield* readJsonRecord(req)
          const cookieToken = readCookieValue(req.headers, SARAH_PROSPECT_COOKIE_NAME)
          const bodyToken =
            typeof body["sessionToken"] === "string" ? body["sessionToken"].trim() : null
          const resolved = funnel.getOrCreateSession({
            cookieToken,
            routeSessionToken: bodyToken
          })
          const out = yield* funnel.recordCompletedVoiceTurn({
            session: resolved.session,
            userText: typeof body["userText"] === "string" ? body["userText"] : "",
            assistantText: typeof body["assistantText"] === "string" ? body["assistantText"] : "",
            userAudioWavBase64:
              typeof body["userAudioWavBase64"] === "string" ? body["userAudioWavBase64"] : null,
            userAudioSampleRateHz:
              typeof body["userAudioSampleRateHz"] === "number"
                ? body["userAudioSampleRateHz"]
                : 16_000,
            userAudioDurationMs:
              typeof body["userAudioDurationMs"] === "number" ? body["userAudioDurationMs"] : 0,
            assistantAudioWavBase64:
              typeof body["assistantAudioWavBase64"] === "string"
                ? body["assistantAudioWavBase64"]
                : null,
            assistantAudioSampleRateHz:
              typeof body["assistantAudioSampleRateHz"] === "number"
                ? body["assistantAudioSampleRateHz"]
                : 24_000,
            assistantAudioDurationMs:
              typeof body["assistantAudioDurationMs"] === "number"
                ? body["assistantAudioDurationMs"]
                : 0
          })
          return yield* jsonResponse(
            { ok: true, savedAudio: out.savedAudio, snapshot: out.snapshot },
            200,
            resolved.setCookieHeader
          )
        })
      ),

      declareRoute(SARAH_PUBLIC_ROUTE_AUTH_SPECS.listRecordings, () =>
        Effect.gen(function*() {
          const params = yield* HttpRouter.params
          const rawToken = (params["sessionToken"] ?? "").trim()
          const session = funnel.resolveSessionByToken(rawToken)
          if (!session) {
            return yield* jsonResponse(
              { ok: false, error: "Invalid or expired Sarah session token." },
              404
            )
          }
          const archive = yield* funnel.listSessionRecordings(session)
          return yield* jsonResponse({
            ok: true,
            textTurnCount: archive.transcripts.length,
            audioRecordingCount: archive.audioRecordings.length,
            transcripts: archive.transcripts,
            audioRecordings: archive.audioRecordings
          })
        })
      ),

      declareRoute(SARAH_PUBLIC_ROUTE_AUTH_SPECS.downloadAudio, (req) =>
        Effect.gen(function*() {
          const params = yield* HttpRouter.params
          const rawToken = (params["sessionToken"] ?? "").trim()
          const audioId = (params["audioId"] ?? "").trim()
          const session = funnel.resolveSessionByToken(rawToken)
          if (!session || !audioId) {
            return yield* jsonResponse({ ok: false, error: "Audio recording not found." }, 404)
          }
          const wavBytes = yield* funnel.readAudioTurnWav({ session, audioId })
          if (!wavBytes) {
            return yield* jsonResponse({ ok: false, error: "Audio WAV blob not found." }, 404)
          }
          const total = wavBytes.byteLength
          const rangeHeader = req.headers["range"]
          if (typeof rangeHeader === "string" && rangeHeader.startsWith("bytes=") && total > 0) {
            const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim())
            if (match) {
              const startStr = match[1] ?? ""
              const endStr = match[2] ?? ""
              let start = startStr ? Number.parseInt(startStr, 10) : 0
              let end = endStr ? Number.parseInt(endStr, 10) : total - 1
              if (!startStr && endStr) {
                const suffix = Number.parseInt(endStr, 10)
                start = Math.max(0, total - suffix)
                end = total - 1
              }
              if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start < total) {
                end = Math.min(total - 1, Math.max(start, end))
                const slice = wavBytes.subarray(start, end + 1)
                return HttpServerResponse.uint8Array(slice, {
                  status: 206,
                  contentType: "audio/wav",
                  headers: {
                    ...NO_STORE_HEADERS,
                    "accept-ranges": "bytes",
                    "content-range": `bytes ${start}-${end}/${total}`,
                    "content-length": String(slice.byteLength),
                    "content-disposition": `inline; filename="${audioId}.wav"`
                  }
                })
              }
            }
          }
          return HttpServerResponse.uint8Array(wavBytes, {
            status: 200,
            contentType: "audio/wav",
            headers: {
              ...NO_STORE_HEADERS,
              "accept-ranges": "bytes",
              "content-length": String(total),
              "content-disposition": `inline; filename="${audioId}.wav"`
            }
          })
        })
      ),

      declareRoute(SARAH_PUBLIC_ROUTE_AUTH_SPECS.downloadBrief, () =>
        Effect.gen(function*() {
          const params = yield* HttpRouter.params
          const rawToken = (params["sessionToken"] ?? "").trim()
          const session = funnel.resolveSessionByToken(rawToken)
          if (!session) {
            return yield* jsonResponse(
              { ok: false, error: "Invalid or expired Sarah session token." },
              404
            )
          }
          const markdown = funnel.renderSessionBriefMarkdown(session)
          return HttpServerResponse.text(markdown, {
            status: 200,
            contentType: "text/markdown; charset=utf-8",
            headers: {
              ...NO_STORE_HEADERS,
              "content-disposition": `attachment; filename="openagents-quantum-exposure-brief.md"`
            }
          })
        })
      ),

      declareRoute(SARAH_PUBLIC_ROUTE_AUTH_SPECS.listGitHubRepos, (req) =>
        requireSignedInAccount(req).pipe(
          Effect.flatMap((principal) =>
            Effect.gen(function*() {
              const gh = yield* resolveGitHubCredentialsForPrincipal(principal)
              const repos = gh.accessToken
                ? yield* Effect.promise(() =>
                    listGitHubReposForToken({ accessToken: gh.accessToken! })
                  )
                : []
              return yield* jsonResponse({
                ok: true,
                accountId: principal.accountId,
                githubConnected: gh.connected,
                githubLogin: gh.login,
                repos
              })
            })
          ),
          Effect.catchTag("AuthError", (err) =>
            jsonResponse({ ok: false, error: err.message }, err.status)
          )
        )
      ),

      declareRoute(SARAH_PUBLIC_ROUTE_AUTH_SPECS.analyzeRepo, (req) =>
        requireSignedInAccount(req).pipe(
          Effect.flatMap((principal) =>
            Effect.gen(function*() {
              if (!isAllowedSameOrigin(req)) {
                return yield* jsonResponse({ ok: false, error: "Forbidden origin." }, 403)
              }
              const body = yield* readJsonRecord(req)
              const repoSlug = typeof body["repoSlug"] === "string" ? body["repoSlug"].trim() : ""
              const branch = typeof body["branch"] === "string" ? body["branch"].trim() : null
              const focusNotes =
                typeof body["focusNotes"] === "string" ? body["focusNotes"].trim() : null
              const cookieToken = readCookieValue(req.headers, SARAH_PROSPECT_COOKIE_NAME)
              const bodyToken =
                typeof body["sessionToken"] === "string" ? body["sessionToken"].trim() : null
              const resolved = funnel.getOrCreateSession({
                cookieToken,
                routeSessionToken: bodyToken
              })
              const gh = yield* resolveGitHubCredentialsForPrincipal(principal)
              const analyzed = yield* funnel.analyzeAndSyncRepository({
                session: resolved.session,
                accountId: principal.accountId,
                repoSlug,
                branch,
                focusNotes,
                githubAccessToken: gh.accessToken
              })
              if (!analyzed.ok) {
                return yield* jsonResponse(
                  { ok: false, error: analyzed.error, snapshot: resolved.snapshot },
                  analyzed.status,
                  resolved.setCookieHeader
                )
              }
              return yield* jsonResponse(
                {
                  ok: true,
                  conversationId: analyzed.conversationId,
                  chatPath: `/chat/${analyzed.conversationId}`,
                  receipt: analyzed.receipt,
                  workspaceMessages: analyzed.workspaceMessages,
                  snapshot: analyzed.snapshot
                },
                200,
                resolved.setCookieHeader
              )
            })
          ),
          Effect.catchTag("AuthError", (err) =>
            jsonResponse({ ok: false, error: err.message }, err.status)
          )
        )
      ),

      declareRoute(SARAH_PUBLIC_ROUTE_AUTH_SPECS.repoWorkspaceChat, (req) =>
        requireSignedInAccount(req).pipe(
          Effect.flatMap((principal) =>
            Effect.gen(function*() {
              if (!isAllowedSameOrigin(req)) {
                return yield* jsonResponse({ ok: false, error: "Forbidden origin." }, 403)
              }
              const body = yield* readJsonRecord(req)
              const message = typeof body["message"] === "string" ? body["message"].trim() : ""
              if (!message) {
                return yield* jsonResponse({ ok: false, error: "Message is required." }, 400)
              }
              const cookieToken = readCookieValue(req.headers, SARAH_PROSPECT_COOKIE_NAME)
              const bodyToken =
                typeof body["sessionToken"] === "string" ? body["sessionToken"].trim() : null
              const resolved = funnel.getOrCreateSession({
                cookieToken,
                routeSessionToken: bodyToken
              })
              const chatOut = yield* funnel.sendSyncedWorkspaceChat({
                session: resolved.session,
                accountId: principal.accountId,
                message,
                oidcToken: resolveVercelOidcToken(req)
              })
              return yield* jsonResponse(
                {
                  ok: true,
                  conversationId: chatOut.conversationId,
                  chatPath: `/chat/${chatOut.conversationId}`,
                  reply: chatOut.reply,
                  mode: chatOut.mode,
                  workspaceMessages: chatOut.workspaceMessages,
                  snapshot: chatOut.snapshot
                },
                200,
                resolved.setCookieHeader
              )
            })
          ),
          Effect.catchTag("AuthError", (err) =>
            jsonResponse({ ok: false, error: err.message }, err.status)
          )
        )
      )
    ]
  })
)
