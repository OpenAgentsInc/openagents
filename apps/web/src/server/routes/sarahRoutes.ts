import { Effect } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import { GEMINI_LIVE_DEFAULT_VOICE, VOICE_PRESETS } from "@openagentsinc/voice/contracts"
import { SarahHostedBroker } from "../hosted/HostedSeams.ts"
import { SARAH_PROSPECT_COOKIE_NAME, SarahFunnelService } from "../SarahFunnelService.ts"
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
    // Same-origin fetch from SSR/tests without explicit cross-origin header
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
            voiceName: requestedVoice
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
              authToken: minted.authToken,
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
            message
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
      )
    ]
  })
)
