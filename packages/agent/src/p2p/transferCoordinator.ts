// Firm reason: 6 (Approved packages/agent TypeScript module — Brain-side bilateral P2P TransferCoordinator & BEP 52 Merkle root, #14443 Wave P3)
import crypto from "node:crypto"
import fs from "node:fs"
import { MemoryAddressLookup, type AddressLookup } from "./addressLookup.ts"

export const TRANSFER_PERMIT_SCHEMA = "openagents.p2p.transfer-permit.v1"
export const ALPN_BLOB_V1 = "/openagents/blob/1"
export const BEP52_BLOCK_BYTES = 16_384

export interface BilateralTransferPermit {
  readonly schema: typeof TRANSFER_PERMIT_SCHEMA
  readonly transferId: string
  readonly projectId: string
  readonly senderId: string
  readonly receiverId: string
  readonly alpn: string
  readonly merkleRoot: string
  readonly maxBytes: number
  readonly issuedAtMs: number
  readonly expiresAtMs: number
  readonly sessionTainted: boolean
  readonly containsSecretFiles: boolean
  readonly taintExplicitlyApproved: boolean
  readonly brainSigHex: string
}

const zeroSubtreeHash = (depth: number): Buffer => {
  let cur: Buffer = Buffer.alloc(32, 0)
  for (let d = 0; d < depth; d++) {
    cur = Buffer.from(crypto.createHash("sha256").update(Buffer.concat([cur, cur])).digest())
  }
  return cur
}

/**
 * Computes the BEP 52 16 KiB SHA-256 Merkle root of a file or Buffer,
 * byte-identical to Coax `#authority coax/lib/bittorrent/merkle.coax`.
 */
export const computeBep52MerkleRootFromBuffer = (data: Uint8Array): string => {
  const leafCount = data.byteLength === 0 ? 1 : Math.ceil(data.byteLength / BEP52_BLOCK_BYTES)
  let width = 1
  while (width < leafCount) width <<= 1
  let layer: Array<Buffer> = []
  for (let i = 0; i < leafCount; i++) {
    const start = i * BEP52_BLOCK_BYTES
    const end = Math.min(data.byteLength, start + BEP52_BLOCK_BYTES)
    const slice = data.subarray(start, end)
    layer.push(Buffer.from(crypto.createHash("sha256").update(slice).digest()))
  }
  const zeroLeaf = zeroSubtreeHash(0)
  while (layer.length < width) layer.push(zeroLeaf)
  let depth = 0
  while (layer.length > 1) {
    const next: Array<Buffer> = []
    for (let i = 0; i < layer.length; i += 2) {
      next.push(
        Buffer.from(crypto.createHash("sha256").update(Buffer.concat([layer[i]!, layer[i + 1]!])).digest())
      )
    }
    layer = next
    depth += 1
  }
  void depth
  return layer[0]!.toString("hex")
}

export const computeBep52MerkleRootFromFile = (filePath: string): {
  readonly merkleRoot: string
  readonly sizeBytes: number
} => {
  const buf = fs.readFileSync(filePath)
  return {
    merkleRoot: computeBep52MerkleRootFromBuffer(buf),
    sizeBytes: buf.byteLength
  }
}

export const buildTransferPermitSigningPayload = (
  p: Omit<BilateralTransferPermit, "brainSigHex">
): Buffer => {
  const parts = [
    p.schema,
    p.transferId,
    p.projectId,
    p.senderId.toLowerCase(),
    p.receiverId.toLowerCase(),
    p.alpn,
    p.merkleRoot.toLowerCase(),
    String(Math.floor(p.maxBytes)),
    String(Math.floor(p.issuedAtMs)),
    String(Math.floor(p.expiresAtMs))
  ]
  const flags =
    (p.sessionTainted ? "1" : "0") +
    (p.containsSecretFiles ? "1" : "0") +
    (p.taintExplicitlyApproved ? "1" : "0")
  return Buffer.from(`${parts.join("\0")}\0${flags}`, "utf8")
}

/**
 * Brain-side Bilateral P2P Transfer Coordinator (Tempo pattern, #14443 Wave P3).
 *
 * Holds the Brain's Ed25519 signing key and private `MemoryAddressLookup`.
 * Mints short-lived signed `BilateralTransferPermit`s binding BOTH `senderId` and
 * `receiverId` + exact BEP 52 `merkleRoot` so untrusted sandboxes completely off
 * Tailscale can stream large workspace blobs directly P2P without touching R2/Convex.
 */
export class TransferCoordinator {
  private readonly brainPrivKey: crypto.KeyObject
  readonly brainPubkeyHex: string
  readonly lookup: AddressLookup

  constructor(opts?: { readonly lookup?: AddressLookup | undefined }) {
    const kp = crypto.generateKeyPairSync("ed25519")
    this.brainPrivKey = kp.privateKey
    const spki = kp.publicKey.export({ format: "der", type: "spki" }) as Buffer
    this.brainPubkeyHex = spki.subarray(spki.length - 32).toString("hex")
    this.lookup = opts?.lookup ?? new MemoryAddressLookup()
  }

  mintPermit(params: {
    readonly projectId: string
    readonly senderId: string
    readonly receiverId: string
    readonly merkleRoot: string
    readonly maxBytes: number
    readonly alpn?: string | undefined
    readonly ttlMs?: number | undefined
    readonly sessionTainted?: boolean | undefined
    readonly containsSecretFiles?: boolean | undefined
    readonly taintExplicitlyApproved?: boolean | undefined
  }): BilateralTransferPermit {
    const nowMs = Date.now()
    const ttlMs = Math.max(5_000, Math.min(300_000, params.ttlMs ?? 120_000))
    const unsigned: Omit<BilateralTransferPermit, "brainSigHex"> = {
      schema: TRANSFER_PERMIT_SCHEMA,
      transferId: crypto.randomBytes(16).toString("hex"),
      projectId: params.projectId,
      senderId: params.senderId.toLowerCase(),
      receiverId: params.receiverId.toLowerCase(),
      alpn: params.alpn ?? ALPN_BLOB_V1,
      merkleRoot: params.merkleRoot.toLowerCase(),
      maxBytes: Math.max(1, Math.floor(params.maxBytes)),
      issuedAtMs: nowMs,
      expiresAtMs: nowMs + ttlMs,
      sessionTainted: params.sessionTainted === true,
      containsSecretFiles: params.containsSecretFiles === true,
      taintExplicitlyApproved: params.taintExplicitlyApproved === true
    }
    const payload = buildTransferPermitSigningPayload(unsigned)
    const sig = crypto.sign(null, payload, this.brainPrivKey)
    return {
      ...unsigned,
      brainSigHex: sig.toString("hex")
    }
  }
}

export const deriveSandboxEd25519Identity = (): {
  readonly seedHex: string
  readonly endpointIdHex: string
} => {
  const seed = crypto.randomBytes(32)
  // PKCS8 DER prefix for raw 32-byte Ed25519 seed (RFC 8410)
  const pkcs8Prefix = Buffer.from("302e020100300506032b657004220420", "hex")
  const privKey = crypto.createPrivateKey({
    key: Buffer.concat([pkcs8Prefix, seed]),
    format: "der",
    type: "pkcs8"
  })
  const pubKey = crypto.createPublicKey(privKey)
  const spki = pubKey.export({ format: "der", type: "spki" }) as Buffer
  return {
    seedHex: seed.toString("hex"),
    endpointIdHex: spki.subarray(spki.length - 32).toString("hex")
  }
}
