/**
 * HTTP Routes for Sarah Episode 289 Composable General Agent (`/sarah`, `/api/public/sarah-agent/*`).
 */
import { Effect, Redacted } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { GEMINI_LIVE_DEFAULT_VOICE, VOICE_PRESETS } from "@openagentsinc/voice"
import { Auth, AuthError } from "../Auth.ts"
import { BriefingService } from "../BriefingService.ts"
import { DesktopHostHub } from "../DesktopHostHub.ts"
import { GitHubConnectionStore } from "../GitHubConnectionStore.ts"
import { SarahHostedBroker } from "../hosted/HostedSeams.ts"
import { ImplicitFeedbackHarvesterService } from "../ImplicitFeedbackHarvester.ts"
import { MemoryLedgerStore } from "../MemoryLedgerStore.ts"
import { WorkerBackend } from "../SandboxBridge.ts"
import {
  executeSarahCloudAgentTool,
  isSarahCloudAgentTool
} from "../SarahCloudAgentBridge.ts"
import {
  runSarahDreamConsolidation,
  type SarahDreamFeedbackSignal
} from "../SarahDreamConsolidator.ts"
import { SARAH_EP289_COOKIE_NAME, SarahEp289Service } from "../SarahEp289Service.ts"
import {
  executeSarahMemoryTool,
  isSarahMemoryTool,
  loadSarahMemoryState
} from "../SarahMemoryBridge.ts"
import { listGitHubReposForToken } from "../SarahRepoAndArchive.ts"
import { SessionEventStore } from "../SessionEventStore.ts"
import { SessionHub } from "../SessionHub.ts"
import { WorkOSService } from "../WorkOSContract.ts"
import { declareRoute, SARAH_EP289_PUBLIC_ROUTE_AUTH_SPECS } from "./routeAuth.ts"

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

export const SarahEp289Routes = HttpRouter.addAll(
  Effect.gen(function* () {
    const sarah = yield* SarahEp289Service
    const broker = yield* SarahHostedBroker
    const authOpt = yield* Effect.serviceOption(Auth)
    const ghStoreOpt = yield* Effect.serviceOption(GitHubConnectionStore)
    const workosOpt = yield* Effect.serviceOption(WorkOSService)
    const sessionHubOpt = yield* Effect.serviceOption(SessionHub)
    const eventStoreOpt = yield* Effect.serviceOption(SessionEventStore)
    const desktopHubOpt = yield* Effect.serviceOption(DesktopHostHub)
    const workerBackendOpt = yield* Effect.serviceOption(WorkerBackend)
    const memoryStoreOpt = yield* Effect.serviceOption(MemoryLedgerStore)
    const harvesterOpt = yield* Effect.serviceOption(ImplicitFeedbackHarvesterService)
    const briefingOpt = yield* Effect.serviceOption(BriefingService)

    const resolveOptionalPrincipal = (req: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function* () {
        if (authOpt._tag === "None") return null
        const p = yield* authOpt.value.resolveHeaders(req.headers, req.method).pipe(Effect.option)
        if (p._tag === "None" || p.value.authMethod === "dev_local") return null
        return p.value
      })

    const resolveOptionalAccountId = (req: HttpServerRequest.HttpServerRequest) =>
      resolveOptionalPrincipal(req).pipe(Effect.map((p) => p?.accountId ?? null))

    const requireSignedInAccount = (req: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function* () {
        if (authOpt._tag === "None") {
          return yield* Effect.fail(
            new AuthError("Log in or create an OpenAgents account first to attach a repository.", 401)
          )
        }
        const principal = yield* authOpt.value.resolveHeaders(req.headers, req.method)
        if (principal.authMethod === "dev_local") {
          return yield* Effect.fail(
            new AuthError("Create or log into an OpenAgents account to attach a repository.", 401)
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
      Effect.gen(function* () {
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
              connected: true as const,
              githubLogin: creds.login || null,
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
              connected: true as const,
              githubLogin: stored.login || null,
              accessToken: Redacted.value(stored.token)
            }
          }
        }
        return {
          connected: false as const,
          githubLogin: null as string | null,
          accessToken: null as string | null
        }
      })

    return [
      declareRoute(SARAH_EP289_PUBLIC_ROUTE_AUTH_SPECS.initSession, (req) =>
        Effect.gen(function* () {
          if (!isAllowedSameOrigin(req)) {
            return yield* jsonResponse({ ok: false, error: "Forbidden origin." }, 403)
          }
          const body = yield* readJsonRecord(req)
          const cookieToken = readCookieValue(req.headers, SARAH_EP289_COOKIE_NAME)
          const routeToken =
            typeof body["sessionToken"] === "string" ? body["sessionToken"].trim() : null
          const resolved = yield* sarah.getOrCreateSession({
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

      declareRoute(SARAH_EP289_PUBLIC_ROUTE_AUTH_SPECS.mintVoiceToken, (req) =>
        Effect.gen(function* () {
          if (!isAllowedSameOrigin(req)) {
            return yield* jsonResponse({ ok: false, error: "Forbidden origin." }, 403)
          }
          const body = yield* readJsonRecord(req)
          const cookieToken = readCookieValue(req.headers, SARAH_EP289_COOKIE_NAME)
          const bodyToken =
            typeof body["sessionToken"] === "string" ? body["sessionToken"].trim() : null
          const resolved = yield* sarah.getOrCreateSession({
            cookieToken,
            routeSessionToken: bodyToken
          })

          const requestedVoiceRaw = typeof body["voiceName"] === "string" ? body["voiceName"].trim() : ""
          const requestedVoice = VOICE_PRESETS.some((p) => p.voiceName === requestedVoiceRaw)
            ? requestedVoiceRaw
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

      declareRoute(SARAH_EP289_PUBLIC_ROUTE_AUTH_SPECS.textTurn, (req) =>
        Effect.gen(function* () {
          if (!isAllowedSameOrigin(req)) {
            return yield* jsonResponse({ ok: false, error: "Forbidden origin." }, 403)
          }
          const body = yield* readJsonRecord(req)
          const message = typeof body["message"] === "string" ? body["message"].trim() : ""
          if (!message) {
            return yield* jsonResponse({ ok: false, error: "Message is required." }, 400)
          }
          const cookieToken = readCookieValue(req.headers, SARAH_EP289_COOKIE_NAME)
          const bodyToken =
            typeof body["sessionToken"] === "string" ? body["sessionToken"].trim() : null
          const resolved = yield* sarah.getOrCreateSession({
            cookieToken,
            routeSessionToken: bodyToken
          })
          const accountId = yield* resolveOptionalAccountId(req)
          const turn = yield* sarah.handleTextTurn({
            session: resolved.session,
            origin: resolveRequestOrigin(req),
            message,
            accountId,
            oidcToken: resolveVercelOidcToken(req)
          })
          return yield* jsonResponse(
            {
              ok: true,
              reply: turn.reply,
              mode: turn.mode,
              receipt: turn.receipt,
              snapshot: turn.snapshot
            },
            200,
            resolved.setCookieHeader
          )
        })
      ),

      declareRoute(SARAH_EP289_PUBLIC_ROUTE_AUTH_SPECS.executeTool, (req) =>
        Effect.gen(function* () {
          if (!isAllowedSameOrigin(req)) {
            return yield* jsonResponse({ ok: false, error: "Forbidden origin." }, 403)
          }
          const body = yield* readJsonRecord(req)
          const toolName = typeof body["toolName"] === "string" ? body["toolName"].trim() : ""
          const args =
            body["args"] && typeof body["args"] === "object" && !Array.isArray(body["args"])
              ? (body["args"] as Record<string, unknown>)
              : {}
          const cookieToken = readCookieValue(req.headers, SARAH_EP289_COOKIE_NAME)
          const bodyToken =
            typeof body["sessionToken"] === "string" ? body["sessionToken"].trim() : null
          const resolved = yield* sarah.getOrCreateSession({
            cookieToken,
            routeSessionToken: bodyToken
          })
          const principal = yield* resolveOptionalPrincipal(req)
          if (isSarahMemoryTool(toolName)) {
            const memOut = yield* executeSarahMemoryTool({
              store: memoryStoreOpt,
              accountId: principal?.accountId ?? null,
              toolName,
              args,
              conversationId: resolved.session.linkedConversationId
            })
            return yield* jsonResponse(
              {
                ok: memOut.ok,
                result: memOut.result,
                memoryView: memOut.memoryView,
                snapshot: resolved.snapshot
              },
              200,
              resolved.setCookieHeader
            )
          }
          if (isSarahCloudAgentTool(toolName)) {
            const cloudOut = yield* executeSarahCloudAgentTool({
              deps: {
                sessionHub: sessionHubOpt,
                eventStore: eventStoreOpt,
                desktopHub: desktopHubOpt,
                workerBackend: workerBackendOpt
              },
              principal: principal
                ? {
                    accountId: principal.accountId,
                    kind: principal.kind,
                    label: principal.label,
                    email: principal.email,
                    workosUserId: principal.workosUserId,
                    organizationId: principal.organizationId
                  }
                : null,
              origin: resolveRequestOrigin(req),
              toolName,
              args,
              linkedConversationId: resolved.session.linkedConversationId,
              defaultRepoSlug: resolved.session.repoCodeView?.repoSlug ?? null
            })
            if (cloudOut.linkedConversationId) {
              resolved.session.linkedConversationId = cloudOut.linkedConversationId
            }
            return yield* jsonResponse(
              {
                ok: cloudOut.ok,
                result: cloudOut.result,
                liveSessionView: cloudOut.liveSessionView,
                snapshot: {
                  ...resolved.snapshot,
                  linkedConversationId: resolved.session.linkedConversationId
                }
              },
              200,
              resolved.setCookieHeader
            )
          }
          const ghCreds = principal
            ? yield* resolveGitHubCredentialsForPrincipal(principal)
            : { connected: false as const, githubLogin: null, accessToken: null }
          const out = yield* sarah.executeToolForSession({
            session: resolved.session,
            origin: resolveRequestOrigin(req),
            accountId: principal?.accountId ?? null,
            githubAccessToken: ghCreds.accessToken,
            githubLogin: ghCreds.githubLogin,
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

      declareRoute(SARAH_EP289_PUBLIC_ROUTE_AUTH_SPECS.recordVoiceTurn, (req) =>
        Effect.gen(function* () {
          if (!isAllowedSameOrigin(req)) {
            return yield* jsonResponse({ ok: false, error: "Forbidden origin." }, 403)
          }
          const body = yield* readJsonRecord(req)
          const cookieToken = readCookieValue(req.headers, SARAH_EP289_COOKIE_NAME)
          const bodyToken =
            typeof body["sessionToken"] === "string" ? body["sessionToken"].trim() : null
          const resolved = yield* sarah.getOrCreateSession({
            cookieToken,
            routeSessionToken: bodyToken
          })
          const recorded = yield* sarah.recordCompletedVoiceTurn({
            session: resolved.session,
            userText: typeof body["userText"] === "string" ? body["userText"] : "",
            assistantText: typeof body["assistantText"] === "string" ? body["assistantText"] : "",
            userAudioWavBase64:
              typeof body["userAudioWavBase64"] === "string" ? body["userAudioWavBase64"] : null,
            userAudioSampleRateHz:
              typeof body["userAudioSampleRateHz"] === "number" ? body["userAudioSampleRateHz"] : 24_000,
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
            {
              ok: true,
              savedAudio: recorded.savedAudio,
              snapshot: recorded.snapshot
            },
            200,
            resolved.setCookieHeader
          )
        })
      ),

      declareRoute(SARAH_EP289_PUBLIC_ROUTE_AUTH_SPECS.listRecordings, (req) =>
        Effect.gen(function* () {
          const url = new URL(req.url, "http://localhost")
          const parts = url.pathname.split("/").filter(Boolean)
          const token = decodeURIComponent(parts[parts.length - 1] ?? "")
          const session = yield* sarah.resolveSessionByToken(token)
          if (!session) {
            return yield* jsonResponse({ ok: false, error: "Invalid Sarah session token." }, 404)
          }
          const archive = yield* sarah.listSessionRecordings(session)
          return yield* jsonResponse({
            ok: true,
            prospectRef: session.prospectRef,
            transcripts: archive.transcripts,
            audioRecordings: archive.audioRecordings
          })
        })
      ),

      declareRoute(SARAH_EP289_PUBLIC_ROUTE_AUTH_SPECS.downloadAudio, (req) =>
        Effect.gen(function* () {
          const url = new URL(req.url, "http://localhost")
          const parts = url.pathname.split("/").filter(Boolean)
          const audioId = decodeURIComponent(parts[parts.length - 1] ?? "")
          const token = decodeURIComponent(parts[parts.length - 2] ?? "")
          const session = yield* sarah.resolveSessionByToken(token)
          if (!session) {
            return yield* jsonResponse({ ok: false, error: "Invalid Sarah session token." }, 404)
          }
          const wav = yield* sarah.readAudioTurnWav({ session, audioId })
          if (!wav) {
            return yield* jsonResponse({ ok: false, error: "Audio recording not found." }, 404)
          }
          const total = wav.byteLength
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
                const slice = wav.subarray(start, end + 1)
                return HttpServerResponse.uint8Array(slice, {
                  status: 206,
                  headers: {
                    "content-type": "audio/wav",
                    "accept-ranges": "bytes",
                    "content-range": `bytes ${start}-${end}/${total}`,
                    "content-length": String(slice.byteLength),
                    "cache-control": "private, max-age=3600"
                  }
                })
              }
            }
          }
          return HttpServerResponse.uint8Array(wav, {
            status: 200,
            headers: {
              "content-type": "audio/wav",
              "accept-ranges": "bytes",
              "content-length": String(total),
              "cache-control": "private, max-age=3600"
            }
          })
        })
      ),

      declareRoute(SARAH_EP289_PUBLIC_ROUTE_AUTH_SPECS.downloadBrief, (req) =>
        Effect.gen(function* () {
          const url = new URL(req.url, "http://localhost")
          const parts = url.pathname.split("/").filter(Boolean)
          const token = decodeURIComponent(parts[parts.length - 1] ?? "")
          const session = yield* sarah.resolveSessionByToken(token)
          if (!session) {
            return HttpServerResponse.text("Invalid or expired Sarah session token.", {
              status: 404,
              headers: { "content-type": "text/plain; charset=utf-8", ...NO_STORE_HEADERS }
            })
          }
          const markdown = sarah.renderSessionBriefMarkdown(session)
          return HttpServerResponse.text(markdown, {
            status: 200,
            headers: {
              "content-type": "text/markdown; charset=utf-8",
              "content-disposition": `attachment; filename="openagents-sarah-ep289-brief-${session.prospectRef.slice(0, 8)}.md"`,
              ...NO_STORE_HEADERS
            }
          })
        })
      ),

      declareRoute(SARAH_EP289_PUBLIC_ROUTE_AUTH_SPECS.listGitHubRepos, (req) =>
        Effect.gen(function* () {
          const authed = yield* requireSignedInAccount(req).pipe(Effect.result)
          if (authed._tag === "Failure") {
            return yield* jsonResponse(
              { ok: false, error: authed.failure.message },
              authed.failure.status
            )
          }
          const principal = authed.success
          const creds = yield* resolveGitHubCredentialsForPrincipal(principal)
          const repos = creds.accessToken
            ? yield* Effect.promise(() => listGitHubReposForToken({ accessToken: creds.accessToken! }))
            : []
          return yield* jsonResponse({
            ok: true,
            accountId: principal.accountId,
            accountLabel: principal.label,
            email: principal.email ?? null,
            githubConnected: creds.connected,
            githubLogin: creds.githubLogin,
            repos
          })
        })
      ),

      declareRoute(SARAH_EP289_PUBLIC_ROUTE_AUTH_SPECS.analyzeRepo, (req) =>
        Effect.gen(function* () {
          if (!isAllowedSameOrigin(req)) {
            return yield* jsonResponse({ ok: false, error: "Forbidden origin." }, 403)
          }
          const authed = yield* requireSignedInAccount(req).pipe(Effect.result)
          if (authed._tag === "Failure") {
            return yield* jsonResponse(
              { ok: false, error: authed.failure.message },
              authed.failure.status
            )
          }
          const principal = authed.success
          const body = yield* readJsonRecord(req)
          const repoSlug = typeof body["repoSlug"] === "string" ? body["repoSlug"].trim() : ""
          if (!repoSlug) {
            return yield* jsonResponse({ ok: false, error: "Enter a GitHub owner/repo." }, 400)
          }
          const cookieToken = readCookieValue(req.headers, SARAH_EP289_COOKIE_NAME)
          const bodyToken =
            typeof body["sessionToken"] === "string" ? body["sessionToken"].trim() : null
          const resolved = yield* sarah.getOrCreateSession({
            cookieToken,
            routeSessionToken: bodyToken
          })
          const creds = yield* resolveGitHubCredentialsForPrincipal(principal)
          const scanned = yield* sarah.analyzeAndSyncRepository({
            session: resolved.session,
            accountId: principal.accountId,
            repoSlug,
            branch: typeof body["branch"] === "string" ? body["branch"] : null,
            focusNotes: typeof body["focusNotes"] === "string" ? body["focusNotes"] : null,
            githubAccessToken: creds.accessToken
          })
          if (!scanned.ok) {
            return yield* jsonResponse({ ok: false, error: scanned.error }, scanned.status)
          }
          return yield* jsonResponse(
            {
              ok: true,
              conversationId: scanned.conversationId,
              chatUrl: `/chat/${encodeURIComponent(scanned.conversationId)}`,
              receipt: scanned.receipt,
              workspaceMessages: scanned.workspaceMessages,
              snapshot: scanned.snapshot
            },
            200,
            resolved.setCookieHeader
          )
        })
      ),

      declareRoute(SARAH_EP289_PUBLIC_ROUTE_AUTH_SPECS.repoWorkspaceChat, (req) =>
        Effect.gen(function* () {
          if (!isAllowedSameOrigin(req)) {
            return yield* jsonResponse({ ok: false, error: "Forbidden origin." }, 403)
          }
          const authed = yield* requireSignedInAccount(req).pipe(Effect.result)
          if (authed._tag === "Failure") {
            return yield* jsonResponse(
              { ok: false, error: authed.failure.message },
              authed.failure.status
            )
          }
          const principal = authed.success
          const body = yield* readJsonRecord(req)
          const message = typeof body["message"] === "string" ? body["message"].trim() : ""
          if (!message) {
            return yield* jsonResponse({ ok: false, error: "Message is required." }, 400)
          }
          const cookieToken = readCookieValue(req.headers, SARAH_EP289_COOKIE_NAME)
          const bodyToken =
            typeof body["sessionToken"] === "string" ? body["sessionToken"].trim() : null
          const resolved = yield* sarah.getOrCreateSession({
            cookieToken,
            routeSessionToken: bodyToken
          })
          const out = yield* sarah.sendSyncedWorkspaceChat({
            session: resolved.session,
            accountId: principal.accountId,
            message
          })
          return yield* jsonResponse(
            {
              ok: true,
              conversationId: out.conversationId,
              chatUrl: `/chat/${encodeURIComponent(out.conversationId)}`,
              reply: out.reply,
              mode: out.mode,
              workspaceMessages: out.workspaceMessages,
              snapshot: out.snapshot
            },
            200,
            resolved.setCookieHeader
          )
        })
      ),

      declareRoute(SARAH_EP289_PUBLIC_ROUTE_AUTH_SPECS.getMemory, (req) =>
        Effect.gen(function* () {
          if (!isAllowedSameOrigin(req)) {
            return yield* jsonResponse({ ok: false, error: "Forbidden origin." }, 403)
          }
          const principal = yield* resolveOptionalPrincipal(req)
          const loaded = yield* loadSarahMemoryState({
            store: memoryStoreOpt,
            accountId: principal?.accountId ?? null
          })
          return yield* jsonResponse({
            ok: true,
            signedIn: Boolean(principal),
            pinnedBlock: loaded.pinnedBlock,
            morningPickup: loaded.morningPickup,
            memoryView: {
              items: loaded.items,
              morningPickup: loaded.morningPickup,
              lastAction: null,
              lastDiffPatch: null,
              updatedAtIso: new Date().toISOString()
            }
          })
        })
      ),

      declareRoute(SARAH_EP289_PUBLIC_ROUTE_AUTH_SPECS.runDream, (req) =>
        Effect.gen(function* () {
          if (!isAllowedSameOrigin(req)) {
            return yield* jsonResponse({ ok: false, error: "Forbidden origin." }, 403)
          }
          const principal = yield* resolveOptionalPrincipal(req)
          const body = yield* readJsonRecord(req)
          const cookieToken = readCookieValue(req.headers, SARAH_EP289_COOKIE_NAME)
          const bodyToken =
            typeof body["sessionToken"] === "string" ? body["sessionToken"].trim() : null
          const resolved = yield* sarah.getOrCreateSession({
            cookieToken,
            routeSessionToken: bodyToken
          })
          const rawTranscripts = Array.isArray(body["transcripts"])
            ? (body["transcripts"] as Array<Record<string, unknown>>)
                .filter(
                  (t) =>
                    (t["role"] === "user" || t["role"] === "assistant") &&
                    typeof t["text"] === "string" &&
                    t["text"].trim().length > 0
                )
                .map((t) => ({
                  role: t["role"] as "user" | "assistant",
                  text: (t["text"] as string).trim()
                }))
            : resolved.session.transcripts
          const rawSignals: Array<SarahDreamFeedbackSignal> = Array.isArray(body["feedbackSignals"])
            ? (body["feedbackSignals"] as Array<Record<string, unknown>>)
                .filter(
                  (s) =>
                    s["kind"] === "barge_in" ||
                    s["kind"] === "negative_feedback" ||
                    s["kind"] === "positive_feedback"
                )
                .map((s) => ({
                  kind: s["kind"] as SarahDreamFeedbackSignal["kind"],
                  ...(typeof s["note"] === "string" ? { note: s["note"] } : {}),
                  atMs: typeof s["atMs"] === "number" ? s["atMs"] : Date.now()
                }))
            : []
          const report = yield* runSarahDreamConsolidation({
            store: memoryStoreOpt,
            accountId: principal?.accountId ?? null,
            transcripts: rawTranscripts,
            feedbackSignals: rawSignals,
            activeRepoSlug:
              typeof body["activeRepoSlug"] === "string"
                ? body["activeRepoSlug"]
                : resolved.session.repoCodeView?.repoSlug ?? null,
            lastCommitSha:
              typeof body["lastCommitSha"] === "string"
                ? body["lastCommitSha"]
                : resolved.session.repoCodeView?.lastCommitSha ?? null,
            lastCommitMessage:
              typeof body["lastCommitMessage"] === "string"
                ? body["lastCommitMessage"]
                : resolved.session.repoCodeView?.lastCommitMessage ?? null,
            linkedConversationId: resolved.session.linkedConversationId
          })
          const refreshed = yield* loadSarahMemoryState({
            store: memoryStoreOpt,
            accountId: principal?.accountId ?? null
          })
          return yield* jsonResponse(
            {
              ok: true,
              report,
              pinnedBlock: refreshed.pinnedBlock,
              morningPickup: refreshed.morningPickup,
              memoryView: {
                items: refreshed.items,
                morningPickup: refreshed.morningPickup,
                lastAction:
                  report.revisedKeys.length > 0
                    ? `Dream updated ${report.revisedKeys.length} memories`
                    : "Dream consolidated",
                lastDiffPatch: null,
                updatedAtIso: report.ranAtIso
              }
            },
            200,
            resolved.setCookieHeader
          )
        })
      ),

      declareRoute(SARAH_EP289_PUBLIC_ROUTE_AUTH_SPECS.recordFeedback, (req) =>
        Effect.gen(function* () {
          if (!isAllowedSameOrigin(req)) {
            return yield* jsonResponse({ ok: false, error: "Forbidden origin." }, 403)
          }
          const principal = yield* resolveOptionalPrincipal(req)
          const body = yield* readJsonRecord(req)
          const kind = typeof body["kind"] === "string" ? body["kind"].trim() : ""
          const nowMs = Date.now()
          const accountId = principal?.accountId ?? null
          const operatorId = accountId ? `sarah:${accountId}` : "sarah:anon"
          const channelId = "sarah:voice"

          let harvested = false
          if (accountId && harvesterOpt._tag === "Some") {
            const harvester = harvesterOpt.value
            if (kind === "barge_in" || kind === "negative_feedback") {
              const res = yield* harvester
                .recordHumanTakeover({
                  accountId,
                  teamId: accountId,
                  operatorId,
                  scope: "user",
                  ownerKey: accountId,
                  threadRef: typeof body["sessionToken"] === "string" ? body["sessionToken"] : "sarah",
                  channelId,
                  threadContext: "sarah_voice_session",
                  operatorTurn:
                    typeof body["assistantTurn"] === "string"
                      ? body["assistantTurn"].slice(0, 400)
                      : "(voice turn)",
                  operatorTurnAtMs: nowMs - 1_000,
                  humanTakeoverMsg:
                    typeof body["userText"] === "string" && body["userText"].trim()
                      ? body["userText"].trim().slice(0, 400)
                      : kind === "barge_in"
                        ? "(interrupted mid-sentence)"
                        : "(negative feedback)",
                  humanTakeoverAtMs: nowMs,
                  surface: "sarah_voice"
                })
                .pipe(Effect.result)
              harvested = res._tag === "Success"
            } else if (kind === "ambient_checkin_dismissed" || kind === "ambient_checkin_engaged") {
              const res = yield* harvester
                .recordAmbientInterjectionOutcome({
                  accountId,
                  teamId: accountId,
                  operatorId,
                  scope: "user",
                  ownerKey: accountId,
                  channelId,
                  messageRef:
                    typeof body["messageRef"] === "string" ? body["messageRef"] : `checkin_${nowMs}`,
                  triageScore: 0.9,
                  postedAtMs: nowMs - 5_000,
                  checkedAtMs: nowMs,
                  reactionsCount: kind === "ambient_checkin_engaged" ? 1 : 0,
                  repliesCount: kind === "ambient_checkin_engaged" ? 1 : 0
                })
                .pipe(Effect.result)
              harvested = res._tag === "Success"
            }
          }

          let backoffUntilMs: number | null = null
          if (accountId && harvesterOpt._tag === "Some") {
            const st = yield* harvesterOpt.value
              .getAmbientChannelState(operatorId, channelId)
              .pipe(Effect.orElseSucceed(() => undefined))
            if (st && (st.downgradeToInternalOnly || (typeof st.backoffUntilMs === "number" && st.backoffUntilMs > nowMs))) {
              backoffUntilMs = st.backoffUntilMs ?? nowMs + 60_000
            }
          }

          let latestBriefing: { readonly id: string; readonly title: string; readonly summary: string } | null = null
          if (accountId && briefingOpt._tag === "Some" && backoffUntilMs === null) {
            const listRes = yield* briefingOpt.value
              .listBriefings(accountId, { status: "unread", limit: 1 })
              .pipe(Effect.orElseSucceed(() => null))
            const first = listRes?.items?.[0]
            if (first) {
              latestBriefing = {
                id: first.itemId,
                title: first.title,
                summary: first.summary.slice(0, 220)
              }
            }
          }

          return yield* jsonResponse({
            ok: true,
            harvested,
            ambientAllowed: backoffUntilMs === null,
            backoffUntilMs,
            latestBriefing
          })
        })
      )
    ]
  })
)
