/**
 * Node.js HTTP/2 APNs upstream dispatcher & Cloud Run environment bootstrap for
 * the zero-storage, mutual-blindness E2EE push relay (`notify.openagents.com`, `#15036`).
 *
 * Isolated under `src/node/` so `@openagentsinc/shared/notify-relay.ts` remains 100%
 * browser/WKWebView/Worker-isomorphic with zero `node:*` built-in imports.
 */
import * as http2 from "node:http2"
import {
  createFcmHttpV1Dispatcher,
  handleStatelessNotifyRelayRequest,
  normalizeApnsCollapseId,
  parseNotifySealKey32,
  PROVIDER_TOKEN_CACHE_TTL_MS,
  signApnsProviderJwtEs256,
  type ApnsTokenProviderConfig,
  type NotifyUpstreamDeliveryOutcome,
  type NotifyUpstreamDispatcher,
  type StatelessNotifyRelayOptions
} from "../notify-relay.ts"
import { utf8Encode } from "../sha256.ts"

export * from "../notify-relay.ts"

export function createApnsHttp2Dispatcher(config: ApnsTokenProviderConfig): NotifyUpstreamDispatcher {
  const bundleId = config.bundleId?.trim() || "com.openagents.psioniccode"
  const prodOrigin = (config.productionOrigin?.trim() || "https://api.push.apple.com").replace(
    /\/+$/u,
    ""
  )
  const sandboxOrigin = (
    config.sandboxOrigin?.trim() || "https://api.sandbox.push.apple.com"
  ).replace(/\/+$/u, "")
  const timeoutMs = Math.max(1_000, config.requestTimeoutMs ?? 10_000)

  let cachedJwt: { readonly token: string; readonly expiresAtMs: number } | undefined
  const sessions = new Map<string, http2.ClientHttp2Session>()

  const getJwt = async (nowMs: number): Promise<string> => {
    if (cachedJwt && cachedJwt.expiresAtMs > nowMs) {
      return cachedJwt.token
    }
    const token = await signApnsProviderJwtEs256({
      keyId: config.keyId.trim(),
      teamId: config.teamId.trim(),
      privateKeyPem: config.privateKeyPem,
      issuedAtSec: Math.floor(nowMs / 1000)
    })
    cachedJwt = { token, expiresAtMs: nowMs + PROVIDER_TOKEN_CACHE_TTL_MS }
    return token
  }

  const getSession = async (origin: string): Promise<http2.ClientHttp2Session> => {
    const existing = sessions.get(origin)
    if (existing && !existing.closed && !existing.destroyed) {
      return existing
    }
    sessions.delete(origin)
    const session = http2.connect(
      origin,
      config.ca !== undefined
        ? { ca: Buffer.from(typeof config.ca === "string" ? utf8Encode(config.ca) : config.ca) }
        : {}
    )
    session.on("error", () => {
      sessions.delete(origin)
      try {
        session.destroy()
      } catch {
        // Ignore cleanup errors
      }
    })
    session.on("close", () => {
      if (sessions.get(origin) === session) {
        sessions.delete(origin)
      }
    })
    session.unref?.()
    sessions.set(origin, session)
    return session
  }

  return {
    async deliver({ claims, envelope, apnsAlert, nowMs }): Promise<NotifyUpstreamDeliveryOutcome> {
      const origin = claims.e === "sandbox" ? sandboxOrigin : prodOrigin
      const isSilent = apnsAlert === null || envelope.silent === true || envelope.kind === "clear"
      const collapseHeader = normalizeApnsCollapseId(envelope.collapseId)
      let jwt: string
      try {
        jwt = await getJwt(nowMs)
      } catch {
        return { ok: false, status: 502, error: "apns_jwt_sign_failed" }
      }

      const apnsPayload = isSilent
        ? {
            aps: { "content-available": 1 },
            psionic: envelope
          }
        : {
            aps: {
              alert: {
                title: apnsAlert.title,
                body: apnsAlert.body
              },
              "mutable-content": 1,
              sound: "default"
            },
            psionic: envelope
          }
      const bodyBytes = Buffer.from(JSON.stringify(apnsPayload), "utf8")
      const priority = isSilent ? "5" : envelope.priority === "normal" ? "5" : "10"
      const expirationSec = Math.floor(nowMs / 1000) + (isSilent ? 3600 : 86400)

      let session: http2.ClientHttp2Session
      try {
        session = await getSession(origin)
      } catch {
        return { ok: false, status: 502, error: "apns_connect_failed" }
      }

      return await new Promise<NotifyUpstreamDeliveryOutcome>((resolve) => {
        let settled = false
        const finish = (res: NotifyUpstreamDeliveryOutcome): void => {
          if (settled) return
          settled = true
          resolve(res)
        }

        const headers: Record<string, string | number> = {
          ":method": "POST",
          ":path": `/3/device/${encodeURIComponent(claims.t)}`,
          authorization: `bearer ${jwt}`,
          "apns-topic": bundleId,
          "apns-push-type": isSilent ? "background" : "alert",
          "apns-priority": priority,
          "apns-expiration": String(expirationSec),
          "content-type": "application/json",
          "content-length": bodyBytes.byteLength
        }
        if (collapseHeader) {
          headers["apns-collapse-id"] = collapseHeader
        }

        let reqStream: http2.ClientHttp2Stream
        try {
          reqStream = session.request(headers)
        } catch {
          sessions.delete(origin)
          finish({ ok: false, status: 502, error: "apns_request_failed" })
          return
        }

        let statusCode = 0
        const chunks: Array<Buffer> = []
        reqStream.setTimeout(timeoutMs, () => {
          reqStream.close()
          finish({ ok: false, status: 502, error: "apns_timeout" })
        })
        reqStream.on("response", (respHeaders) => {
          const rawStatus = respHeaders[":status"]
          statusCode = typeof rawStatus === "number" ? rawStatus : Number(rawStatus ?? 0)
        })
        reqStream.on("data", (chunk: Buffer | string) => {
          chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk)
        })
        reqStream.on("error", () => {
          finish({ ok: false, status: 502, error: "apns_stream_error" })
        })
        reqStream.on("end", () => {
          if (statusCode >= 200 && statusCode < 300) {
            finish({ ok: true, status: 202 })
            return
          }
          if (statusCode === 410 || statusCode === 400) {
            let reason = "apns_rejected"
            try {
              const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { reason?: string }
              if (typeof parsed.reason === "string" && /^[A-Za-z0-9_-]{1,64}$/u.test(parsed.reason)) {
                reason = parsed.reason
              }
            } catch {
              // Ignore body parse errors; never echo raw upstream payload
            }
            if (statusCode === 410 || reason === "BadDeviceToken" || reason === "Unregistered") {
              finish({ ok: false, status: 410, error: reason })
              return
            }
            finish({ ok: false, status: 400, error: reason })
            return
          }
          if (statusCode === 429) {
            finish({ ok: false, status: 429, error: "apns_rate_limited" })
            return
          }
          finish({ ok: false, status: 502, error: `apns_http_${statusCode || 0}` })
        })

        reqStream.end(bodyBytes)
      })
    },
    async close(): Promise<void> {
      const active = [...sessions.values()]
      sessions.clear()
      await Promise.all(
        active.map(
          (s) =>
            new Promise<void>((r) => {
              if (s.closed || s.destroyed) {
                r()
                return
              }
              s.close(() => r())
            })
        )
      )
    }
  }
}

export function createStatelessNotifyRelayFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  extra?: {
    readonly fetchImpl?: typeof fetch | undefined
    readonly apnsCa?: string | Uint8Array | undefined
    readonly now?: (() => number) | undefined
  }
): {
  readonly options: StatelessNotifyRelayOptions
  readonly handle: (request: Request) => Promise<Response>
  readonly close: () => Promise<void>
} {
  const rawSeal = (env["SEAL_KEY"] ?? env["OA_NOTIFY_SEAL_KEY"] ?? "").trim()
  if (!rawSeal) {
    throw new Error("Missing required SEAL_KEY (or OA_NOTIFY_SEAL_KEY) environment variable")
  }
  const sealKey = parseNotifySealKey32(rawSeal)
  const rawPrev = (env["SEAL_KEY_PREVIOUS"] ?? env["OA_NOTIFY_SEAL_KEY_PREVIOUS"] ?? "").trim()
  const sealKeyPrevious =
    rawPrev && rawPrev !== rawSeal ? parseNotifySealKey32(rawPrev) : undefined

  const apnsKeyId = env["OA_APNS_KEY_ID"]?.trim()
  const apnsTeamId = env["OA_APNS_TEAM_ID"]?.trim()
  const apnsPrivateKey = env["OA_APNS_PRIVATE_KEY_P8"]?.trim()
  const apnsDispatcher =
    apnsKeyId && apnsTeamId && apnsPrivateKey
      ? createApnsHttp2Dispatcher({
          keyId: apnsKeyId,
          teamId: apnsTeamId,
          privateKeyPem: apnsPrivateKey,
          bundleId: env["OA_APNS_TOPIC"]?.trim() || env["OA_APNS_BUNDLE_ID"]?.trim(),
          productionOrigin: env["OA_APNS_PRODUCTION_ORIGIN"]?.trim(),
          sandboxOrigin: env["OA_APNS_SANDBOX_ORIGIN"]?.trim(),
          ca: extra?.apnsCa
        })
      : undefined

  let fcmProjectId = env["OA_FCM_PROJECT_ID"]?.trim()
  let fcmClientEmail = env["OA_FCM_CLIENT_EMAIL"]?.trim()
  let fcmPrivateKey = env["OA_FCM_PRIVATE_KEY"]?.trim()
  let fcmTokenUri = env["OA_FCM_TOKEN_URI"]?.trim()
  const fcmSaJson = env["OA_FCM_SERVICE_ACCOUNT_JSON"]?.trim()
  if (fcmSaJson) {
    const parsedSa = JSON.parse(fcmSaJson) as {
      project_id?: string
      client_email?: string
      private_key?: string
      token_uri?: string
    }
    fcmProjectId = fcmProjectId || parsedSa.project_id?.trim()
    fcmClientEmail = fcmClientEmail || parsedSa.client_email?.trim()
    fcmPrivateKey = fcmPrivateKey || parsedSa.private_key?.trim()
    fcmTokenUri = fcmTokenUri || parsedSa.token_uri?.trim()
  }

  const fcmDispatcher =
    fcmProjectId && fcmClientEmail && fcmPrivateKey
      ? createFcmHttpV1Dispatcher({
          projectId: fcmProjectId,
          clientEmail: fcmClientEmail,
          privateKeyPem: fcmPrivateKey,
          tokenUri: fcmTokenUri,
          apiOrigin: env["OA_FCM_API_ORIGIN"]?.trim(),
          fetchImpl: extra?.fetchImpl
        })
      : undefined

  const relayOptions: StatelessNotifyRelayOptions = {
    sealKey,
    sealKeyPrevious,
    apnsDispatcher,
    fcmDispatcher,
    requireConfiguredUpstream: true,
    now: extra?.now
  }

  return {
    options: relayOptions,
    handle: (request: Request) => handleStatelessNotifyRelayRequest(request, relayOptions),
    close: async () => {
      await apnsDispatcher?.close?.()
    }
  }
}
