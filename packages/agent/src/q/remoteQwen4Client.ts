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
import os from "node:os"
import path from "node:path"
import type { QSecretEgressPolicy, QSplitFailoverPolicy } from "@openagentsinc/shared/agent-q-routing.ts"
import { resolvePsionicQwen4Endpoint } from "../providers/qwen4WorkspaceContext.ts"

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
    } catch {
      // create fresh
    }
    const created = crypto.randomBytes(32).toString("hex")
    try {
      fs.mkdirSync(this.stateDir, { recursive: true, mode: 0o700 })
      fs.writeFileSync(idPath, `${created}\n`, { mode: 0o600 })
    } catch {
      // non-fatal
    }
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
    } catch {
      // ignore absent/corrupt cache
    }
  }

  private persistCachedGrants(): void {
    if (!this.stateDir) return
    const file = path.join(this.stateDir, "infer-grants.json")
    try {
      fs.mkdirSync(this.stateDir, { recursive: true, mode: 0o700 })
      fs.writeFileSync(file, JSON.stringify([...this.grantsByBaseUrl.values()], null, 2), {
        mode: 0o600
      })
    } catch {
      // non-fatal
    }
  }

  invalidateGrant(baseUrl: string): void {
    try {
      const ep = resolvePsionicQwen4Endpoint(baseUrl, { allowRemote: true })
      this.grantsByBaseUrl.delete(ep.origin)
      this.persistCachedGrants()
    } catch {
      // ignore
    }
  }

  async ensureInferGrant(
    rawBaseUrl: string,
    opts?: { readonly forceRenew?: boolean | undefined; readonly timeoutMs?: number | undefined }
  ): Promise<CachedRemoteInferGrant> {
    const ep = resolvePsionicQwen4Endpoint(rawBaseUrl, { allowRemote: true })
    const cached = this.grantsByBaseUrl.get(ep.origin)
    if (!opts?.forceRenew && cached && cached.expiresAtMs > Date.now() + 60_000) {
      return cached
    }
    const res = await this.fetchFn(`${ep.origin}/v1/infer/grant`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        device: this.devicePubkey,
        label: this.deviceLabel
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
    this.grantsByBaseUrl.set(ep.origin, grant)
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
    }
  ): Promise<{ readonly response: Response; readonly requestId: string; readonly grant: CachedRemoteInferGrant }> {
    const ep = resolvePsionicQwen4Endpoint(rawBaseUrl, { allowRemote: true })
    const attempt = async (forceRenew: boolean) => {
      const grant = await this.ensureInferGrant(ep.origin, { forceRenew })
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
    const { response } = await this.signedFetch(rawBaseUrl, "POST", "/v1/infer/qualify", "{}", {
      timeoutMs
    })
    if (!response.ok) {
      const txt = await response.text().catch(() => "")
      throw new Error(`Remote /v1/infer/qualify failed (HTTP ${response.status}): ${txt.slice(0, 200)}`)
    }
    return (await response.json()) as Record<string, unknown>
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
    const grant = await this.ensureInferGrant(ep.origin)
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
      cancelUrl: ep.cancelUrl,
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
}
