/**
 * PLANE_0_OWNED NIP-HOST `HA_INFER` Request Signing & Cloud Tailscale Reachability
 * (`apps/daemon/host-infer.coax` `hi_derive_grant_secret` + `hi_sign_request` + `hi_verify_signed_request`).
 */
import crypto from "node:crypto"
import type { DesktopGrantRecord, DesktopHostPresence } from "@openagentsinc/shared/desktop-host.ts"
import type { DesktopHostTelemetry } from "@openagentsinc/shared/desktop-host-telemetry.ts"

const HEX64_RE = /^[0-9a-f]{64}$/i

export interface Plane0HostInferAuth {
  readonly hostId: string
  readonly grantId: string
  readonly devicePubkey: string
  readonly grantEpoch: number
  readonly grantSecretHex?: string | undefined
  readonly hostSecretHex?: string | undefined
}

export interface DesktopGrantInferAuthFields {
  readonly devicePubkey?: string | undefined
  readonly grantSecretHex?: string | undefined
  readonly hostSecretHex?: string | undefined
}

export type DesktopHostPresenceWithInferAuth = Omit<DesktopHostPresence, "activeGrants"> & {
  readonly hostPubkey?: string | undefined
  readonly devicePubkey?: string | undefined
  readonly grantSecretHex?: string | undefined
  readonly hostSecretHex?: string | undefined
  readonly hostAuth?: Plane0HostInferAuth | undefined
  readonly activeGrants: ReadonlyArray<DesktopGrantRecord & DesktopGrantInferAuthFields>
}

export interface ProjectOwnedHostCandidatesOptions {
  readonly hostedCloud?: boolean | undefined
  readonly nowMs?: number | undefined
}

export const isTailscaleCgnatIpv4 = (host: string): boolean => {
  const m = /^100\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host.trim())
  if (!m) return false
  const b = Number(m[1])
  const c = Number(m[2])
  const d = Number(m[3])
  return b >= 64 && b <= 127 && c >= 0 && c <= 255 && d >= 0 && d <= 255
}

export const isTailscalePrivateAddress = (hostname: string): boolean => {
  const clean = hostname.trim().replace(/^\[|\]$/g, "").toLowerCase()
  if (clean.length === 0) return true
  if (isTailscaleCgnatIpv4(clean)) return true
  if (clean.startsWith("fd7a:115c:a1e0:")) return true
  return false
}

/**
 * When running on hosted cloud (`VERCEL === "1"`), private `100.64.0.0/10` Tailscale CGNAT IPs
 * and non-HTTPS tailnet endpoints are unreachable unless a public `https://` tunnel/endpoint exists.
 */
export const isEndpointReachableFromHostedCloud = (rawUrl: string): boolean => {
  try {
    const parsed = new URL(rawUrl.trim())
    if (parsed.protocol !== "https:") return false
    if (isTailscalePrivateAddress(parsed.hostname)) return false
    return true
  } catch {
    return false
  }
}

export const selectOwnedHostEndpointUrl = (input: {
  readonly host: DesktopHostPresence
  readonly tel: DesktopHostTelemetry
  readonly explicitUrlTag: string | undefined
  readonly hostedCloud: boolean
}): string => {
  const { host, tel, explicitUrlTag, hostedCloud } = input
  const tailnet = host.tailnet
  const inferPort = tailnet?.inferPort ?? tel.tailnetInferPort ?? 47110
  const tailnetIp = tailnet?.ipv4?.trim() || tel.tailnetIpv4?.trim() || ""
  const hostAddr = host.hostname.trim()
  const isReachableHostname =
    hostAddr === "127.0.0.1" ||
    hostAddr === "localhost" ||
    hostAddr.endsWith(".ts.net") ||
    hostAddr.endsWith(".tailnet")

  const candidates: Array<string> = []
  if (tailnet?.httpsServeUrl && tailnet.httpsServeUrl.trim().length > 0) {
    candidates.push(tailnet.httpsServeUrl.trim())
  }
  if (explicitUrlTag && explicitUrlTag.length > 0) {
    candidates.push(explicitUrlTag)
  }
  if (tailnet?.magicDnsName && tailnet.magicDnsName.trim().length > 0) {
    candidates.push(`http://${tailnet.magicDnsName.trim()}:${inferPort}`)
  }
  if (tailnetIp.length > 0) {
    candidates.push(`http://${tailnetIp}:${inferPort}`)
  }
  if (tel.tailnetInferPort !== undefined && isReachableHostname) {
    candidates.push(`http://${hostAddr}:${inferPort}`)
  }

  for (const candidate of candidates) {
    if (!hostedCloud || isEndpointReachableFromHostedCloud(candidate)) {
      return candidate
    }
  }
  return ""
}

const findCapValue = (capabilities: ReadonlyArray<string>, prefix: string): string | undefined => {
  const fullPrefix = `${prefix}=`
  const hit = capabilities.find((c) => c.startsWith(fullPrefix))
  if (!hit) return undefined
  const val = hit.slice(fullPrefix.length).trim()
  return val.length > 0 ? val : undefined
}

export const extractPlane0HostInferAuth = (
  host: DesktopHostPresenceWithInferAuth,
  nowMs?: number
): Plane0HostInferAuth | undefined => {
  if (host.hostAuth !== undefined) return host.hostAuth

  const activeInferGrant = host.activeGrants.find(
    (g) =>
      g.revokedAtMs === null &&
      g.rights.includes("infer") &&
      (nowMs === undefined || g.expiresAtMs > nowMs)
  )

  const hostId = (
    host.hostPubkey ??
    findCapValue(host.capabilities, "host_pubkey") ??
    findCapValue(host.capabilities, "infer_host_id") ??
    host.id
  ).trim()

  const grantId = (
    activeInferGrant?.id ??
    findCapValue(host.capabilities, "infer_grant_id") ??
    ""
  ).trim()

  const grantExt = activeInferGrant as
    | (DesktopGrantRecord & DesktopGrantInferAuthFields)
    | undefined

  const devicePubkey = (
    grantExt?.devicePubkey ??
    host.devicePubkey ??
    findCapValue(host.capabilities, "infer_device_pubkey") ??
    ""
  ).trim()

  const rawCapEpoch = findCapValue(host.capabilities, "infer_grant_epoch")
  const grantEpoch =
    activeInferGrant?.epoch ??
    (rawCapEpoch !== undefined && Number.isFinite(Number(rawCapEpoch))
      ? Math.max(0, Math.trunc(Number(rawCapEpoch)))
      : host.epoch)

  const grantSecretHex = (
    grantExt?.grantSecretHex ??
    host.grantSecretHex ??
    findCapValue(host.capabilities, "infer_grant_secret_hex") ??
    ""
  ).trim()

  const hostSecretHex = (
    grantExt?.hostSecretHex ??
    host.hostSecretHex ??
    findCapValue(host.capabilities, "infer_host_secret_hex") ??
    ""
  ).trim()

  if (
    hostId.length === 0 ||
    grantId.length === 0 ||
    devicePubkey.length === 0 ||
    (grantSecretHex.length === 0 && hostSecretHex.length === 0)
  ) {
    return undefined
  }

  return {
    hostId,
    grantId,
    devicePubkey,
    grantEpoch,
    ...(grantSecretHex.length > 0 ? { grantSecretHex } : {}),
    ...(hostSecretHex.length > 0 ? { hostSecretHex } : {})
  }
}

/**
 * Mirrors `hi_derive_grant_secret` (`apps/daemon/host-infer.coax:292-307`):
 * `SHA256_BYTES(utf8("${hostSecretHexLower}:infer:${grantId}:${devicePubkey}"))`,
 * or decodes an explicit 32-byte (64-hex) `grantSecretHex`.
 */
export const derivePlane0GrantSecret32 = (auth: Plane0HostInferAuth): Buffer | null => {
  if (auth.grantSecretHex && HEX64_RE.test(auth.grantSecretHex.trim())) {
    return Buffer.from(auth.grantSecretHex.trim().toLowerCase(), "hex")
  }
  if (
    auth.hostSecretHex &&
    HEX64_RE.test(auth.hostSecretHex.trim()) &&
    HEX64_RE.test(auth.grantId.trim()) &&
    HEX64_RE.test(auth.devicePubkey.trim())
  ) {
    const preimage = `${auth.hostSecretHex.trim().toLowerCase()}:infer:${auth.grantId.trim()}:${auth.devicePubkey.trim()}`
    return crypto.createHash("sha256").update(preimage, "utf8").digest()
  }
  return null
}

/**
 * Mirrors `hi_sign_request` & `hi_verify_signed_request` (`apps/daemon/host-infer.coax:310-344, 1402-1431`):
 * Signs `METHOD + "\n" + canonical_path + "\n" + ts_ms + "\n" + req_id + "\n" + body_sha256_hex`
 * with `HMAC-SHA256(grant_secret32)` and returns all 7 `X-OA-*` `HA_INFER` headers.
 */
export const buildSignedPlane0InferHeaders = (input: {
  readonly auth: Plane0HostInferAuth
  readonly method: string
  readonly url: string
  readonly bodyText: string
  readonly nowMs?: number | undefined
  readonly requestId?: string | undefined
}): Record<string, string> | null => {
  const secret32 = derivePlane0GrantSecret32(input.auth)
  if (secret32 === null || secret32.byteLength < 32) return null

  let canonicalPath = "/v1/chat/completions"
  try {
    const parsed = new URL(input.url)
    canonicalPath = parsed.pathname.length > 0 ? parsed.pathname : "/"
  } catch {
    const qIdx = input.url.indexOf("?")
    const rawPath = qIdx >= 0 ? input.url.slice(0, qIdx) : input.url
    if (rawPath.startsWith("/")) canonicalPath = rawPath
  }

  const tsMsStr = String(Math.max(1, Math.trunc(input.nowMs ?? Date.now())))
  const reqId = (
    input.requestId && input.requestId.trim().length > 0
      ? input.requestId.trim()
      : `oa-infer-${crypto.randomUUID()}`
  ).slice(0, 96)

  const bodySha256Hex = crypto.createHash("sha256").update(input.bodyText, "utf8").digest("hex")
  const signingPayload = `${input.method.toUpperCase()}\n${canonicalPath}\n${tsMsStr}\n${reqId}\n${bodySha256Hex}`
  const sigHex = crypto
    .createHmac("sha256", secret32.subarray(0, 32))
    .update(signingPayload, "utf8")
    .digest("hex")

  return {
    "X-OA-Host-Id": input.auth.hostId.trim(),
    "X-OA-Grant-Id": input.auth.grantId.trim(),
    "X-OA-Device-Pubkey": input.auth.devicePubkey.trim(),
    "X-OA-Grant-Epoch": String(Math.max(0, Math.trunc(input.auth.grantEpoch))),
    "X-OA-Timestamp-Ms": tsMsStr,
    "X-OA-Request-Id": reqId,
    "X-OA-Signature": sigHex
  }
}
