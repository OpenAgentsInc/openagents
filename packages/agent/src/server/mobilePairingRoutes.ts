/**
 * Phase-1 Mobile Pairing, Media File Ticket, and Multi-Harness Catalog HTTP Routes.
 *
 * Pure Web `Request -> Promise<Response | null>` / Effect-safe route handlers
 * (`0` interior `Effect.run*` calls, `0` cloud URLs).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Semaphore from "effect/Semaphore"
import { HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  BrowserPreviewTunnelCoordinator,
  PREVIEW_CSP_HEADER
} from "./browserPreviewTunnel.ts"
import {
  buildCatalogContinuationPrompt,
  type ExternalHarnessCatalog,
  type ExternalHarnessName
} from "./externalHarnessCatalog.ts"
import { resolveCatalogNativeDriverSpec } from "./drivers/index.ts"
import {
  discoverHostCandidateUrls,
  issueSessionFileTicket,
  resolveDefaultServicePort,
  sanitizePairingHostName,
  shouldRedirectConnectPreview,
  verifyServerBearerToken,
  verifySessionFileTicket,
  type HostPairingCoordinator,
  type PairingCandidateUrl
} from "./pairingAuth.ts"
import { SessionHost } from "./sessionHost.ts"
import { confineSessionFileOrUploadPath } from "./mobileAttachmentUpload.ts"
import {
  validateMobileClientMcpInvocation,
  type MobileClientMcpBroker
} from "./mobileClientMcp.ts"
import { handleAuthenticatedMobileWorkbenchRoutesEffect } from "./mobileWorkbenchRoutes.ts"
import type { FenixCowfsWorkspace } from "../fenix/fenixCowfs.ts"
import type { FenixNamespace } from "../fenix/fenixPolicy.ts"
import { tryDecodeUriSegment } from "./mobileWorkspaceRoutes.ts"
import {
  extractTrustedGatewayRemoteIp,
  verifySameOwnerTailnetPeer,
  type TailscaleJsonRunner
} from "./tailnetAdmission.ts"

const MOBILE_ALLOWED_ORIGINS = new Set([
  "psionic://app",
  "http://127.0.0.1:5184",
  "http://localhost:5184"
])

const nativeResumeLocksByCatalog = new WeakMap<
  ExternalHarnessCatalog,
  Map<string, Semaphore.Semaphore>
>()

function getNativeResumeSemaphore(
  catalog: ExternalHarnessCatalog,
  resumeKey: string
): Semaphore.Semaphore {
  let map = nativeResumeLocksByCatalog.get(catalog)
  if (!map) {
    map = new Map()
    nativeResumeLocksByCatalog.set(catalog, map)
  }
  let sem = map.get(resumeKey)
  if (!sem) {
    if (map.size >= 512) {
      const oldestKey = map.keys().next().value
      if (oldestKey !== undefined) map.delete(oldestKey)
    }
    sem = Semaphore.makeUnsafe(1)
    map.set(resumeKey, sem)
  }
  return sem
}

function computeNativeResumeSessionId(
  harness: ExternalHarnessName,
  externalSessionId: string
): string {
  const digest = crypto
    .createHash("sha256")
    .update(`${harness}:${externalSessionId}`)
    .digest("hex")
    .slice(0, 20)
  return `ses_ext_${digest}`
}

export function getMobileCorsHeaders(originHeader: string | undefined): Record<string, string> {
  const origin = originHeader?.trim()
  if (!origin || !MOBILE_ALLOWED_ORIGINS.has(origin)) {
    return {}
  }
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET, HEAD, POST, PATCH, DELETE, OPTIONS",
    "access-control-allow-headers":
      "authorization, content-type, accept, x-psionic-directory, x-psionic-redeem, x-psionic-challenge, range",
    "access-control-expose-headers": "x-psionic-host-key, x-psionic-host-proof, x-psionic-server-id",
    "access-control-max-age": "86400",
    vary: "Origin"
  }
}

function resolveMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase()
  switch (ext) {
    case ".png":
      return "image/png"
    case ".jpg":
    case ".jpeg":
      return "image/jpeg"
    case ".webp":
      return "image/webp"
    case ".gif":
      return "image/gif"
    case ".svg":
      return "image/svg+xml"
    case ".mp4":
      return "video/mp4"
    case ".webm":
      return "video/webm"
    case ".pdf":
      return "application/pdf"
    case ".json":
      return "application/json; charset=utf-8"
    default:
      return "text/plain; charset=utf-8"
  }
}

export interface MobilePairingRouteConfig {
  readonly masterSecret: string | undefined
  readonly coordinator: HostPairingCoordinator
  readonly catalog: ExternalHarnessCatalog
  readonly previewCoordinator?: BrowserPreviewTunnelCoordinator | undefined
  readonly getForbiddenPreviewPorts?: (() => Iterable<number>) | undefined
  readonly clientMcp?: MobileClientMcpBroker | undefined
  readonly defaultPort?: number | undefined
  readonly defaultDirectory?: string | undefined
  readonly extraCandidateUrls?: ReadonlyArray<PairingCandidateUrl> | undefined
  readonly pairingStateDir?: string | undefined
  readonly uploadsRoot?: string | undefined
  readonly tailnetWhoisRunner?: TailscaleJsonRunner | undefined
  readonly fenixWorkspace?: FenixCowfsWorkspace | undefined
  readonly fenixNamespace?: FenixNamespace | undefined
  readonly driverCommandOverrides?: Readonly<
    Partial<
      Record<
        ExternalHarnessName,
        {
          readonly command: string
          readonly args?: ReadonlyArray<string> | undefined
        }
      >
    >
  > | undefined
}

export const handlePublicMobileRoutesEffect = (
  cfg: MobilePairingRouteConfig
): Effect.Effect<
  HttpServerResponse.HttpServerResponse | null,
  never,
  HttpServerRequest.HttpServerRequest | SessionHost
> =>
  Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest
    const host = yield* SessionHost
    const nowMs = yield* Clock.currentTimeMillis
    const cors = getMobileCorsHeaders(req.headers["origin"])
    const urlObj = new URL(req.url, "http://127.0.0.1")
    const pathname = urlObj.pathname

    if (req.method === "OPTIONS" && Object.keys(cors).length > 0) {
      return HttpServerResponse.empty({ status: 204, headers: cors })
    }

    // Pre-auth Ed25519 host-proof probe (`GET /api/health` with `X-Psionic-Challenge` and no `Authorization`)
    // so Share Extensions / mobile clients can verify host identity BEFORE sending any bearer token.
    if (
      (pathname === "/api/health" || pathname === "/health") &&
      (req.method === "GET" || req.method === "HEAD") &&
      Boolean(req.headers["x-psionic-challenge"]?.trim()) &&
      !req.headers["authorization"]
    ) {
      const proofHeaders = cfg.coordinator.createHealthProofHeaders({
        serverId: host.serverId,
        challengeHeader: req.headers["x-psionic-challenge"],
        nowMs
      })
      return HttpServerResponse.jsonUnsafe(
        { ok: true, id: host.serverId },
        { status: 200, headers: { "cache-control": "no-store", ...proofHeaders, ...cors } }
      )
    }

    // 1. Preview-bot-safe `GET /auth/connect/:code` (`OPC-17`)
    if (pathname.startsWith("/auth/connect/") && (req.method === "GET" || req.method === "HEAD")) {
      const decodedCode = tryDecodeUriSegment(pathname.slice("/auth/connect/".length))
      if (decodedCode === null) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "InvalidRequestError", message: "Malformed percent-encoded pairing code" },
          { status: 400, headers: { "cache-control": "no-store", ...cors } }
        )
      }
      const rawCode = decodedCode.trim()
      if (!rawCode) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "InvalidRequestError", message: "Missing pairing code" },
          { status: 400, headers: { "cache-control": "no-store", ...cors } }
        )
      }
      if (shouldRedirectConnectPreview(req.headers["accept"], req.headers["x-psionic-redeem"])) {
        return HttpServerResponse.empty({
          status: 302,
          headers: {
            location: `/#pair=${encodeURIComponent(rawCode)}`,
            "cache-control": "no-store",
            ...cors
          }
        })
      }
      const offer = cfg.coordinator.peekOffer(rawCode, nowMs)
      if (!offer) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "NotFoundError", message: "Pairing code is invalid, expired, or already redeemed" },
          { status: 404, headers: { "cache-control": "no-store", ...cors } }
        )
      }
      return HttpServerResponse.jsonUnsafe(
        {
          ok: true,
          hostId: offer.hostId,
          hostName: offer.hostName,
          hostPublicKeySpki: offer.hostPublicKeySpki,
          confirmationCode: offer.confirmationCode,
          expiresAt: offer.expiresAt,
          candidateUrls: offer.candidateUrls
        },
        { status: 200, headers: { "cache-control": "no-store", ...cors } }
      )
    }

    // 1.5. Zero-code Tailnet discovery & same-owner auto-pair (`GET /auth/tailnet-status`, `POST /auth/tailnet-pair`)
    if (pathname === "/auth/tailnet-status" && (req.method === "GET" || req.method === "HEAD")) {
      const gwPortRaw = req.headers["x-psionic-gateway-port"]
      const port =
        typeof gwPortRaw === "string" && /^\d+$/.test(gwPortRaw.trim())
          ? Number.parseInt(gwPortRaw.trim(), 10)
          : (cfg.defaultPort ?? resolveDefaultServicePort())
      const candidateUrls = discoverHostCandidateUrls({
        port,
        extraUrls: cfg.extraCandidateUrls,
        nowMs
      })
      const callerIp = extractTrustedGatewayRemoteIp(req.headers)
      const decision = yield* Effect.promise(() =>
        verifySameOwnerTailnetPeer(callerIp, {
          runTailscaleJson: cfg.tailnetWhoisRunner
        })
      )
      return HttpServerResponse.jsonUnsafe(
        {
          ok: true,
          hostId: host.serverId,
          hostName: sanitizePairingHostName(os.hostname()),
          version: host.version,
          candidateUrls,
          tailnetUrls: candidateUrls.filter((c) => c.kind === "tailscale").map((c) => c.url),
          tailnetAdmitted: decision.ok,
          ...(decision.ok ? {} : { refused: decision.refused })
        },
        { status: 200, headers: { "cache-control": "no-store", ...cors } }
      )
    }

    if (pathname === "/auth/tailnet-pair" && req.method === "POST") {
      if (!cfg.masterSecret) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "UnauthorizedServerError", message: "Server token is required for pairing" },
          { status: 401, headers: { "cache-control": "no-store", ...cors } }
        )
      }
      const callerIp = extractTrustedGatewayRemoteIp(req.headers)
      const decision = yield* Effect.promise(() =>
        verifySameOwnerTailnetPeer(callerIp, {
          runTailscaleJson: cfg.tailnetWhoisRunner
        })
      )
      if (!decision.ok) {
        return HttpServerResponse.jsonUnsafe(
          {
            ok: false,
            _tag: "ForbiddenError",
            refused: decision.refused,
            message: decision.message
          },
          { status: 403, headers: { "cache-control": "no-store", ...cors } }
        )
      }
      let body: Record<string, unknown> = {}
      const abOpt = yield* req.arrayBuffer.pipe(Effect.option)
      if (abOpt._tag === "Some" && abOpt.value.byteLength > 0) {
        try {
          body = JSON.parse(Buffer.from(abOpt.value).toString("utf8")) as Record<string, unknown>
        } catch {
          return HttpServerResponse.jsonUnsafe(
            { _tag: "InvalidRequestError", message: "Malformed JSON body" },
            { status: 400, headers: { "cache-control": "no-store", ...cors } }
          )
        }
      }
      const gwPortRaw = req.headers["x-psionic-gateway-port"]
      const port =
        typeof gwPortRaw === "string" && /^\d+$/.test(gwPortRaw.trim())
          ? Number.parseInt(gwPortRaw.trim(), 10)
          : (cfg.defaultPort ?? resolveDefaultServicePort())
      const candidateUrls = discoverHostCandidateUrls({
        port,
        extraUrls: cfg.extraCandidateUrls,
        nowMs
      })
      const offer = cfg.coordinator.mintOffer({
        hostId: host.serverId,
        candidateUrls,
        nowMs
      })
      const requestedName =
        typeof body["deviceName"] === "string" && body["deviceName"].trim().length > 0
          ? body["deviceName"].trim()
          : decision.nodeName
      const redeemed = cfg.coordinator.redeemOffer({
        code: offer.code,
        masterSecret: cfg.masterSecret,
        serverId: host.serverId,
        version: host.version,
        deviceName: requestedName,
        pushNotifyUrl: typeof body["pushNotifyUrl"] === "string" ? body["pushNotifyUrl"] : undefined,
        pushPublicKey: typeof body["pushPublicKey"] === "string" ? body["pushPublicKey"] : undefined,
        nowMs
      })
      if (!redeemed.ok) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "InvalidRequestError", message: redeemed.message },
          { status: redeemed.status, headers: { "cache-control": "no-store", ...cors } }
        )
      }
      return HttpServerResponse.jsonUnsafe(redeemed, {
        status: 200,
        headers: { "cache-control": "no-store", ...cors }
      })
    }

    // 2. Single-winner atomic `POST /api/pair/redeem`
    if (
      (pathname === "/api/pair/redeem" || pathname === "/pair/redeem") &&
      req.method === "POST"
    ) {
      if (!cfg.masterSecret) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "UnauthorizedServerError", message: "Server token is required for pairing" },
          { status: 401, headers: { "cache-control": "no-store", ...cors } }
        )
      }
      const abOpt = yield* req.arrayBuffer.pipe(Effect.option)
      if (abOpt._tag === "None") {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "InvalidRequestError", message: "Invalid JSON body" },
          { status: 400, headers: { "cache-control": "no-store", ...cors } }
        )
      }
      let body: Record<string, unknown>
      try {
        body = JSON.parse(Buffer.from(abOpt.value).toString("utf8")) as Record<string, unknown>
      } catch {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "InvalidRequestError", message: "Malformed JSON body" },
          { status: 400, headers: { "cache-control": "no-store", ...cors } }
        )
      }
      const code = typeof body["code"] === "string" ? body["code"] : ""
      if (!code.trim()) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "InvalidRequestError", field: "code", message: "Pairing code is required" },
          { status: 400, headers: { "cache-control": "no-store", ...cors } }
        )
      }
      const redeemed = cfg.coordinator.redeemOffer({
        code,
        masterSecret: cfg.masterSecret,
        serverId: host.serverId,
        version: host.version,
        deviceName: typeof body["deviceName"] === "string" ? body["deviceName"] : undefined,
        pushNotifyUrl: typeof body["pushNotifyUrl"] === "string" ? body["pushNotifyUrl"] : undefined,
        pushPublicKey: typeof body["pushPublicKey"] === "string" ? body["pushPublicKey"] : undefined,
        nowMs
      })
      if (!redeemed.ok) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "InvalidRequestError", message: redeemed.message },
          { status: redeemed.status, headers: { "cache-control": "no-store", ...cors } }
        )
      }
      return HttpServerResponse.jsonUnsafe(redeemed, {
        status: 200,
        headers: { "cache-control": "no-store", ...cors }
      })
    }

    // 3. 1-hour exact-path media file streaming (`GET /api/session/:id/file?path=...&ticket=psf1...`)
    const fileMatch = /^\/(?:api\/)?session\/([^/]+)\/file$/.exec(pathname)
    if (fileMatch && (req.method === "GET" || req.method === "HEAD")) {
      const sessionId = tryDecodeUriSegment(fileMatch[1]!)
      if (sessionId === null) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "InvalidRequestError", message: "Malformed percent-encoded session ID" },
          { status: 400, headers: cors }
        )
      }
      const reqPath = urlObj.searchParams.get("path") ?? ""
      const ticket = urlObj.searchParams.get("ticket") ?? undefined
      const sessionOpt = yield* host.getSession(sessionId).pipe(Effect.option)
      if (sessionOpt._tag === "None") {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "SessionNotFoundError", sessionID: sessionId, message: "Session not found" },
          { status: 404, headers: cors }
        )
      }
      const realPath = confineSessionFileOrUploadPath(
        sessionOpt.value.cwd,
        sessionId,
        reqPath,
        cfg.uploadsRoot
      )
      if (!realPath) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "InvalidRequestError", message: "Requested file is outside session workspace" },
          { status: 403, headers: cors }
        )
      }
      if (cfg.masterSecret) {
        const bearerOk = verifyServerBearerToken({
          authorizationHeaderOrToken: req.headers["authorization"],
          masterSecret: cfg.masterSecret,
          nowMs,
          revokedDeviceIds: cfg.coordinator.getRevokedDeviceIds()
        }).ok
        const ticketOk = verifySessionFileTicket({
          ticket,
          masterSecret: cfg.masterSecret,
          sessionId,
          exactPath: realPath,
          nowMs
        })
        if (!bearerOk && !ticketOk) {
          return HttpServerResponse.jsonUnsafe(
            { _tag: "UnauthorizedServerError", message: "Valid file ticket or bearer token required" },
            { status: 401, headers: cors }
          )
        }
      }
      const fullBuf = fs.readFileSync(realPath)
      const mime = resolveMimeType(realPath)
      const rangeHeader = req.headers["range"]
      if (rangeHeader && rangeHeader.startsWith("bytes=")) {
        const [startStr, endStr] = rangeHeader.slice(6).split("-")
        const start = Number.parseInt(startStr ?? "0", 10)
        const end = endStr ? Number.parseInt(endStr, 10) : fullBuf.byteLength - 1
        if (
          Number.isInteger(start) &&
          Number.isInteger(end) &&
          start >= 0 &&
          end >= start &&
          end < fullBuf.byteLength
        ) {
          const slice = fullBuf.subarray(start, end + 1)
          return HttpServerResponse.uint8Array(slice, {
            status: 206,
            contentType: mime,
            headers: {
              "accept-ranges": "bytes",
              "content-range": `bytes ${start}-${end}/${fullBuf.byteLength}`,
              "cache-control": "private, max-age=300",
              ...cors
            }
          })
        }
      }
      return HttpServerResponse.uint8Array(fullBuf, {
        status: 200,
        contentType: mime,
        headers: {
          "accept-ranges": "bytes",
          "cache-control": "private, max-age=300",
          ...cors
        }
      })
    }

    // 4. Single-use 30s localhost dev-server preview bootstrap (`GET /api/browser-tunnel?ticket=...`)
    if (
      (pathname === "/api/browser-tunnel" || pathname === "/browser-tunnel") &&
      (req.method === "GET" || req.method === "HEAD")
    ) {
      if (!cfg.masterSecret || !cfg.previewCoordinator) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "UnauthorizedServerError", message: "Server token is required for preview tunnel" },
          { status: 401, headers: { "cache-control": "no-store", ...cors } }
        )
      }
      const ticket = urlObj.searchParams.get("ticket") ?? undefined
      const isSecureOrigin =
        urlObj.protocol === "https:" ||
        (req.headers["origin"] ?? "").toLowerCase().startsWith("https://") ||
        (req.headers["x-forwarded-proto"] ?? "").toLowerCase() === "https"
      const gwPortRaw = req.headers["x-psionic-gateway-port"]
      const gwPort =
        typeof gwPortRaw === "string" && /^\d+$/.test(gwPortRaw.trim())
          ? Number.parseInt(gwPortRaw.trim(), 10)
          : undefined
      const forbiddenPorts = new Set<number>(cfg.getForbiddenPreviewPorts?.() ?? [])
      if (gwPort !== undefined && gwPort > 0 && gwPort <= 65535) {
        forbiddenPorts.add(gwPort)
      }
      const redeemed = cfg.previewCoordinator.redeemTicket({
        ticket,
        masterSecret: cfg.masterSecret,
        forbiddenPorts,
        isSecureOrigin,
        nowMs
      })
      if (!redeemed.ok) {
        return HttpServerResponse.jsonUnsafe(
          {
            _tag:
              redeemed.status === 403
                ? "NonLoopbackForbiddenError"
                : "InvalidRequestError",
            message: redeemed.message
          },
          {
            status: redeemed.status,
            headers: {
              "cache-control": "no-store",
              "content-security-policy": PREVIEW_CSP_HEADER,
              ...cors
            }
          }
        )
      }
      return HttpServerResponse.empty({
        status: 302,
        headers: {
          location: redeemed.redirectLocation,
          "set-cookie": redeemed.setCookieHeader,
          "cache-control": "no-store",
          "content-security-policy": PREVIEW_CSP_HEADER,
          ...cors
        }
      })
    }

    return null
  })

export const handleAuthenticatedMobileRoutesEffect = (
  cfg: MobilePairingRouteConfig,
  callerKind: "local_owner" | "paired_remote",
  pairedPrincipal?: {
    readonly deviceId: string
    readonly expiresAtMs: number
  }
): Effect.Effect<
  HttpServerResponse.HttpServerResponse | null,
  never,
  HttpServerRequest.HttpServerRequest | SessionHost
> =>
  Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest
    const host = yield* SessionHost
    const nowMs = yield* Clock.currentTimeMillis
    const cors = getMobileCorsHeaders(req.headers["origin"])
    const urlObj = new URL(req.url, "http://127.0.0.1")
    const pathname = urlObj.pathname

    // Enforce `pairedRequest` (`OPC-16`): remote paired devices cannot mint pair codes, revoke, or shut down!
    if (
      callerKind === "paired_remote" &&
      (pathname === "/api/shutdown" ||
        pathname === "/shutdown" ||
        pathname === "/api/pair" ||
        pathname === "/api/pair/revoke" ||
        pathname === "/api/pair/devices")
    ) {
      return HttpServerResponse.jsonUnsafe(
        {
          _tag: "NonLoopbackForbiddenError",
          url: req.url,
          message: "Owner-only server management endpoint is forbidden for paired remote tokens"
        },
        { status: 403, headers: cors }
      )
    }

    // `POST /api/pair/push` (`paired_remote` token rotation of sealed notify URL + P-256 public key)
    if ((pathname === "/api/pair/push" || pathname === "/pair/push") && req.method === "POST") {
      if (callerKind !== "paired_remote" || !pairedPrincipal) {
        return HttpServerResponse.jsonUnsafe(
          {
            _tag: "NonLoopbackForbiddenError",
            url: req.url,
            message: "POST /api/pair/push requires a paired_remote session token"
          },
          { status: 403, headers: { "cache-control": "no-store", ...cors } }
        )
      }
      const abOpt = yield* req.arrayBuffer.pipe(Effect.option)
      if (abOpt._tag === "None" || abOpt.value.byteLength === 0) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "InvalidRequestError", message: "Expected JSON body" },
          { status: 400, headers: { "cache-control": "no-store", ...cors } }
        )
      }
      let body: Record<string, unknown>
      try {
        body = JSON.parse(Buffer.from(abOpt.value).toString("utf8")) as Record<string, unknown>
      } catch {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "InvalidRequestError", message: "Malformed JSON body" },
          { status: 400, headers: { "cache-control": "no-store", ...cors } }
        )
      }
      if (typeof body !== "object" || body === null || Array.isArray(body)) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "InvalidRequestError", message: "Expected JSON object body" },
          { status: 400, headers: { "cache-control": "no-store", ...cors } }
        )
      }
      const rawUrl = body["pushNotifyUrl"]
      const rawPub = body["pushPublicKey"]
      if (
        (rawUrl !== undefined && rawUrl !== null && typeof rawUrl !== "string") ||
        (rawPub !== undefined && rawPub !== null && typeof rawPub !== "string")
      ) {
        return HttpServerResponse.jsonUnsafe(
          {
            _tag: "InvalidRequestError",
            message: "pushNotifyUrl and pushPublicKey must be strings"
          },
          { status: 400, headers: { "cache-control": "no-store", ...cors } }
        )
      }
      const updated = cfg.coordinator.updateDevicePushRegistration({
        deviceId: pairedPrincipal.deviceId,
        pushNotifyUrl: typeof rawUrl === "string" ? rawUrl : undefined,
        pushPublicKey: typeof rawPub === "string" ? rawPub : undefined,
        expiresAtMs: pairedPrincipal.expiresAtMs,
        nowMs
      })
      if (!updated.ok) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "InvalidRequestError", message: updated.message },
          { status: updated.status, headers: { "cache-control": "no-store", ...cors } }
        )
      }
      return HttpServerResponse.jsonUnsafe(
        {
          ok: true,
          deviceId: updated.deviceId,
          updatedAt: updated.updatedAt
        },
        { status: 200, headers: { "cache-control": "no-store", ...cors } }
      )
    }

    // 1. `POST /api/pair` (`local_owner` only)
    if (pathname === "/api/pair" && req.method === "POST") {
      let body: Record<string, unknown> = {}
      const abOpt = yield* req.arrayBuffer.pipe(Effect.option)
      if (abOpt._tag === "Some" && abOpt.value.byteLength > 0) {
        try {
          body = JSON.parse(Buffer.from(abOpt.value).toString("utf8")) as Record<string, unknown>
        } catch {
          return HttpServerResponse.jsonUnsafe(
            { _tag: "InvalidRequestError", message: "Invalid JSON body" },
            { status: 400, headers: cors }
          )
        }
      }
      const reqUrls = Array.isArray(body["extraUrls"])
        ? body["extraUrls"].filter((u): u is string => typeof u === "string")
        : []
      const port =
        typeof body["port"] === "number" && Number.isInteger(body["port"]) && body["port"] > 0
          ? body["port"]
          : (cfg.defaultPort ?? resolveDefaultServicePort())
      const includePersistedTunnel = body["includePersistedTunnel"] === true
      const tunnelPublicUrl =
        typeof body["tunnelPublicUrl"] === "string" ? body["tunnelPublicUrl"] : undefined
      const candidateUrls = discoverHostCandidateUrls({
        port,
        extraUrls: [...(cfg.extraCandidateUrls ?? []), ...reqUrls],
        tunnelPublicUrl,
        ...(includePersistedTunnel && cfg.pairingStateDir
          ? { tunnelStateDir: cfg.pairingStateDir }
          : {}),
        nowMs
      })
      const offer = cfg.coordinator.mintOffer({
        hostId: host.serverId,
        hostName: typeof body["hostName"] === "string" ? body["hostName"] : undefined,
        candidateUrls,
        nowMs
      })
      const healthSnap = yield* host.health()
      return HttpServerResponse.jsonUnsafe(
        {
          ...offer,
          pid: healthSnap.pid,
          version: host.version
        },
        { status: 200, headers: { "cache-control": "no-store", ...cors } }
      )
    }

    // 2. `POST /api/pair/revoke` & `GET /api/pair/devices` (`local_owner` only)
    if (pathname === "/api/pair/devices" && req.method === "GET") {
      return HttpServerResponse.jsonUnsafe(
        { devices: cfg.coordinator.listPairedDevices() },
        { status: 200, headers: { "cache-control": "no-store", ...cors } }
      )
    }

    if (pathname === "/api/pair/revoke" && req.method === "POST") {
      const abOpt = yield* req.arrayBuffer.pipe(Effect.option)
      let deviceId = ""
      if (abOpt._tag === "Some" && abOpt.value.byteLength > 0) {
        try {
          const parsed = JSON.parse(Buffer.from(abOpt.value).toString("utf8")) as {
            deviceId?: string
          }
          deviceId = parsed.deviceId ?? ""
        } catch {
          // fall through
        }
      }
      if (!cfg.coordinator.revokeDevice(deviceId)) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "InvalidRequestError", field: "deviceId", message: "Valid deviceId is required" },
          { status: 400, headers: cors }
        )
      }
      return HttpServerResponse.jsonUnsafe(
        { ok: true, revokedDeviceId: deviceId.trim() },
        { status: 200, headers: { "cache-control": "no-store", ...cors } }
      )
    }

    // 3. `GET /api/session/:id/file-ticket?path=...`
    const ticketMatch = /^\/(?:api\/)?session\/([^/]+)\/file-ticket$/.exec(pathname)
    if (ticketMatch && req.method === "GET") {
      if (!cfg.masterSecret) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "InvalidRequestError", message: "Master secret required for file tickets" },
          { status: 400, headers: cors }
        )
      }
      const sessionId = tryDecodeUriSegment(ticketMatch[1]!)
      if (sessionId === null) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "InvalidRequestError", message: "Malformed percent-encoded session ID" },
          { status: 400, headers: cors }
        )
      }
      const reqPath = urlObj.searchParams.get("path") ?? ""
      const sessionOpt = yield* host.getSession(sessionId).pipe(Effect.option)
      if (sessionOpt._tag === "None") {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "SessionNotFoundError", sessionID: sessionId, message: "Session not found" },
          { status: 404, headers: cors }
        )
      }
      const realPath = confineSessionFileOrUploadPath(
        sessionOpt.value.cwd,
        sessionId,
        reqPath,
        cfg.uploadsRoot
      )
      if (!realPath) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "InvalidRequestError", message: "Requested path is outside session workspace" },
          { status: 403, headers: cors }
        )
      }
      const minted = issueSessionFileTicket({
        masterSecret: cfg.masterSecret,
        sessionId,
        exactPath: realPath,
        nowMs
      })
      return HttpServerResponse.jsonUnsafe(
        {
          ok: true,
          ticket: minted.ticket,
          expiresAt: new Date(minted.expiresAtMs).toISOString(),
          url: `/api/session/${encodeURIComponent(sessionId)}/file?path=${encodeURIComponent(reqPath)}&ticket=${encodeURIComponent(minted.ticket)}`
        },
        { status: 200, headers: { "cache-control": "no-store", ...cors } }
      )
    }

    // 3b. `POST /api/session/:id/preview-ticket` (`#15049` 30s single-use localhost dev-server ticket)
    const previewTicketMatch = /^\/(?:api\/)?session\/([^/]+)\/preview-ticket$/.exec(pathname)
    if (previewTicketMatch && req.method === "POST") {
      if (!cfg.masterSecret || !cfg.previewCoordinator) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "InvalidRequestError", message: "Master secret required for preview tickets" },
          { status: 400, headers: cors }
        )
      }
      const sessionId = tryDecodeUriSegment(previewTicketMatch[1]!)
      if (sessionId === null) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "InvalidRequestError", message: "Malformed percent-encoded session ID" },
          { status: 400, headers: cors }
        )
      }
      const sessionOpt = yield* host.getSession(sessionId).pipe(Effect.option)
      if (sessionOpt._tag === "None") {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "SessionNotFoundError", sessionID: sessionId, message: "Session not found" },
          { status: 404, headers: cors }
        )
      }
      const abOpt = yield* req.arrayBuffer.pipe(Effect.option)
      let body: Record<string, unknown> = {}
      if (abOpt._tag === "Some" && abOpt.value.byteLength > 0) {
        try {
          const parsed = JSON.parse(Buffer.from(abOpt.value).toString("utf8")) as unknown
          if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
            body = parsed as Record<string, unknown>
          }
        } catch {
          return HttpServerResponse.jsonUnsafe(
            { _tag: "InvalidRequestError", message: "Malformed JSON body" },
            { status: 400, headers: cors }
          )
        }
      }
      const rawPort = body["port"]
      const port =
        typeof rawPort === "number"
          ? rawPort
          : typeof rawPort === "string" && /^\d+$/.test(rawPort.trim())
            ? Number.parseInt(rawPort.trim(), 10)
            : Number.NaN
      const hostField = typeof body["host"] === "string" ? body["host"] : undefined
      const targetUrl = typeof body["targetUrl"] === "string" ? body["targetUrl"] : undefined
      const pathField = typeof body["path"] === "string" ? body["path"] : undefined

      const gwPortRaw = req.headers["x-psionic-gateway-port"]
      const gwPort =
        typeof gwPortRaw === "string" && /^\d+$/.test(gwPortRaw.trim())
          ? Number.parseInt(gwPortRaw.trim(), 10)
          : undefined
      const forbiddenPorts = new Set<number>(cfg.getForbiddenPreviewPorts?.() ?? [])
      if (gwPort !== undefined && gwPort > 0 && gwPort <= 65535) {
        forbiddenPorts.add(gwPort)
      }
      const minted = cfg.previewCoordinator.mintTicket({
        masterSecret: cfg.masterSecret,
        sessionID: sessionId,
        port,
        host: hostField,
        targetUrl,
        path: pathField,
        forbiddenPorts,
        nowMs
      })
      if (!minted.ok) {
        return HttpServerResponse.jsonUnsafe(
          {
            _tag:
              minted.status === 403
                ? "NonLoopbackForbiddenError"
                : "InvalidRequestError",
            message: minted.message
          },
          { status: minted.status, headers: { "cache-control": "no-store", ...cors } }
        )
      }
      return HttpServerResponse.jsonUnsafe(minted, {
        status: 200,
        headers: { "cache-control": "no-store", ...cors }
      })
    }

    // 3c. Consent-gated Reverse Mobile MCP (`#15047`):
    // - `POST /api/session/:id/client-mcp/reply` (`paired_remote` only)
    // - `POST /api/session/:id/client-mcp/request` (`local_owner` only)
    // - `GET /api/session/:id/client-mcp/pending` (`local_owner` or `paired_remote`)
    const clientMcpMatch = /^\/(?:api\/)?session\/([^/]+)\/client-mcp\/(reply|request|pending)$/.exec(
      pathname
    )
    if (clientMcpMatch) {
      const sessionId = tryDecodeUriSegment(clientMcpMatch[1]!)
      if (sessionId === null) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "InvalidRequestError", message: "Malformed percent-encoded session ID" },
          { status: 400, headers: { "cache-control": "no-store", ...cors } }
        )
      }
      const action = clientMcpMatch[2]!

      if (action === "pending" && req.method === "GET") {
        const sessionOpt = yield* host.getSession(sessionId).pipe(Effect.option)
        if (sessionOpt._tag === "None") {
          return HttpServerResponse.jsonUnsafe(
            { _tag: "SessionNotFoundError", sessionID: sessionId, message: "Session not found" },
            { status: 404, headers: { "cache-control": "no-store", ...cors } }
          )
        }
        return HttpServerResponse.jsonUnsafe(
          {
            sessionID: sessionId,
            requests: cfg.clientMcp ? cfg.clientMcp.listPending(sessionId, nowMs) : []
          },
          { status: 200, headers: { "cache-control": "no-store", ...cors } }
        )
      }

      if (action === "reply" && req.method === "POST") {
        if (callerKind !== "paired_remote" || !pairedPrincipal) {
          return HttpServerResponse.jsonUnsafe(
            {
              _tag: "NonLoopbackForbiddenError",
              url: req.url,
              message: "POST /api/session/:id/client-mcp/reply requires a paired_remote session token"
            },
            { status: 403, headers: { "cache-control": "no-store", ...cors } }
          )
        }
        if (!cfg.clientMcp) {
          return HttpServerResponse.jsonUnsafe(
            { _tag: "InvalidRequestError", message: "Client MCP broker is unavailable" },
            { status: 501, headers: { "cache-control": "no-store", ...cors } }
          )
        }
        const sessionOpt = yield* host.getSession(sessionId).pipe(Effect.option)
        if (sessionOpt._tag === "None") {
          return HttpServerResponse.jsonUnsafe(
            { _tag: "SessionNotFoundError", sessionID: sessionId, message: "Session not found" },
            { status: 404, headers: { "cache-control": "no-store", ...cors } }
          )
        }
        const abOpt = yield* req.arrayBuffer.pipe(Effect.option)
        if (abOpt._tag === "None" || abOpt.value.byteLength === 0) {
          return HttpServerResponse.jsonUnsafe(
            { _tag: "InvalidRequestError", message: "Expected JSON body" },
            { status: 400, headers: { "cache-control": "no-store", ...cors } }
          )
        }
        let body: Record<string, unknown>
        try {
          body = JSON.parse(Buffer.from(abOpt.value).toString("utf8")) as Record<string, unknown>
        } catch {
          return HttpServerResponse.jsonUnsafe(
            { _tag: "InvalidRequestError", message: "Malformed JSON body" },
            { status: 400, headers: { "cache-control": "no-store", ...cors } }
          )
        }
        if (typeof body !== "object" || body === null || Array.isArray(body)) {
          return HttpServerResponse.jsonUnsafe(
            { _tag: "InvalidRequestError", message: "Expected JSON object body" },
            { status: 400, headers: { "cache-control": "no-store", ...cors } }
          )
        }
        const callId = typeof body["callId"] === "string" ? body["callId"] : ""
        const approved = body["approved"]
        if (!callId.trim() || typeof approved !== "boolean") {
          return HttpServerResponse.jsonUnsafe(
            {
              _tag: "InvalidRequestError",
              message: "callId (non-empty string) and approved (boolean) are required"
            },
            { status: 400, headers: { "cache-control": "no-store", ...cors } }
          )
        }
        const settled = cfg.clientMcp.settleReply({
          sessionID: sessionId,
          callId,
          deviceId: pairedPrincipal.deviceId,
          approved,
          result: body["result"],
          error: typeof body["error"] === "string" ? body["error"] : undefined,
          nowMs
        })
        if (!settled.ok) {
          return HttpServerResponse.jsonUnsafe(
            { _tag: settled.tag, message: settled.message },
            { status: settled.status, headers: { "cache-control": "no-store", ...cors } }
          )
        }
        return HttpServerResponse.jsonUnsafe(
          {
            ok: true,
            callId: settled.resolution.callId,
            sessionID: settled.resolution.sessionID,
            toolName: settled.resolution.toolName,
            approved: settled.resolution.approved,
            settledByDeviceId: settled.resolution.settledByDeviceId,
            settledAtMs: settled.resolution.settledAtMs
          },
          { status: 200, headers: { "cache-control": "no-store", ...cors } }
        )
      }

      if (action === "request" && req.method === "POST") {
        if (callerKind !== "local_owner") {
          return HttpServerResponse.jsonUnsafe(
            {
              _tag: "NonLoopbackForbiddenError",
              url: req.url,
              message: "POST /api/session/:id/client-mcp/request requires local_owner authentication"
            },
            { status: 403, headers: { "cache-control": "no-store", ...cors } }
          )
        }
        if (!cfg.clientMcp) {
          return HttpServerResponse.jsonUnsafe(
            { _tag: "InvalidRequestError", message: "Client MCP broker is unavailable" },
            { status: 501, headers: { "cache-control": "no-store", ...cors } }
          )
        }
        const sessionOpt = yield* host.getSession(sessionId).pipe(Effect.option)
        if (sessionOpt._tag === "None") {
          return HttpServerResponse.jsonUnsafe(
            { _tag: "SessionNotFoundError", sessionID: sessionId, message: "Session not found" },
            { status: 404, headers: { "cache-control": "no-store", ...cors } }
          )
        }
        const abOpt = yield* req.arrayBuffer.pipe(Effect.option)
        if (abOpt._tag === "None" || abOpt.value.byteLength === 0) {
          return HttpServerResponse.jsonUnsafe(
            { _tag: "InvalidRequestError", message: "Expected JSON body" },
            { status: 400, headers: { "cache-control": "no-store", ...cors } }
          )
        }
        let body: Record<string, unknown>
        try {
          body = JSON.parse(Buffer.from(abOpt.value).toString("utf8")) as Record<string, unknown>
        } catch {
          return HttpServerResponse.jsonUnsafe(
            { _tag: "InvalidRequestError", message: "Malformed JSON body" },
            { status: 400, headers: { "cache-control": "no-store", ...cors } }
          )
        }
        const validated = validateMobileClientMcpInvocation(body["toolName"], body["args"])
        if (!validated.ok) {
          return HttpServerResponse.jsonUnsafe(
            { _tag: "InvalidRequestError", message: validated.message },
            { status: 400, headers: { "cache-control": "no-store", ...cors } }
          )
        }
        const timeoutMs =
          typeof body["timeoutMs"] === "number" && Number.isFinite(body["timeoutMs"])
            ? Math.floor(body["timeoutMs"])
            : undefined
        const resolution = yield* cfg.clientMcp.requestToolEffect({
          sessionID: sessionId,
          toolName: validated.toolName,
          args: validated.args,
          timeoutMs
        })
        return HttpServerResponse.jsonUnsafe(
          {
            ok: !resolution.timedOut,
            ...resolution
          },
          {
            status: resolution.timedOut ? 408 : 200,
            headers: { "cache-control": "no-store", ...cors }
          }
        )
      }
    }

    // 4. Local Computer Multi-Harness Catalog (`/api/catalog/session*`)
    if (pathname === "/api/catalog/session" && req.method === "GET") {
      const harnessParam = urlObj.searchParams.get("harness")?.trim() as
        | ExternalHarnessName
        | undefined
      const queryParam =
        urlObj.searchParams.get("q")?.trim() ||
        urlObj.searchParams.get("query")?.trim() ||
        undefined
      const limitParam = Number.parseInt(urlObj.searchParams.get("limit") ?? "60", 10)
      const sessions = cfg.catalog.listSessions({
        harness: harnessParam || undefined,
        query: queryParam,
        limit: Number.isFinite(limitParam) ? limitParam : 60
      })
      return HttpServerResponse.jsonUnsafe(
        { sessions },
        { status: 200, headers: { "cache-control": "no-store", ...cors } }
      )
    }

    const catalogDetailMatch = /^\/api\/catalog\/session\/([^/]+)$/.exec(pathname)
    if (catalogDetailMatch && req.method === "GET") {
      const catalogId = tryDecodeUriSegment(catalogDetailMatch[1]!)
      if (catalogId === null) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "InvalidRequestError", message: "Malformed percent-encoded catalog ID" },
          { status: 400, headers: cors }
        )
      }
      const detail = cfg.catalog.getSession(catalogId)
      if (!detail) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "NotFoundError", message: `Catalog session '${catalogId}' not found` },
          { status: 404, headers: cors }
        )
      }
      return HttpServerResponse.jsonUnsafe(detail, {
        status: 200,
        headers: { "cache-control": "no-store", ...cors }
      })
    }

    const catalogContinueMatch = /^\/api\/catalog\/session\/([^/]+)\/continue$/.exec(pathname)
    if (catalogContinueMatch && req.method === "POST") {
      const catalogId = tryDecodeUriSegment(catalogContinueMatch[1]!)
      if (catalogId === null) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "InvalidRequestError", message: "Malformed percent-encoded catalog ID" },
          { status: 400, headers: cors }
        )
      }
      const detail = cfg.catalog.getSession(catalogId)
      if (!detail) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "NotFoundError", message: `Catalog session '${catalogId}' not found` },
          { status: 404, headers: cors }
        )
      }
      let followUpPrompt: string | undefined
      let requestedModel: string | undefined
      let requestedMode: "native_resume" | "psionic_fork" | undefined
      let requestedClientMessageId: string | undefined
      const abOpt = yield* req.arrayBuffer.pipe(Effect.option)
      if (abOpt._tag === "Some" && abOpt.value.byteLength > 0) {
        try {
          const parsed = JSON.parse(Buffer.from(abOpt.value).toString("utf8")) as {
            prompt?: unknown
            model?: unknown
            mode?: unknown
            clientMessageId?: unknown
          }
          if (typeof parsed.prompt === "string") {
            followUpPrompt = parsed.prompt
          }
          if (typeof parsed.model === "string" && parsed.model.trim().length > 0) {
            requestedModel = parsed.model.trim()
          }
          if (
            typeof parsed.clientMessageId === "string" &&
            parsed.clientMessageId.trim().length > 0
          ) {
            requestedClientMessageId = parsed.clientMessageId.trim()
          }
          if (parsed.mode !== undefined) {
            if (parsed.mode !== "native_resume" && parsed.mode !== "psionic_fork") {
              return HttpServerResponse.jsonUnsafe(
                {
                  _tag: "InvalidRequestError",
                  field: "mode",
                  message: "mode must be 'native_resume' or 'psionic_fork'"
                },
                { status: 400, headers: cors }
              )
            }
            requestedMode = parsed.mode
          }
        } catch {
          return HttpServerResponse.jsonUnsafe(
            { _tag: "InvalidRequestError", message: "Invalid JSON body" },
            { status: 400, headers: cors }
          )
        }
      }

      const nativeSpec = resolveCatalogNativeDriverSpec(detail.harness, {
        commandOverrides: cfg.driverCommandOverrides
      })

      if (requestedMode === "native_resume" && (!nativeSpec || !nativeSpec.binaryInstalled)) {
        return HttpServerResponse.jsonUnsafe(
          {
            _tag: "InvalidRequestError",
            field: "mode",
            message: `Native CLI driver for '${detail.harness}' is not installed on this computer`
          },
          { status: 400, headers: { "cache-control": "no-store", ...cors } }
        )
      }

      if (requestedMode === "native_resume" && detail.controlMode === "observed_active") {
        return HttpServerResponse.jsonUnsafe(
          {
            _tag: "ActiveExternalWriterError",
            catalogId,
            harness: detail.harness,
            controlMode: detail.controlMode,
            message:
              "Session is actively running in a desktop terminal. Wait until idle to resume natively, or continue with mode 'psionic_fork'."
          },
          { status: 409, headers: { "cache-control": "no-store", ...cors } }
        )
      }

      const candidateNativeResume =
        requestedMode === "native_resume" ||
        (requestedMode === undefined && Boolean(nativeSpec && nativeSpec.binaryInstalled))

      if (candidateNativeResume && nativeSpec && nativeSpec.binaryInstalled) {
        const resumeKey = `${detail.harness}:${detail.externalSessionId}`
        const resumeLock = getNativeResumeSemaphore(cfg.catalog, resumeKey)
        const lockedResult = yield* resumeLock.withPermits(1)(
          Effect.gen(function* () {
            const latestDetail = cfg.catalog.getSession(catalogId) ?? detail
            if (latestDetail.controlMode === "observed_active") {
              if (requestedMode === "native_resume") {
                return {
                  kind: "conflict" as const,
                  response: HttpServerResponse.jsonUnsafe(
                    {
                      _tag: "ActiveExternalWriterError",
                      catalogId,
                      harness: latestDetail.harness,
                      controlMode: latestDetail.controlMode,
                      message:
                        "Session is actively running in a desktop terminal. Wait until idle to resume natively, or continue with mode 'psionic_fork'."
                    },
                    { status: 409, headers: { "cache-control": "no-store", ...cors } }
                  )
                }
              }
              return { kind: "fallback_fork" as const, detail: latestDetail }
            }

            const deterministicSessionId = computeNativeResumeSessionId(
              latestDetail.harness,
              latestDetail.externalSessionId
            )
            const existingOpt = yield* host.getSession(deterministicSessionId).pipe(Effect.option)
            if (existingOpt._tag === "Some") {
              if (existingOpt.value.status !== "stopped") {
                return {
                  kind: "resumed" as const,
                  detail: latestDetail,
                  session: existingOpt.value,
                  reused: true
                }
              }
              yield* host.removeSession(deterministicSessionId).pipe(Effect.ignore)
            }

            const nativeCreateReq = {
              sessionID: deterministicSessionId,
              title: `${latestDetail.title} (${latestDetail.harness})`,
              cwd: latestDetail.cwd,
              ...(requestedModel
                ? { model: requestedModel }
                : latestDetail.model
                  ? { model: latestDetail.model }
                  : {}),
              resumeSessionID: latestDetail.externalSessionId,
              ...(latestDetail.sourcePath ? { transcriptPath: latestDetail.sourcePath } : {}),
              driverKind: nativeSpec.driverKind,
              driverMeta: {
                sourceHarness: latestDetail.harness,
                externalSessionId: latestDetail.externalSessionId,
                command: nativeSpec.command,
                ...(nativeSpec.args ? { args: [...nativeSpec.args] } : {}),
                ...(latestDetail.sourcePath ? { sourcePath: latestDetail.sourcePath } : {})
              }
            }
            const createdOpt = yield* host.createSession(nativeCreateReq).pipe(Effect.option)
            if (createdOpt._tag === "None") {
              return {
                kind: "error" as const,
                response: HttpServerResponse.jsonUnsafe(
                  { _tag: "InvalidRequestError", message: "Failed to create continuation session" },
                  { status: 500, headers: cors }
                )
              }
            }
            return {
              kind: "resumed" as const,
              detail: latestDetail,
              session: createdOpt.value,
              reused: false
            }
          })
        )

        if (lockedResult.kind === "conflict" || lockedResult.kind === "error") {
          return lockedResult.response
        }
        if (lockedResult.kind === "resumed") {
          const handoffContext = buildCatalogContinuationPrompt(lockedResult.detail, followUpPrompt)
          if (followUpPrompt && followUpPrompt.trim().length > 0) {
            yield* host
              .promptSession(lockedResult.session.id, {
                prompt: followUpPrompt.trim(),
                ...(requestedClientMessageId ? { clientMessageId: requestedClientMessageId } : {})
              })
              .pipe(Effect.ignore)
          }
          return HttpServerResponse.jsonUnsafe(
            {
              ok: true,
              mode: "native_resume",
              driverKind: nativeSpec.driverKind,
              reused: lockedResult.reused,
              catalogId,
              sourceHarness: lockedResult.detail.harness,
              externalSessionId: lockedResult.detail.externalSessionId,
              session: lockedResult.session,
              handoffContext
            },
            { status: 200, headers: { "cache-control": "no-store", ...cors } }
          )
        }
      }

      const forkCreateReq = {
        title: `${detail.title} (${detail.harness})`,
        cwd: detail.cwd,
        ...(requestedModel ? { model: requestedModel } : {})
      }
      const createdOpt = yield* host.createSession(forkCreateReq).pipe(Effect.option)
      if (createdOpt._tag === "None") {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "InvalidRequestError", message: "Failed to create continuation session" },
          { status: 500, headers: cors }
        )
      }
      const created = createdOpt.value
      const handoffContext = buildCatalogContinuationPrompt(detail, followUpPrompt)
      if (followUpPrompt && followUpPrompt.trim().length > 0) {
        yield* host
          .promptSession(created.id, {
            prompt: handoffContext,
            ...(requestedClientMessageId ? { clientMessageId: requestedClientMessageId } : {})
          })
          .pipe(Effect.ignore)
      }
      return HttpServerResponse.jsonUnsafe(
        {
          ok: true,
          mode: "psionic_fork",
          driverKind: "psionic",
          catalogId,
          sourceHarness: detail.harness,
          externalSessionId: detail.externalSessionId,
          session: created,
          handoffContext
        },
        { status: 200, headers: { "cache-control": "no-store", ...cors } }
      )
    }

    const workbenchRes = yield* handleAuthenticatedMobileWorkbenchRoutesEffect({
      corsHeaders: cors,
      masterSecret: cfg.masterSecret,
      uploadsRoot: cfg.uploadsRoot,
      catalog: cfg.catalog,
      defaultDirectory: cfg.defaultDirectory,
      fenixWorkspace: cfg.fenixWorkspace,
      fenixNamespace: cfg.fenixNamespace
    })
    if (workbenchRes !== null) {
      return workbenchRes
    }

    return null
  })
