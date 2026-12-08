// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 module — E2EE cloud GPU tunnel crypto & loopback bridge helpers)
/**
 * Focused crypto, AEAD framing, directional HKDF-SHA256 rekey ratchet, and authenticated
 * loopback bridge helpers extracted from `remoteTunnelTransport.ts`.
 */
import crypto from "node:crypto"
import http from "node:http"
import type { AddressInfo } from "node:net"

export const HTUN_MSG_CLAIM_REQ = 0x10
export const HTUN_MSG_CLAIM_OK = 0x11
export const HTUN_MSG_CLAIM_ERR = 0x12
export const HTUN_MSG_CLAIM_REQ_V2 = 0x13
export const HTUN_MSG_DATA = 0x20
export const HTUN_MSG_DATA_UDP = 0x21

const X25519_SPKI_PREFIX = Buffer.from("302a300506032b656e032100", "hex")
const MLKEM768_SPKI_PREFIX = Buffer.from("308204b2300b0609608648016503040402038204a100", "hex")
export const MLKEM768_EK_BYTES = 1184
export const MLKEM768_CT_BYTES = 1088

export const buildPhase1ClaimRequest = (params: {
  readonly claimSecret: Buffer
  readonly sidBytes: Buffer
  readonly hostPk: Buffer
  readonly clientDevicePk: Buffer
  readonly clientEphPk: Buffer
  readonly decodedPqEk: Buffer | null
}): {
  readonly kexMode: "x25519_v1" | "hybrid_x25519_mlkem768_v2"
  readonly mlkemShared: Buffer | null
  readonly wireFrame: Buffer
} => {
  if (params.decodedPqEk !== null) {
    const pqPubKey = crypto.createPublicKey({
      key: Buffer.concat([MLKEM768_SPKI_PREFIX, params.decodedPqEk]),
      format: "der",
      type: "spki"
    })
    const encap = crypto.encapsulate(pqPubKey)
    if (encap.ciphertext.length !== MLKEM768_CT_BYTES || encap.sharedKey.length !== 32) {
      throw new Error("Unexpected ML-KEM-768 encapsulate output sizes.")
    }
    const mlkemShared = Buffer.from(encap.sharedKey)
    const ctHash = crypto.createHash("sha256").update(encap.ciphertext).digest()
    const claimMacV2 = crypto
      .createHmac("sha256", params.claimSecret)
      .update(
        Buffer.concat([
          Buffer.from("oa-infer-tunnel-v2:claim:", "ascii"),
          params.sidBytes,
          params.hostPk,
          params.clientDevicePk,
          params.clientEphPk,
          ctHash
        ])
      )
      .digest()
    return {
      kexMode: "hybrid_x25519_mlkem768_v2",
      mlkemShared,
      wireFrame: Buffer.concat([
        Buffer.from([HTUN_MSG_CLAIM_REQ_V2]),
        params.clientDevicePk,
        params.clientEphPk,
        encap.ciphertext,
        claimMacV2
      ])
    }
  }
  const claimMac = crypto
    .createHmac("sha256", params.claimSecret)
    .update(
      Buffer.concat([
        Buffer.from("oa-infer-tunnel-v1:claim:", "ascii"),
        params.sidBytes,
        params.hostPk,
        params.clientDevicePk,
        params.clientEphPk
      ])
    )
    .digest()
  return {
    kexMode: "x25519_v1",
    mlkemShared: null,
    wireFrame: Buffer.concat([
      Buffer.from([HTUN_MSG_CLAIM_REQ]),
      params.clientDevicePk,
      params.clientEphPk,
      claimMac
    ])
  }
}

export const derivePhase1TunnelKeysAndVerifyConfirm = (params: {
  readonly kexMode: "x25519_v1" | "hybrid_x25519_mlkem768_v2"
  readonly claimSecret: Buffer
  readonly sidBytes: Buffer
  readonly hostPk: Buffer
  readonly clientDevicePk: Buffer
  readonly clientEphPk: Buffer
  readonly ephPrivateKey: crypto.KeyObject
  readonly mlkemShared: Buffer | null
  readonly claimReply: Buffer
}): { readonly c2hKey: Buffer; readonly h2cKey: Buffer } => {
  const hostPubKey = crypto.createPublicKey({
    key: Buffer.concat([X25519_SPKI_PREFIX, params.hostPk]),
    format: "der",
    type: "spki"
  })
  const sharedSecret = crypto.diffieHellman({
    privateKey: params.ephPrivateKey,
    publicKey: hostPubKey
  })
  const ikm = params.mlkemShared ? Buffer.concat([sharedSecret, params.mlkemShared]) : sharedSecret
  const infoPrefix =
    params.kexMode === "hybrid_x25519_mlkem768_v2"
      ? "oa-infer-tunnel-v2:hybrid-mlkem768:keys:"
      : "oa-infer-tunnel-v1:keys:"
  const info = Buffer.concat([
    Buffer.from(infoPrefix, "ascii"),
    params.sidBytes,
    params.hostPk,
    params.clientDevicePk,
    params.clientEphPk
  ])
  const okm = Buffer.from(crypto.hkdfSync("sha256", ikm, params.claimSecret, info, 64))
  const c2hKey = Buffer.from(okm.subarray(0, 32))
  const h2cKey = Buffer.from(okm.subarray(32, 64))
  sharedSecret.fill(0)
  params.mlkemShared?.fill(0)
  ikm.fill(0)
  okm.fill(0)

  const confirmPrefix =
    params.kexMode === "hybrid_x25519_mlkem768_v2"
      ? "oa-infer-tunnel-v2:confirm:"
      : "oa-infer-tunnel-v1:confirm:"
  const expectedConfirm = crypto
    .createHmac("sha256", h2cKey)
    .update(
      Buffer.concat([
        Buffer.from(confirmPrefix, "ascii"),
        params.sidBytes,
        params.hostPk,
        params.clientDevicePk
      ])
    )
    .digest()
  if (!crypto.timingSafeEqual(params.claimReply.subarray(1, 33), expectedConfirm)) {
    c2hKey.fill(0)
    h2cKey.fill(0)
    throw new Error("Cloud GPU host identity verification failed (CLAIM_OK MAC mismatch).")
  }
  return { c2hKey, h2cKey }
}

export const DEFAULT_TUNNEL_REKEY_MAX_MS = 900_000 // 15 minutes
export const DEFAULT_TUNNEL_REKEY_MAX_BYTES = 1_073_741_824 // 1 GiB

export const toRelayWsUrl = (relayOrigin: string, sessionId: string): string => {
  const clean = relayOrigin.trim().replace(/\/+$/, "")
  if (clean.startsWith("https://")) {
    return `wss://${clean.slice("https://".length)}/v1/tunnel/client?sid=${sessionId}`
  }
  if (clean.startsWith("http://")) {
    return `ws://${clean.slice("http://".length)}/v1/tunnel/client?sid=${sessionId}`
  }
  throw new Error(`Unsupported tunnel relay scheme: ${relayOrigin}`)
}

/**
 * Ratchets directional ChaCha20-Poly1305 session keys (`c2hKey`, `h2cKey`) via RFC 5869 HKDF-SHA256.
 * Byte-compatible with `apps/daemon/host-tunnel.coax::htun_rekey_ratchet`:
 *   `next_c2h || next_h2c = HKDF-Expand(HKDF-Extract(salt = "oa-infer-tunnel-v2:rekey:" || be32(next_epoch), ikm = prev_c2h || prev_h2c), info = sid_hex || be32(next_epoch), 64)`
 */
export const deriveTunnelRekeyKeys = (
  prevC2hKey: Uint8Array,
  prevH2cKey: Uint8Array,
  sidHex: string,
  nextEpoch: number
): { readonly c2hKey: Buffer; readonly h2cKey: Buffer } => {
  if (prevC2hKey.byteLength !== 32 || prevH2cKey.byteLength !== 32) {
    throw new Error("Invalid session key length for tunnel AEAD rekey ratchet.")
  }
  const sidBytes = Buffer.from(sidHex, "ascii")
  if (sidBytes.length !== 32) {
    throw new Error("Invalid session ID length for tunnel AEAD rekey ratchet.")
  }
  if (!Number.isInteger(nextEpoch) || nextEpoch <= 0 || nextEpoch > 0xffff_ffff) {
    throw new Error(`Invalid tunnel rekey epoch: ${String(nextEpoch)}`)
  }
  const epochBe = Buffer.allocUnsafe(4)
  epochBe.writeUInt32BE(nextEpoch >>> 0, 0)
  const salt = Buffer.concat([Buffer.from("oa-infer-tunnel-v2:rekey:", "ascii"), epochBe])
  const ikm = Buffer.concat([
    Buffer.from(prevC2hKey.buffer, prevC2hKey.byteOffset, prevC2hKey.byteLength),
    Buffer.from(prevH2cKey.buffer, prevH2cKey.byteOffset, prevH2cKey.byteLength)
  ])
  const info = Buffer.concat([sidBytes, epochBe])
  const okm = Buffer.from(crypto.hkdfSync("sha256", ikm, salt, info, 64))
  const c2hKey = Buffer.from(okm.subarray(0, 32))
  const h2cKey = Buffer.from(okm.subarray(32, 64))
  ikm.fill(0)
  okm.fill(0)
  return { c2hKey, h2cKey }
}

/**
 * Seals an inner Phase-2 tunnel frame into `[0x20|0x21] || be64(seq) || ChaCha20Poly1305(inner)`.
 */
export const sealTunnelWireFrame = (
  key32: Buffer,
  pathId: 0 | 1,
  seq: bigint,
  streamId: number,
  frameType: number,
  flags: number,
  payload: Uint8Array
): Buffer => {
  const inner = Buffer.allocUnsafe(10 + payload.byteLength)
  inner.writeUInt32BE(streamId >>> 0, 0)
  inner[4] = frameType & 0xff
  inner[5] = flags & 0xff
  inner.writeUInt32BE(payload.byteLength >>> 0, 6)
  if (payload.byteLength > 0) {
    Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength).copy(inner, 10)
  }
  const aad = Buffer.allocUnsafe(9)
  aad[0] = pathId === 1 ? HTUN_MSG_DATA_UDP : HTUN_MSG_DATA
  aad.writeBigUInt64BE(seq, 1)
  const nonce = Buffer.alloc(12)
  nonce[3] = pathId
  nonce.writeBigUInt64BE(seq, 4)
  const cipher = crypto.createCipheriv("chacha20-poly1305", key32, nonce, {
    authTagLength: 16
  })
  cipher.setAAD(aad, { plaintextLength: inner.length })
  const ct = cipher.update(inner)
  const fin = cipher.final()
  const tag = cipher.getAuthTag()
  return Buffer.concat([aad, ct, fin, tag])
}

/**
 * Opens & authenticates a Phase-2 encrypted wire frame using ChaCha20-Poly1305.
 */
export const openTunnelWireFrame = (
  key32: Buffer,
  pathId: 0 | 1,
  seq: bigint,
  wire: Buffer
): Buffer => {
  const aad = wire.subarray(0, 9)
  const nonce = Buffer.alloc(12)
  nonce[3] = pathId
  nonce.writeBigUInt64BE(seq, 4)
  const ct = wire.subarray(9, wire.length - 16)
  const tag = wire.subarray(wire.length - 16)
  const decipher = crypto.createDecipheriv("chacha20-poly1305", key32, nonce, {
    authTagLength: 16
  })
  decipher.setAAD(aad, { plaintextLength: ct.length })
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(ct), decipher.final()])
}

export interface StartedLoopbackTunnelBridge {
  readonly server: http.Server
  readonly baseUrl: string
  readonly token: string
}

/**
 * Starts a local loopback-only (`127.0.0.1:0`) authenticated HTTP/SSE bridge forwarding
 * directly into the E2EE ChaCha20-Poly1305 tunnel so `@opencode/sdk/effect` streams natively.
 */
export const startRemoteTunnelLoopbackBridge = async (
  virtualOrigin: string,
  fetchImpl: typeof fetch
): Promise<StartedLoopbackTunnelBridge> => {
  const token = crypto.randomBytes(32).toString("hex")
  const server = http.createServer((req, res) => {
    const supplied = String(req.headers["x-oa-bridge-token"] ?? "")
    if (
      supplied.length !== token.length ||
      !crypto.timingSafeEqual(Buffer.from(supplied, "utf8"), Buffer.from(token, "utf8"))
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
      const reqPath = req.url || "/"
      void fetchImpl(`${virtualOrigin}${reqPath}`, {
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
              if (value && !res.destroyed) {
                res.write(Buffer.from(value))
              }
            }
          } finally {
            try {
              await reader.cancel()
            } catch {
              // ignore
            }
            if (!res.writableEnded) res.end()
          }
        })
        .catch((err) => {
          if (!res.headersSent) {
            res.writeHead(502, { "content-type": "application/json" })
            res.end(
              JSON.stringify({
                ok: false,
                code: "tunnel_bridge_error",
                error: err instanceof Error ? err.message : String(err)
              })
            )
          } else if (!res.writableEnded) {
            res.end()
          }
        })
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => resolve())
  })
  server.unref()
  const addr = server.address() as AddressInfo
  return {
    server,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    token
  }
}
