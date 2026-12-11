// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 module — authenticated Tailscale remote Qwen4 inference client #14391)
/**
 * Authenticated Remote Qwen4 Inference Client (`SPLIT_INFERENCE_EXECUTION_SPEC.md` §5.3, §6, #14391 Wave S2).
 *
 * Manages per-host least-privilege `NIP-HOST` `infer` grants, constant-time HMAC-SHA256
 * request signing matching `apps/daemon/host-infer.coax` byte-for-byte, session-scoped
 * `X-OA-Session-Key` hashing, remote `/v1/infer/ensure`, `/v1/infer/cancel`, `/v1/infer/qualify`,
 * and `/v1/infer/props`.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import type { PeerCertificate } from "node:tls"
import tls from "node:tls"
import { Data, Effect, Layer, ManagedRuntime } from "effect"
import type {
  QCloudAttestationKind,
  QSecretEgressPolicy,
  QSplitFailoverPolicy
} from "@openagentsinc/shared/agent-q-routing.ts"
import { resolvePsionicQwen4Endpoint } from "../providers/qwen4WorkspaceContext.ts"
import {
  normalizeAgentQQwen4RequestBody,
  prewarmAgentQSystemPrefix
} from "../agentQProviderPlugin.ts"
import { QLlmRoute, type QLlmRouteApi } from "./seams.ts"
import type { RemoteTunnelHostTelemetry } from "./remoteTunnelAttestation.ts"
import {
  RemoteTunnelTransport,
  type ConnectRemoteTunnelOptions,
  type RemoteTunnelP2pResult
} from "./remoteTunnelTransport.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"

class RemoteQwen4ClientError extends Data.TaggedError("RemoteQwen4ClientError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

const toRemoteQwen4Error = (err: unknown): RemoteQwen4ClientError =>
  err instanceof RemoteQwen4ClientError
    ? err
    : new RemoteQwen4ClientError({
        message: err instanceof Error ? err.message : String(err),
        cause: err
      })

const remoteQwen4Runtime = ManagedRuntime.make(Layer.empty)

export interface CachedRemoteInferGrant {
  readonly hostId: string
  readonly baseUrl: string
  readonly grantId: string
  readonly epoch: number
  readonly expiresAtMs: number
  readonly grantSecretHex: string
  readonly devicePubkey: string
}

export interface SignRemoteInferRequestInput {
  readonly hostId: string
  readonly grantId: string
  readonly grantEpoch: number
  readonly devicePubkey: string
  readonly grantSecretHex: string
  readonly method: string
  readonly path: string
  readonly body: string | Uint8Array
  readonly requestId?: string | undefined
  readonly timestampMs?: number | undefined
  readonly sessionCacheKey?: string | undefined
}

export const computeRemoteSessionCacheKey = (input: {
  readonly deviceId: string
  readonly sessionId: string
  readonly executionHostId: string
  readonly cwd: string
}): string => {
  const cwdHash = crypto.createHash("sha256").update(input.cwd).digest("hex").slice(0, 16)
  return crypto
    .createHash("sha256")
    .update(`${input.deviceId}:${input.sessionId}:${input.executionHostId}:${cwdHash}`)
    .digest("hex")
    .slice(0, 32)
}

/**
 * Signs an inference gateway HTTP request identically to `apps/daemon/host-infer.coax`'s
 * `hi_sign_request`:
 *   HMAC-SHA256(grantSecret, METHOD + "\n" + PATH + "\n" + TS_MS + "\n" + REQ_ID + "\n" + sha256_hex(BODY))
 */
export const signRemoteInferRequestHeaders = (
  input: SignRemoteInferRequestInput
): { readonly requestId: string; readonly headers: Readonly<Record<string, string>> } => {
  const requestId = input.requestId?.trim() || crypto.randomUUID()
  const tsMs = String(Math.floor(input.timestampMs ?? Date.now()))
  const bodyBuf = typeof input.body === "string" ? Buffer.from(input.body, "utf8") : Buffer.from(input.body)
  const bodyHashHex = crypto.createHash("sha256").update(bodyBuf).digest("hex")
  const canonicalPath = input.path.split("?")[0] || "/"
  const payload = `${input.method.toUpperCase()}\n${canonicalPath}\n${tsMs}\n${requestId}\n${bodyHashHex}`
  const sigHex = crypto
    .createHmac("sha256", Buffer.from(input.grantSecretHex, "hex"))
    .update(payload, "utf8")
    .digest("hex")

  return {
    requestId,
    headers: {
      "x-oa-host-id": input.hostId,
      "x-oa-grant-id": input.grantId,
      "x-oa-grant-epoch": String(input.grantEpoch),
      "x-oa-device-pubkey": input.devicePubkey,
      "x-oa-timestamp-ms": tsMs,
      "x-oa-request-id": requestId,
      "x-oa-signature": sigHex,
      ...(input.sessionCacheKey ? { "x-oa-session-key": input.sessionCacheKey } : {})
    }
  }
}

export interface RemoteQwen4ClientOptions {
  readonly fetchImpl?: typeof fetch | undefined
  readonly devicePubkey?: string | undefined
  readonly deviceLabel?: string | undefined
  readonly stateDir?: string | null | undefined
}

const isHex64 = (s: string): boolean => /^[0-9a-f]{64}$/.test(s)

/**
 * Computes lowercase 64-hex SHA-256 of a TLS peer certificate's SubjectPublicKeyInfo (SPKI) DER bytes.
 */
export const computeCertificateSpkiSha256 = (cert: Pick<PeerCertificate, "raw" | "pubkey">): string => {
  if (cert.raw && cert.raw.length > 0) {
    const x509 = new crypto.X509Certificate(cert.raw)
    const spkiDer = x509.publicKey.export({ format: "der", type: "spki" })
    return crypto.createHash("sha256").update(spkiDer).digest("hex")
  }
  if (cert.pubkey && cert.pubkey.length > 0) {
    return crypto.createHash("sha256").update(cert.pubkey).digest("hex")
  }
  throw new Error("TLS peer certificate missing raw/pubkey material for SPKI pin check.")
}

const normalizeSpkiPinHex = (rawPin: string): string => {
  const clean = rawPin.trim().replace(/^sha256[:/]/i, "")
  if (/^[0-9a-f]{64}$/i.test(clean)) return clean.toLowerCase()
  // Also accept standard/base64url 32-byte digest pin (e.g. openssl base64 format)
  const b64 = clean.replace(/-/g, "+").replace(/_/g, "/")
  const buf = Buffer.from(b64, "base64")
  if (buf.length === 32) return buf.toString("hex")
  throw new Error("Invalid TLS SPKI SHA-256 pin (expected 64-hex or 32-byte base64 digest).")
}

/**
 * Creates a `fetch`-compatible HTTPS client that enforces strict TLS SPKI SHA-256 certificate
 * pinning and rejects any plaintext HTTP downgrade or SPKI mismatch BEFORE sending request payloads.
 */
export const createSpkiPinnedHttpsFetch = (
  tlsSpkiSha256: string,
  opts?: { readonly rejectUnauthorized?: boolean | undefined }
): typeof fetch => {
  const expectedPinHex = normalizeSpkiPinHex(tlsSpkiSha256)
  return (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const req = input instanceof Request ? input : new Request(input, init)
    const parsedUrl = new URL(req.url)
    if (parsedUrl.protocol !== "https:") {
      throw new Error(`Pinned HTTPS client refused non-HTTPS scheme "${parsedUrl.protocol}".`)
    }
    const method = (init?.method ?? req.method ?? "GET").toUpperCase()
    const hdrs: Record<string, string> = {}
    new Headers(req.headers).forEach((v, k) => {
      hdrs[k] = v
    })
    if (init?.headers) {
      new Headers(init.headers).forEach((v, k) => {
        hdrs[k] = v
      })
    }
    let bodyBuf: Buffer | undefined
    if (method !== "GET" && method !== "HEAD") {
      if (init?.body !== undefined && init.body !== null) {
        if (typeof init.body === "string") bodyBuf = Buffer.from(init.body, "utf8")
        else if (init.body instanceof Uint8Array) bodyBuf = Buffer.from(init.body)
        else if (init.body instanceof ArrayBuffer) bodyBuf = Buffer.from(init.body)
        else bodyBuf = Buffer.from(await new Response(init.body).arrayBuffer())
      } else if (input instanceof Request) {
        bodyBuf = Buffer.from(await input.clone().arrayBuffer())
      }
      if (bodyBuf && !hdrs["content-length"]) {
        hdrs["content-length"] = String(bodyBuf.byteLength)
      }
    }

    const signal = init?.signal ?? req.signal
    const port = parsedUrl.port ? Number(parsedUrl.port) : 443
    const servername = /^\d+\.\d+\.\d+\.\d+$/.test(parsedUrl.hostname) ? undefined : parsedUrl.hostname

    // Connect TLS and verify SPKI SHA-256 pin BEFORE transmitting any HTTP headers or tokens
    // (works identically under both strict CA verification and self-signed test certificates).
    const verifiedSocket = await remoteQwen4Runtime.runPromise(
      Effect.callback<tls.TLSSocket, RemoteQwen4ClientError>((resume) => {
        const sock = tls.connect({
          host: parsedUrl.hostname,
          port,
          ...(servername ? { servername } : {}),
          rejectUnauthorized: opts?.rejectUnauthorized ?? true
        })
        let settled = false
        const onError = (err: Error) => {
          if (settled) return
          settled = true
          sock.destroy()
          resume(Effect.fail(toRemoteQwen4Error(err)))
        }
        const onAbort = () => {
          if (settled) return
          settled = true
          sock.destroy()
          resume(Effect.fail(new RemoteQwen4ClientError({ message: "Request aborted." })))
        }
        const onSecureConnect = () => {
          if (settled) return
          settled = true
          sock.removeListener("error", onError)
          signal?.removeEventListener("abort", onAbort)
          try {
            const peerCert = sock.getPeerCertificate(true)
            const actualPinHex = computeCertificateSpkiSha256(peerCert)
            if (
              actualPinHex.length !== expectedPinHex.length ||
              !crypto.timingSafeEqual(
                Buffer.from(actualPinHex, "hex"),
                Buffer.from(expectedPinHex, "hex")
              )
            ) {
              const mismatchErr = new RemoteQwen4ClientError({
                message: `TLS SPKI pin mismatch for ${parsedUrl.hostname}: expected ${expectedPinHex.slice(0, 16)}..., got ${actualPinHex.slice(0, 16)}...`
              })
              sock.destroy()
              resume(Effect.fail(mismatchErr))
              return
            }
            resume(Effect.succeed(sock))
          } catch (err) {
            sock.destroy()
            resume(Effect.fail(toRemoteQwen4Error(err)))
          }
        }
        sock.once("error", onError)
        sock.once("secureConnect", onSecureConnect)
        if (signal) {
          if (signal.aborted) {
            onAbort()
            return
          }
          signal.addEventListener("abort", onAbort, { once: true })
        }
        return Effect.sync(() => {
          if (!settled) {
            settled = true
            sock.removeListener("error", onError)
            sock.removeListener("secureConnect", onSecureConnect)
            signal?.removeEventListener("abort", onAbort)
            sock.destroy()
          }
        })
      })
    )

    return await remoteQwen4Runtime.runPromise(
      Effect.callback<Response, RemoteQwen4ClientError>((resume) => {
        const singleSocketAgent = new http.Agent({ keepAlive: false })
        ;(singleSocketAgent as unknown as { createConnection: () => tls.TLSSocket }).createConnection =
          () => verifiedSocket
        let settled = false
        const hreq = http.request(
          {
            host: parsedUrl.hostname,
            port,
            path: `${parsedUrl.pathname}${parsedUrl.search}`,
            method,
            headers: { ...hdrs, host: parsedUrl.host, connection: "close" },
            agent: singleSocketAgent
          },
          (res) => {
            if (settled) return
            settled = true
            signal?.removeEventListener("abort", onAbort)
            const outHeaders = new Headers()
            for (const [k, v] of Object.entries(res.headers)) {
              if (typeof v === "string") outHeaders.set(k, v)
              else if (Array.isArray(v)) outHeaders.set(k, v.join(", "))
            }
            const stream = new ReadableStream<Uint8Array>({
              start(controller) {
                res.on("data", (chunk: Buffer) => controller.enqueue(new Uint8Array(chunk)))
                res.on("end", () => controller.close())
                res.on("error", (err) => controller.error(err))
              },
              cancel() {
                res.destroy()
                hreq.destroy()
              }
            })
            resume(
              Effect.succeed(
                new Response(stream, {
                  status: res.statusCode ?? 502,
                  statusText: res.statusMessage ?? "",
                  headers: outHeaders
                })
              )
            )
          }
        )
        const onError = (err: Error) => {
          if (settled) return
          settled = true
          signal?.removeEventListener("abort", onAbort)
          resume(Effect.fail(toRemoteQwen4Error(err)))
        }
        const onAbort = () => {
          if (settled) return
          settled = true
          hreq.destroy(new Error("aborted"))
          resume(Effect.fail(new RemoteQwen4ClientError({ message: "Request aborted." })))
        }
        hreq.on("error", onError)
        if (signal) {
          if (signal.aborted) {
            onAbort()
            return
          }
          signal.addEventListener("abort", onAbort, { once: true })
        }
        if (bodyBuf && bodyBuf.byteLength > 0) hreq.write(bodyBuf)
        hreq.end()
        return Effect.sync(() => {
          if (!settled) {
            settled = true
            signal?.removeEventListener("abort", onAbort)
            hreq.destroy(new Error("interrupted"))
          }
        })
      })
    )
  }) as typeof fetch
}

export interface ClaimedCloudTunnelSession {
  readonly transport: RemoteTunnelTransport
  readonly telemetry: RemoteTunnelHostTelemetry
  readonly p2pUpgradePromise?: Promise<RemoteTunnelP2pResult> | undefined
  readonly route: {
    readonly kind: "cloud_e2ee_tunnel"
    readonly trustTier: "external_cloud"
    readonly hostId: string
    readonly hostLabel: string
    readonly baseUrl: string
    readonly transportUrl: string
    readonly extraHeaders: Readonly<Record<string, string>>
    readonly fetchImpl: typeof fetch
    readonly cancelUrl: string
    readonly sessionCacheKey: string
    readonly contextLimit: number
    readonly visionReady: boolean
    readonly mtpActive: boolean
    readonly backend: "cuda" | "metal" | "unknown"
    readonly gpuName?: string | undefined
    readonly zdr: boolean
    readonly attestationKind: QCloudAttestationKind
    readonly secretEgressPolicy: "scrub_secrets"
    readonly failoverPolicy: QSplitFailoverPolicy
    readonly cancelRequest: (requestId: string) => Promise<boolean>
  }
  readonly close: () => void
}

export interface ClaimDirectHttpsEndpointInput {
  readonly baseUrl: string
  readonly claimToken: string
  readonly tlsSpkiSha256: string
  readonly hostLabel?: string | undefined
  readonly sessionId: string
  readonly executionHostId: string
  readonly executionCwd: string
  readonly failoverPolicy?: QSplitFailoverPolicy | undefined
  readonly timeoutMs?: number | undefined
  /** Internal test hook for self-signed localhost TLS SPKI pin tests. */
  readonly rejectUnauthorized?: boolean | undefined
  readonly allowLoopbackHttpsForTests?: boolean | undefined
}

export interface ClaimedDirectHttpsSession {
  readonly grant: CachedRemoteInferGrant
  readonly route: {
    readonly kind: "cloud_https_pinned"
    readonly trustTier: "external_cloud"
    readonly hostId: string
    readonly hostLabel: string
    readonly baseUrl: string
    readonly transportUrl: string
    readonly extraHeaders: Readonly<Record<string, string>>
    readonly fetchImpl: typeof fetch
    readonly cancelUrl: string
    readonly sessionCacheKey: string
    readonly contextLimit: number
    readonly visionReady: boolean
    readonly mtpActive: boolean
    readonly backend: "cuda" | "metal" | "unknown"
    readonly gpuName?: string | undefined
    readonly zdr: boolean
    readonly attestationKind: QCloudAttestationKind
    readonly secretEgressPolicy: "scrub_secrets"
    readonly failoverPolicy: QSplitFailoverPolicy
    readonly signRequest: (req: {
      readonly method: string
      readonly path: string
      readonly body: string | Uint8Array
      readonly requestId?: string | undefined
    }) => { readonly requestId: string; readonly headers: Readonly<Record<string, string>> }
    readonly cancelRequest: (requestId: string) => Promise<boolean>
  }
  readonly close: () => void
}

export class RemoteQwen4Client {
  private readonly fetchFn: typeof fetch
  private readonly deviceLabel: string
  private readonly stateDir: string | null
  private devicePubkey: string
  private readonly grantsByBaseUrl = new Map<string, CachedRemoteInferGrant>()

  constructor(opts: RemoteQwen4ClientOptions = {}) {
    this.fetchFn = opts.fetchImpl ?? globalThis.fetch
    this.deviceLabel = opts.deviceLabel?.trim() || os.hostname() || "OpenAgents Client"
    this.stateDir =
      opts.stateDir === null
        ? null
        : opts.stateDir?.trim() || path.join(os.homedir(), ".openagents", "agent-q")
    this.devicePubkey =
      opts.devicePubkey && isHex64(opts.devicePubkey)
        ? opts.devicePubkey
        : this.loadOrCreateDeviceId()
    this.loadCachedGrants()
  }

  getDevicePubkey(): string {
    return this.devicePubkey
  }

  private loadOrCreateDeviceId(): string {
    if (!this.stateDir) {
      return crypto.randomBytes(32).toString("hex")
    }
    const idPath = path.join(this.stateDir, "device-id")
    try {
      const existing = fs.readFileSync(idPath, "utf8").trim().toLowerCase()
      if (isHex64(existing)) return existing
    } catch (err) { recordNonFatalError("remoteQwen4Client", err) }
    const created = crypto.randomBytes(32).toString("hex")
    try {
      fs.mkdirSync(this.stateDir, { recursive: true, mode: 0o700 })
      fs.writeFileSync(idPath, `${created}\n`, { mode: 0o600 })
    } catch (err) { recordNonFatalError("remoteQwen4Client", err) }
    return created
  }

  private loadCachedGrants(): void {
    if (!this.stateDir) return
    const file = path.join(this.stateDir, "infer-grants.json")
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as unknown
      if (!Array.isArray(raw)) return
      for (const item of raw) {
        if (typeof item !== "object" || item === null) continue
        const g = item as Partial<CachedRemoteInferGrant>
        if (
          typeof g.hostId === "string" &&
          typeof g.baseUrl === "string" &&
          typeof g.grantId === "string" &&
          typeof g.grantSecretHex === "string" &&
          typeof g.epoch === "number" &&
          typeof g.expiresAtMs === "number" &&
          g.devicePubkey === this.devicePubkey &&
          g.expiresAtMs > Date.now() + 60_000
        ) {
          this.grantsByBaseUrl.set(g.baseUrl, g as CachedRemoteInferGrant)
        }
      }
    } catch (err) { recordNonFatalError("remoteQwen4Client", err) }
  }

  private persistCachedGrants(): void {
    if (!this.stateDir) return
    const file = path.join(this.stateDir, "infer-grants.json")
    try {
      fs.mkdirSync(this.stateDir, { recursive: true, mode: 0o700 })
      fs.writeFileSync(file, JSON.stringify([...this.grantsByBaseUrl.values()], null, 2), {
        mode: 0o600
      })
    } catch (err) { recordNonFatalError("remoteQwen4Client", err) }
  }

  invalidateGrant(baseUrl: string): void {
    try {
      const ep = resolvePsionicQwen4Endpoint(baseUrl, { allowRemote: true })
      this.grantsByBaseUrl.delete(ep.origin)
      this.grantsByBaseUrl.delete(`${ep.origin}#tailnet`)
      this.persistCachedGrants()
    } catch (err) { recordNonFatalError("remoteQwen4Client", err) }
  }

  async ensureInferGrant(
    rawBaseUrl: string,
    opts?: {
      readonly forceRenew?: boolean | undefined
      readonly timeoutMs?: number | undefined
      readonly scope?: "local" | "tailnet" | undefined
    }
  ): Promise<CachedRemoteInferGrant> {
    const ep = resolvePsionicQwen4Endpoint(rawBaseUrl, { allowRemote: true })
    const cacheKey = opts?.scope === "tailnet" ? `${ep.origin}#tailnet` : ep.origin
    const cached = this.grantsByBaseUrl.get(cacheKey)
    if (!opts?.forceRenew && cached && cached.expiresAtMs > Date.now() + 60_000) {
      return cached
    }
    const res = await this.fetchFn(`${ep.origin}/v1/infer/grant`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        device: this.devicePubkey,
        label: this.deviceLabel,
        ...(opts?.scope ? { scope: opts.scope } : {})
      }),
      signal: AbortSignal.timeout(opts?.timeoutMs ?? 5_000)
    })
    if (!res.ok) {
      const txt = await res.text().catch(() => "")
      throw new Error(
        `Remote inference host ${ep.origin} refused infer grant (HTTP ${res.status}): ${txt.slice(0, 160)}`
      )
    }
    const data = (await res.json()) as Record<string, unknown>
    if (
      data["ok"] !== true ||
      typeof data["hostId"] !== "string" ||
      typeof data["grantId"] !== "string" ||
      typeof data["grantSecretHex"] !== "string" ||
      typeof data["epoch"] !== "number"
    ) {
      throw new Error(`Malformed /v1/infer/grant reply from ${ep.origin}`)
    }
    const grant: CachedRemoteInferGrant = {
      hostId: data["hostId"],
      baseUrl: ep.origin,
      grantId: data["grantId"],
      epoch: data["epoch"],
      expiresAtMs:
        typeof data["expiresAtMs"] === "number" ? data["expiresAtMs"] : Date.now() + 7 * 86_400_000,
      grantSecretHex: data["grantSecretHex"],
      devicePubkey: this.devicePubkey
    }
    this.grantsByBaseUrl.set(cacheKey, grant)
    this.persistCachedGrants()
    return grant
  }

  async signedFetch(
    rawBaseUrl: string,
    method: string,
    reqPath: string,
    body = "",
    opts?: {
      readonly sessionCacheKey?: string | undefined
      readonly requestId?: string | undefined
      readonly signal?: AbortSignal | undefined
      readonly timeoutMs?: number | undefined
      readonly retryOnStaleEpoch?: boolean | undefined
      readonly scope?: "local" | "tailnet" | undefined
    }
  ): Promise<{ readonly response: Response; readonly requestId: string; readonly grant: CachedRemoteInferGrant }> {
    const ep = resolvePsionicQwen4Endpoint(rawBaseUrl, { allowRemote: true })
    const attempt = async (forceRenew: boolean) => {
      const grant = await this.ensureInferGrant(ep.origin, { forceRenew, scope: opts?.scope })
      const signed = signRemoteInferRequestHeaders({
        hostId: grant.hostId,
        grantId: grant.grantId,
        grantEpoch: grant.epoch,
        devicePubkey: grant.devicePubkey,
        grantSecretHex: grant.grantSecretHex,
        method,
        path: reqPath,
        body,
        requestId: opts?.requestId,
        sessionCacheKey: opts?.sessionCacheKey
      })
      const signal =
        opts?.signal ?? (opts?.timeoutMs ? AbortSignal.timeout(opts.timeoutMs) : undefined)
      const response = await this.fetchFn(`${ep.origin}${reqPath}`, {
        method,
        headers: {
          "content-type": "application/json",
          ...signed.headers
        },
        ...(method !== "GET" && method !== "HEAD" ? { body } : {}),
        ...(signal ? { signal } : {})
      })
      return { response, requestId: signed.requestId, grant }
    }

    const first = await attempt(false)
    if (first.response.status === 403 && opts?.retryOnStaleEpoch !== false) {
      const cloneText = await first.response.clone().text().catch(() => "")
      if (cloneText.includes("stale_epoch") || cloneText.includes("expired") || cloneText.includes("missing_right")) {
        this.invalidateGrant(ep.origin)
        return await attempt(true)
      }
    }
    return first
  }

  async ensureRemoteReady(rawBaseUrl: string, timeoutMs = 15_000): Promise<Record<string, unknown>> {
    const { response } = await this.signedFetch(rawBaseUrl, "POST", "/v1/infer/ensure", "{}", {
      timeoutMs
    })
    if (!response.ok) {
      const txt = await response.text().catch(() => "")
      throw new Error(`Remote /v1/infer/ensure failed (HTTP ${response.status}): ${txt.slice(0, 200)}`)
    }
    return (await response.json()) as Record<string, unknown>
  }

  async cancelRemoteRequest(rawBaseUrl: string, requestId: string, timeoutMs = 1_500): Promise<boolean> {
    if (!requestId) return false
    try {
      const { response } = await this.signedFetch(
        rawBaseUrl,
        "POST",
        "/v1/infer/cancel",
        JSON.stringify({ requestId }),
        { timeoutMs, retryOnStaleEpoch: false }
      )
      if (!response.ok) return false
      const parsed = (await response.json()) as Record<string, unknown>
      return parsed["cancelled"] === true
    } catch {
      return false
    }
  }

  async qualifyRemoteHost(rawBaseUrl: string, timeoutMs = 60_000): Promise<Record<string, unknown>> {
    const t0 = performance.now()
    const { response } = await this.signedFetch(rawBaseUrl, "POST", "/v1/infer/qualify", "{}", {
      timeoutMs
    })
    if (response.ok) {
      const rttMs = Math.round((performance.now() - t0) * 10) / 10
      const body = (await response.json()) as Record<string, unknown>
      return { ok: true, rttMs, body, ...body }
    }
    if (response.status !== 404) {
      const txt = await response.text().catch(() => "")
      throw new Error(`Remote /v1/infer/qualify failed (HTTP ${response.status}): ${txt.slice(0, 200)}`)
    }
    // Upstream psionic-qwen4-serve does not expose /qualify; run a real signed
    // props + 12-token chat probe over Tailscale to measure genuine RTT & tok/s.
    const propsT0 = performance.now()
    const props = await this.fetchRemoteProps(rawBaseUrl, Math.min(timeoutMs, 10_000)).catch(
      () => ({} as Record<string, unknown>)
    )
    const rttMs = Math.round((performance.now() - propsT0) * 10) / 10
    const probeT0 = performance.now()
    const chatBody = JSON.stringify({
      model: "qwen4-35b-a3b",
      stream: false,
      max_tokens: 12,
      temperature: 0,
      messages: [{ role: "user", content: "Reply with OK only." }]
    })
    const { response: chatRes } = await this.signedFetch(
      rawBaseUrl,
      "POST",
      "/v1/chat/completions",
      chatBody,
      { timeoutMs }
    )
    const probeMs = Math.max(1, Math.round((performance.now() - probeT0) * 10) / 10)
    if (!chatRes.ok) {
      const txt = await chatRes.text().catch(() => "")
      throw new Error(`Remote qualification probe failed (HTTP ${chatRes.status}): ${txt.slice(0, 200)}`)
    }
    const chatJson = (await chatRes.json().catch(() => ({}))) as Record<string, unknown>
    const usage =
      typeof chatJson["usage"] === "object" && chatJson["usage"] !== null
        ? (chatJson["usage"] as Record<string, unknown>)
        : {}
    const completionTokens =
      typeof usage["completion_tokens"] === "number" ? usage["completion_tokens"] : 1
    const timings =
      typeof chatJson["timings"] === "object" && chatJson["timings"] !== null
        ? (chatJson["timings"] as Record<string, unknown>)
        : {}
    const measuredTokPerSec =
      typeof timings["predicted_per_second"] === "number" && timings["predicted_per_second"] > 0
        ? Math.round(timings["predicted_per_second"] * 10) / 10
        : Math.round(((completionTokens * 1000) / probeMs) * 10) / 10
    return {
      ok: true,
      mode: "signed_chat_probe",
      rttMs,
      probeMs,
      tokPerSec: measuredTokPerSec,
      completionTokens,
      props
    }
  }

  async fetchRemoteProps(rawBaseUrl: string, timeoutMs = 5_000): Promise<Record<string, unknown>> {
    const { response } = await this.signedFetch(rawBaseUrl, "GET", "/v1/infer/props", "", {
      timeoutMs
    })
    if (!response.ok) {
      throw new Error(`Remote /v1/infer/props failed (HTTP ${response.status})`)
    }
    return (await response.json()) as Record<string, unknown>
  }

  async fetchInferInfo(rawBaseUrl: string, timeoutMs = 5_000): Promise<Record<string, unknown>> {
    const ep = resolvePsionicQwen4Endpoint(rawBaseUrl, { allowRemote: true })
    const res = await this.fetchFn(`${ep.origin}/v1/infer/info`, {
      method: "GET",
      signal: AbortSignal.timeout(timeoutMs)
    })
    if (!res.ok) {
      throw new Error(`Remote /v1/infer/info failed (HTTP ${res.status})`)
    }
    return (await res.json()) as Record<string, unknown>
  }

  async controlRemotePylon(
    rawBaseUrl: string,
    patch: {
      readonly earnEnabled?: boolean | undefined
      readonly paused?: boolean | undefined
      readonly onlyOnAc?: boolean | undefined
      readonly simulatedAcPower?: boolean | null | undefined
      readonly localKvReservePct?: number | undefined
    },
    timeoutMs = 5_000
  ): Promise<Record<string, unknown>> {
    const { response } = await this.signedFetch(
      rawBaseUrl,
      "POST",
      "/v1/infer/pylon",
      JSON.stringify(patch),
      { timeoutMs }
    )
    if (!response.ok) {
      const txt = await response.text().catch(() => "")
      throw new Error(`Remote /v1/infer/pylon failed (HTTP ${response.status}): ${txt.slice(0, 160)}`)
    }
    return (await response.json()) as Record<string, unknown>
  }

  /**
   * Builds a `ResolvedAgentQInferenceRoute` for `agentQProviderPlugin.ts` targeting a
   * remote Tailscale `openagents-host` inference gateway.
   */
  async buildAgentQRoute(input: {
    readonly baseUrl: string
    readonly hostLabel: string
    readonly sessionId: string
    readonly executionHostId: string
    readonly executionCwd: string
    readonly tierScope?: "local" | "tailnet" | undefined
    readonly backend?: "cuda" | "metal" | "unknown" | undefined
    readonly gpuName?: string | undefined
    readonly contextLimit?: number | undefined
    readonly mtpActive?: boolean | undefined
    readonly visionReady?: boolean | undefined
    readonly rttMs?: number | undefined
    readonly secretEgressPolicy?: QSecretEgressPolicy | undefined
    readonly failoverPolicy?: QSplitFailoverPolicy | undefined
  }) {
    const ep = resolvePsionicQwen4Endpoint(input.baseUrl, { allowRemote: true })
    const grant = await this.ensureInferGrant(ep.origin, { scope: input.tierScope })
    const sessionCacheKey = computeRemoteSessionCacheKey({
      deviceId: this.devicePubkey,
      sessionId: input.sessionId,
      executionHostId: input.executionHostId,
      cwd: input.executionCwd
    })
    return {
      kind: "remote_tailnet" as const,
      hostId: grant.hostId,
      hostLabel: input.hostLabel,
      baseUrl: ep.origin,
      cancelUrl: `${ep.origin}/v1/infer/cancel`,
      sessionCacheKey,
      contextLimit: input.contextLimit ?? 262_144,
      visionReady: input.visionReady === true,
      mtpActive: input.mtpActive === true,
      backend: input.backend ?? "cuda",
      ...(input.gpuName ? { gpuName: input.gpuName } : {}),
      ...(input.rttMs !== undefined ? { rttMs: input.rttMs } : {}),
      secretEgressPolicy: input.secretEgressPolicy ?? ("scrub_secrets" as const),
      failoverPolicy: input.failoverPolicy ?? ("ask" as const),
      signRequest: (req: {
        readonly method: string
        readonly path: string
        readonly body: string | Uint8Array
        readonly requestId?: string | undefined
      }) =>
        signRemoteInferRequestHeaders({
          hostId: grant.hostId,
          grantId: grant.grantId,
          grantEpoch: grant.epoch,
          devicePubkey: grant.devicePubkey,
          grantSecretHex: grant.grantSecretHex,
          method: req.method,
          path: req.path,
          body: req.body,
          requestId: req.requestId,
          sessionCacheKey
        }),
      cancelRequest: (requestId: string) => this.cancelRemoteRequest(ep.origin, requestId)
    }
  }

  /**
   * Claims a single-use `oat1_...` Cloud GPU E2EE tunnel invite (Wave C2, #14412), pins the
   * ChaCha20-Poly1305 session in memory ONLY (never persisted to disk), and returns a live
   * `ResolvedAgentQInferenceRoute` enforcing mandatory `external_cloud` secret scrubbing.
   */
  async claimTunnelInvite(
    oat1Invite: string,
    opts: {
      readonly sessionId: string
      readonly executionHostId: string
      readonly executionCwd: string
      readonly failoverPolicy?: QSplitFailoverPolicy | undefined
      readonly allowLoopbackRelay?: boolean | undefined
      readonly requirePqc?: boolean | undefined
      readonly handshakeTimeoutMs?: number | undefined
      readonly keepaliveMs?: number | undefined
      readonly autoUpgradeDirectUdp?: boolean | undefined
      readonly p2pUpgradeTimeoutMs?: number | undefined
      readonly onP2pUpgrade?: ((res: RemoteTunnelP2pResult) => void) | undefined
      readonly onTelemetry?: ConnectRemoteTunnelOptions["onTelemetry"]
      readonly onClose?: ConnectRemoteTunnelOptions["onClose"]
    }
  ): Promise<ClaimedCloudTunnelSession> {
    const transport = await RemoteTunnelTransport.connect(oat1Invite, {
      devicePubkeyHex: this.devicePubkey,
      allowLoopbackRelay: opts.allowLoopbackRelay,
      requirePqc: opts.requirePqc,
      handshakeTimeoutMs: opts.handshakeTimeoutMs,
      keepaliveMs: opts.keepaliveMs,
      onTelemetry: opts.onTelemetry,
      onClose: opts.onClose
    })
    const bridge = await transport.ensureLoopbackBridge()
    const telemetry = transport.getTelemetry()
    const p2pUpgradePromise =
      opts.autoUpgradeDirectUdp === false
        ? undefined
        : transport
            .attemptP2pDirectUdpUpgrade({
              timeoutMs: opts.p2pUpgradeTimeoutMs ?? 1_500
            })
            .then((res) => {
              opts.onP2pUpgrade?.(res)
              return res
            })
            .catch((err): RemoteTunnelP2pResult => {
              const fallback: RemoteTunnelP2pResult = {
                upgraded: false,
                status: "relay",
                reason: err instanceof Error ? err.message : String(err)
              }
              opts.onP2pUpgrade?.(fallback)
              return fallback
            })
    const sessionCacheKey = computeRemoteSessionCacheKey({
      deviceId: this.devicePubkey,
      sessionId: opts.sessionId,
      executionHostId: opts.executionHostId,
      cwd: opts.executionCwd
    })
    const ep = resolvePsionicQwen4Endpoint(transport.virtualOrigin, {
      allowRemote: true,
      allowE2eeTunnel: true
    })
    return {
      transport,
      telemetry,
      ...(p2pUpgradePromise ? { p2pUpgradePromise } : {}),
      route: {
        kind: "cloud_e2ee_tunnel",
        trustTier: "external_cloud",
        hostId: telemetry.hostId,
        hostLabel: telemetry.label,
        baseUrl: ep.origin,
        transportUrl: bridge.baseUrl,
        extraHeaders: { [bridge.authHeaderName]: bridge.authToken },
        fetchImpl: transport.fetchImpl,
        cancelUrl: ep.cancelUrl,
        sessionCacheKey,
        contextLimit: telemetry.contextTokens ?? 262_144,
        visionReady: telemetry.visionReady === true,
        mtpActive: telemetry.mtpReady === true,
        backend: telemetry.backend,
        ...(telemetry.gpuName ? { gpuName: telemetry.gpuName } : {}),
        zdr: telemetry.zdr,
        attestationKind: telemetry.attestationKind,
        secretEgressPolicy: "scrub_secrets",
        failoverPolicy: opts.failoverPolicy ?? "ask",
        cancelRequest: async (requestId: string) => {
          const localAborted = transport.cancelByRequestId(requestId)
          try {
            const resp = await transport.fetchImpl(`${ep.origin}/v1/infer/cancel`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ requestId }),
              signal: AbortSignal.timeout(1_500)
            })
            if (resp.ok) {
              const parsed = (await resp.json()) as Record<string, unknown>
              return localAborted || parsed["cancelled"] === true
            }
          } catch (err) { recordNonFatalError("remoteQwen4Client", err) }
          return localAborted
        }
      },
      close: () => transport.close()
    }
  }

  /**
   * Claims a standing non-Tailscale Cloud GPU endpoint via Transport B (`direct_https_pinned`):
   * pins TLS SPKI SHA-256, exchanges the one-time 256-bit `X-OA-Claim-Token` for an `HA_INFER`
   * HMAC-SHA256 grant, starts an authenticated loopback SPKI-pinned bridge for OpenCode's HTTP
   * stack, and forces `external_cloud` secret scrubbing.
   */
  async claimDirectHttpsEndpoint(
    input: ClaimDirectHttpsEndpointInput
  ): Promise<ClaimedDirectHttpsSession> {
    const parsedUrl = new URL(input.baseUrl.trim())
    const isTestLoopback =
      input.allowLoopbackHttpsForTests === true &&
      parsedUrl.protocol === "https:" &&
      (parsedUrl.hostname === "127.0.0.1" || parsedUrl.hostname === "localhost")
    if (!isTestLoopback) {
      const ep = resolvePsionicQwen4Endpoint(input.baseUrl, {
        allowRemote: true,
        allowPinnedHttps: true
      })
      if (ep.targetClass !== "direct_https_pinned") {
        throw new Error(`Expected public pinned HTTPS cloud GPU URL, got "${ep.targetClass}".`)
      }
    }
    const cleanToken = input.claimToken.trim()
    if (cleanToken.length < 32) {
      throw new Error("Direct HTTPS cloud GPU claim requires a >= 32-char one-time claim token.")
    }
    const pinnedFetch = createSpkiPinnedHttpsFetch(input.tlsSpkiSha256, {
      rejectUnauthorized: input.rejectUnauthorized
    })
    const origin = parsedUrl.origin
    const timeoutMs = input.timeoutMs ?? 8_000

    // 1. Exchange one-time X-OA-Claim-Token for HA_INFER grant
    const grantRes = await pinnedFetch(`${origin}/v1/infer/grant`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-oa-claim-token": cleanToken
      },
      body: JSON.stringify({
        device: this.devicePubkey,
        label: this.deviceLabel
      }),
      signal: AbortSignal.timeout(timeoutMs)
    })
    if (!grantRes.ok) {
      const txt = await grantRes.text().catch(() => "")
      throw new Error(
        `Pinned HTTPS cloud GPU ${origin} refused one-time claim token (HTTP ${grantRes.status}): ${txt.slice(0, 160)}`
      )
    }
    const grantData = (await grantRes.json()) as Record<string, unknown>
    if (
      grantData["ok"] !== true ||
      typeof grantData["hostId"] !== "string" ||
      typeof grantData["grantId"] !== "string" ||
      typeof grantData["grantSecretHex"] !== "string" ||
      typeof grantData["epoch"] !== "number"
    ) {
      throw new Error(`Malformed /v1/infer/grant reply from ${origin}.`)
    }
    const grant: CachedRemoteInferGrant = {
      hostId: grantData["hostId"],
      baseUrl: origin,
      grantId: grantData["grantId"],
      epoch: grantData["epoch"],
      expiresAtMs:
        typeof grantData["expiresAtMs"] === "number"
          ? grantData["expiresAtMs"]
          : Date.now() + 7 * 86_400_000,
      grantSecretHex: grantData["grantSecretHex"],
      devicePubkey: this.devicePubkey
    }

    // 2. Probe /v1/infer/info over the SPKI-pinned connection
    let infoJson: Record<string, unknown> = {}
    try {
      const infoRes = await pinnedFetch(`${origin}/v1/infer/info`, {
        method: "GET",
        signal: AbortSignal.timeout(timeoutMs)
      })
      if (infoRes.ok) {
        infoJson = (await infoRes.json()) as Record<string, unknown>
      }
    } catch (err) { recordNonFatalError("remoteQwen4Client", err) }

    // 3. Spin up authenticated 127.0.0.1:0 bridge enforcing SPKI pin for @opencode/sdk/effect
    const bridgeToken = crypto.randomBytes(32).toString("hex")
    const bridgeServer = http.createServer((req, res) => {
      const supplied = String(req.headers["x-oa-bridge-token"] ?? "")
      if (
        supplied.length !== bridgeToken.length ||
        !crypto.timingSafeEqual(Buffer.from(supplied, "utf8"), Buffer.from(bridgeToken, "utf8"))
      ) {
        res.writeHead(403, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: false, code: "bridge_auth_required" }))
        return
      }
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(c))
      req.on("end", () => {
        const ac = new AbortController()
        req.socket.on("close", () => {
          if (!res.writableEnded) ac.abort()
        })
        const fwdHeaders: Record<string, string> = {}
        for (const [k, v] of Object.entries(req.headers)) {
          const kl = k.toLowerCase()
          if (kl === "host" || kl === "connection" || kl === "content-length" || kl === "x-oa-bridge-token") {
            continue
          }
          if (typeof v === "string") fwdHeaders[kl] = v
        }
        const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined
        void pinnedFetch(`${origin}${req.url || "/"}`, {
          method: req.method || "GET",
          headers: fwdHeaders,
          ...(body && req.method !== "GET" && req.method !== "HEAD" ? { body } : {}),
          signal: ac.signal
        })
          .then(async (resp) => {
            const outHeaders: Record<string, string> = {}
            resp.headers.forEach((v, k) => {
              if (k.toLowerCase() !== "transfer-encoding" && k.toLowerCase() !== "content-length") {
                outHeaders[k] = v
              }
            })
            res.writeHead(resp.status, outHeaders)
            if (!resp.body) {
              res.end()
              return
            }
            const reader = resp.body.getReader()
            try {
              while (true) {
                const { value, done } = await reader.read()
                if (done) break
                if (value && !res.destroyed) res.write(Buffer.from(value))
              }
            } finally {
              try {
                await reader.cancel()
              } catch (err) { recordNonFatalError("remoteQwen4Client", err) }
              if (!res.writableEnded) res.end()
            }
          })
          .catch((err) => {
            if (!res.headersSent) {
              res.writeHead(502, { "content-type": "application/json" })
              res.end(
                JSON.stringify({
                  ok: false,
                  code: "spki_bridge_error",
                  error: err instanceof Error ? err.message : String(err)
                })
              )
            } else if (!res.writableEnded) {
              res.end()
            }
          })
      })
    })
    await remoteQwen4Runtime.runPromise(
      Effect.callback<void, RemoteQwen4ClientError>((resume) => {
        let settled = false
        const onError = (err: Error) => {
          if (settled) return
          settled = true
          resume(Effect.fail(toRemoteQwen4Error(err)))
        }
        bridgeServer.once("error", onError)
        bridgeServer.listen(0, "127.0.0.1", () => {
          if (settled) return
          settled = true
          bridgeServer.removeListener("error", onError)
          resume(Effect.void)
        })
        return Effect.sync(() => {
          if (!settled) {
            settled = true
            bridgeServer.removeListener("error", onError)
            bridgeServer.close()
          }
        })
      })
    )
    bridgeServer.unref()
    const bridgeAddr = bridgeServer.address() as AddressInfo
    const bridgeBaseUrl = `http://127.0.0.1:${bridgeAddr.port}`

    const sessionCacheKey = computeRemoteSessionCacheKey({
      deviceId: this.devicePubkey,
      sessionId: input.sessionId,
      executionHostId: input.executionHostId,
      cwd: input.executionCwd
    })

    const signRequest = (req: {
      readonly method: string
      readonly path: string
      readonly body: string | Uint8Array
      readonly requestId?: string | undefined
    }) =>
      signRemoteInferRequestHeaders({
        hostId: grant.hostId,
        grantId: grant.grantId,
        grantEpoch: grant.epoch,
        devicePubkey: grant.devicePubkey,
        grantSecretHex: grant.grantSecretHex,
        method: req.method,
        path: req.path,
        body: req.body,
        requestId: req.requestId,
        sessionCacheKey
      })

    const backendRaw = typeof infoJson["backend"] === "string" ? infoJson["backend"].toLowerCase() : ""
    const backend: "cuda" | "metal" | "unknown" =
      backendRaw === "cuda" ? "cuda" : backendRaw === "metal" ? "metal" : "unknown"
    const models = Array.isArray(infoJson["models"]) ? infoJson["models"] : []
    const firstModel =
      models.length > 0 && typeof models[0] === "object" && models[0] !== null
        ? (models[0] as Record<string, unknown>)
        : null

    return {
      grant,
      route: {
        kind: "cloud_https_pinned",
        trustTier: "external_cloud",
        hostId: grant.hostId,
        hostLabel:
          input.hostLabel?.trim() ||
          (typeof infoJson["label"] === "string" ? infoJson["label"] : parsedUrl.hostname),
        baseUrl: origin,
        transportUrl: bridgeBaseUrl,
        extraHeaders: { "x-oa-bridge-token": bridgeToken },
        fetchImpl: pinnedFetch,
        cancelUrl: `${origin}/v1/infer/cancel`,
        sessionCacheKey,
        contextLimit:
          typeof firstModel?.["contextTokens"] === "number"
            ? (firstModel["contextTokens"] as number)
            : 262_144,
        visionReady: firstModel?.["visionReady"] === true,
        mtpActive: firstModel?.["mtpReady"] === true,
        backend,
        ...(typeof infoJson["gpuName"] === "string" && infoJson["gpuName"].length > 0
          ? { gpuName: infoJson["gpuName"] }
          : {}),
        zdr: infoJson["zdr"] === true,
        attestationKind: "none",
        secretEgressPolicy: "scrub_secrets",
        failoverPolicy: input.failoverPolicy ?? "ask",
        signRequest,
        cancelRequest: async (requestId: string) => {
          try {
            const body = JSON.stringify({ requestId })
            const signed = signRequest({ method: "POST", path: "/v1/infer/cancel", body })
            const resp = await pinnedFetch(`${origin}/v1/infer/cancel`, {
              method: "POST",
              headers: { "content-type": "application/json", ...signed.headers },
              body,
              signal: AbortSignal.timeout(1_500)
            })
            if (!resp.ok) return false
            const parsed = (await resp.json()) as Record<string, unknown>
            return parsed["cancelled"] === true
          } catch {
            return false
          }
        }
      },
      close: () => {
        try {
          bridgeServer.close()
        } catch (err) { recordNonFatalError("remoteQwen4Client", err) }
      }
    }
  }
}

/**
 * Adapts a `RemoteQwen4Client` target into a concrete Effect v4 `QLlmRouteApi` (`OO-03`),
 * preserving `IE-02` `Snapshot A + B` prefix canonicalization and `< 20 ms` `AbortSignal` cancel.
 */
export const makeRemoteQwen4LlmRoute = (input: {
  readonly client: RemoteQwen4Client
  readonly baseUrl: string
  readonly executionHostId: string
  readonly executionCwd: string
  readonly tierScope?: "local" | "tailnet" | undefined
}): QLlmRouteApi => {
  const ep = resolvePsionicQwen4Endpoint(input.baseUrl, { allowRemote: true })
  return {
    routeId: `route.remote-qwen4:${ep.origin}`,
    isLocalZeroCost: true,
    prewarmPrefix: async (systemMessages) => {
      const grant = await input.client.ensureInferGrant(ep.origin, { scope: input.tierScope })
      return await prewarmAgentQSystemPrefix(
        ep.origin,
        systemMessages,
        undefined,
        "low",
        undefined,
        {
          allowRemote: true,
          signRequest: (req) =>
            signRemoteInferRequestHeaders({
              hostId: grant.hostId,
              grantId: grant.grantId,
              grantEpoch: grant.epoch,
              devicePubkey: grant.devicePubkey,
              grantSecretHex: grant.grantSecretHex,
              method: req.method,
              path: req.path,
              body: req.body
            })
        }
      )
    },
    complete: async (req) => {
      const sessionCacheKey = computeRemoteSessionCacheKey({
        deviceId: input.client.getDevicePubkey(),
        sessionId: req.sessionId,
        executionHostId: input.executionHostId,
        cwd: input.executionCwd
      })
      const normalized = normalizeAgentQQwen4RequestBody({
        messages: [...req.messages],
        ...(req.tools ? { tools: [...req.tools] } : {}),
        stream: false
      })
      normalized["stream"] = false
      const reqId = `oa-llm-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`
      const onAbort = () => {
        void input.client.cancelRemoteRequest(ep.origin, reqId)
      }
      req.signal?.addEventListener("abort", onAbort, { once: true })
      try {
        const { response } = await input.client.signedFetch(
          ep.origin,
          "POST",
          "/v1/chat/completions",
          JSON.stringify(normalized),
          {
            requestId: reqId,
            sessionCacheKey,
            signal: req.signal,
            scope: input.tierScope
          }
        )
        if (!response.ok) {
          const txt = await response.text().catch(() => "")
          throw new Error(`Remote Qwen4 complete failed (HTTP ${response.status}): ${txt.slice(0, 160)}`)
        }
        const json = (await response.json()) as Record<string, unknown>
        const choices = Array.isArray(json["choices"]) ? (json["choices"] as Array<Record<string, unknown>>) : []
        const msg =
          typeof choices[0]?.["message"] === "object" && choices[0]?.["message"] !== null
            ? (choices[0]["message"] as Record<string, unknown>)
            : {}
        const usage =
          typeof json["usage"] === "object" && json["usage"] !== null
            ? (json["usage"] as Record<string, unknown>)
            : {}
        const ptd =
          typeof usage["prompt_tokens_details"] === "object" && usage["prompt_tokens_details"] !== null
            ? (usage["prompt_tokens_details"] as Record<string, unknown>)
            : {}
        return {
          content: typeof msg["content"] === "string" ? msg["content"] : "",
          ...(typeof msg["reasoning_content"] === "string"
            ? { reasoningContent: msg["reasoning_content"] }
            : {}),
          promptTokens: typeof usage["prompt_tokens"] === "number" ? usage["prompt_tokens"] : 0,
          completionTokens:
            typeof usage["completion_tokens"] === "number" ? usage["completion_tokens"] : 0,
          cachedTokens:
            typeof ptd["cached_tokens"] === "number"
              ? ptd["cached_tokens"]
              : typeof usage["cached_tokens"] === "number"
                ? usage["cached_tokens"]
                : 0
        }
      } finally {
        req.signal?.removeEventListener("abort", onAbort)
      }
    }
  }
}

export const RemoteQwen4LlmRouteLayer = (
  input: Parameters<typeof makeRemoteQwen4LlmRoute>[0]
): Layer.Layer<QLlmRoute> => Layer.succeed(QLlmRoute, makeRemoteQwen4LlmRoute(input))
