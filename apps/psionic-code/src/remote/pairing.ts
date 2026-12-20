import crypto, { type KeyObject } from "node:crypto"

const PAIRING_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
const HKDF_INFO_OA3E_V3 = Buffer.from("openagents.oa3e.v3.aes-256-gcm", "utf8")

interface NodeKemCrypto {
  readonly encapsulate?: (publicKey: KeyObject) => {
    readonly ciphertext: Buffer
    readonly sharedKey: Buffer
  }
  readonly decapsulate?: (privateKey: KeyObject, ciphertext: Buffer) => Buffer
}

const kemCrypto = crypto as unknown as NodeKemCrypto

export function isMlKem768Supported(): boolean {
  if (typeof kemCrypto.encapsulate !== "function" || typeof kemCrypto.decapsulate !== "function") {
    return false
  }
  try {
    crypto.generateKeyPairSync("ml-kem-768" as never)
    return true
  } catch {
    return false
  }
}

export function generateHumanPairingCode(length = 6): string {
  const bytes = crypto.randomBytes(length)
  let out = ""
  for (let i = 0; i < length; i++) {
    out += PAIRING_CODE_ALPHABET[(bytes[i] ?? 0) % PAIRING_CODE_ALPHABET.length]
  }
  return out
}

export interface RemotePairingDescriptor {
  readonly sessionId: string
  readonly pairingCode: string
  readonly qrUri: string
  readonly relayUrl?: string | undefined
  readonly x25519PublicKeySpkiBase64Url: string
  readonly mlKem768PublicKeySpkiBase64Url?: string | undefined
  readonly keySuite: "X25519+ML-KEM-768" | "X25519"
  readonly createdAt: string
}

export interface ParsedRemotePairingUri {
  readonly sessionId: string
  readonly pairingCode: string
  readonly x25519PublicKeySpkiBase64Url: string
  readonly keySuite: "X25519+ML-KEM-768" | "X25519"
  readonly relayUrl?: string | undefined
}

export interface RemotePeerHandshakeInit {
  readonly peerX25519PublicKeySpkiBase64Url: string
  readonly mlKem768CiphertextBase64Url?: string | undefined
}

export function deriveOa3eSessionKey(input: {
  readonly sessionId: string
  readonly pairingCode: string
  readonly x25519SharedSecret: Uint8Array
  readonly mlKemSharedSecret?: Uint8Array | undefined
}): Buffer {
  const ikm = input.mlKemSharedSecret
    ? Buffer.concat([Buffer.from(input.x25519SharedSecret), Buffer.from(input.mlKemSharedSecret)])
    : Buffer.from(input.x25519SharedSecret)
  const salt = Buffer.from(
    `openagents:remote-control:${input.sessionId}:${input.pairingCode.toUpperCase()}`,
    "utf8"
  )
  const derived = crypto.hkdfSync("sha256", ikm, salt, HKDF_INFO_OA3E_V3, 32)
  return Buffer.from(derived)
}

export function buildRemotePairingQrUri(input: {
  readonly sessionId: string
  readonly pairingCode: string
  readonly x25519PublicKeySpkiBase64Url: string
  readonly keySuite: "X25519+ML-KEM-768" | "X25519"
  readonly relayUrl?: string | undefined
}): string {
  const params = new URLSearchParams()
  params.set("sid", input.sessionId)
  params.set("code", input.pairingCode)
  params.set("x25519", input.x25519PublicKeySpkiBase64Url)
  params.set("kem", input.keySuite === "X25519+ML-KEM-768" ? "ml-kem-768" : "x25519")
  if (input.relayUrl) {
    params.set("relay", input.relayUrl)
  }
  return `openagents://remote-control?${params.toString()}`
}

export function parseRemotePairingUri(uri: string): ParsedRemotePairingUri | undefined {
  try {
    const parsed = new URL(uri.trim())
    if (parsed.protocol !== "openagents:") return undefined
    const hostOrPath = `${parsed.hostname}${parsed.pathname}`.replace(/^\/+/, "")
    if (hostOrPath !== "remote-control") return undefined
    const sessionId = parsed.searchParams.get("sid")?.trim() ?? ""
    const pairingCode = parsed.searchParams.get("code")?.trim() ?? ""
    const x25519 = parsed.searchParams.get("x25519")?.trim() ?? ""
    if (!sessionId || pairingCode.length !== 6 || !x25519) return undefined
    const kem = parsed.searchParams.get("kem")?.trim()
    const relayUrl = parsed.searchParams.get("relay")?.trim() || undefined
    return {
      sessionId,
      pairingCode,
      x25519PublicKeySpkiBase64Url: x25519,
      keySuite: kem === "ml-kem-768" ? "X25519+ML-KEM-768" : "X25519",
      ...(relayUrl ? { relayUrl } : {})
    }
  } catch {
    return undefined
  }
}

export class RemotePairingHostSession {
  readonly descriptor: RemotePairingDescriptor
  private readonly x25519PrivateKey: KeyObject
  private readonly mlKemPrivateKey: KeyObject | null
  private sessionKey: Buffer

  constructor(options: {
    readonly sessionId: string
    readonly relayUrl?: string | undefined
    readonly pairingCode?: string | undefined
    readonly enablePostQuantum?: boolean | undefined
  }) {
    const pairingCode =
      options.pairingCode && options.pairingCode.trim().length === 6
        ? options.pairingCode.trim().toUpperCase()
        : generateHumanPairingCode(6)
    const x25519 = crypto.generateKeyPairSync("x25519")
    this.x25519PrivateKey = x25519.privateKey
    const x25519Spki = x25519.publicKey.export({ type: "spki", format: "der" })
    const x25519PublicKeySpkiBase64Url = Buffer.from(x25519Spki).toString("base64url")

    let mlKemPubB64: string | undefined
    let mlKemPriv: KeyObject | null = null
    if (options.enablePostQuantum !== false && isMlKem768Supported()) {
      const pqPair = crypto.generateKeyPairSync("ml-kem-768" as never) as {
        readonly publicKey: KeyObject
        readonly privateKey: KeyObject
      }
      mlKemPriv = pqPair.privateKey
      const pqSpki = pqPair.publicKey.export({ type: "spki", format: "der" })
      mlKemPubB64 = Buffer.from(pqSpki).toString("base64url")
    }
    this.mlKemPrivateKey = mlKemPriv

    const keySuite = mlKemPubB64 ? "X25519+ML-KEM-768" : "X25519"
    const qrUri = buildRemotePairingQrUri({
      sessionId: options.sessionId,
      pairingCode,
      x25519PublicKeySpkiBase64Url,
      keySuite,
      relayUrl: options.relayUrl
    })
    this.descriptor = {
      sessionId: options.sessionId,
      pairingCode,
      qrUri,
      ...(options.relayUrl ? { relayUrl: options.relayUrl } : {}),
      x25519PublicKeySpkiBase64Url,
      ...(mlKemPubB64 ? { mlKem768PublicKeySpkiBase64Url: mlKemPubB64 } : {}),
      keySuite,
      createdAt: new Date().toISOString()
    }
    const selfShared = crypto.diffieHellman({
      privateKey: x25519.privateKey,
      publicKey: x25519.publicKey
    })
    this.sessionKey = deriveOa3eSessionKey({
      sessionId: options.sessionId,
      pairingCode,
      x25519SharedSecret: selfShared
    })
  }

  getSessionKey(): Buffer {
    return this.sessionKey
  }

  acceptPeerHandshake(peer: RemotePeerHandshakeInit): Buffer {
    const peerPub = crypto.createPublicKey({
      key: Buffer.from(peer.peerX25519PublicKeySpkiBase64Url, "base64url"),
      format: "der",
      type: "spki"
    })
    const x25519Shared = crypto.diffieHellman({
      privateKey: this.x25519PrivateKey,
      publicKey: peerPub
    })
    let pqShared: Buffer | undefined
    if (
      peer.mlKem768CiphertextBase64Url &&
      this.mlKemPrivateKey &&
      typeof kemCrypto.decapsulate === "function"
    ) {
      pqShared = kemCrypto.decapsulate(
        this.mlKemPrivateKey,
        Buffer.from(peer.mlKem768CiphertextBase64Url, "base64url")
      )
    }
    this.sessionKey = deriveOa3eSessionKey({
      sessionId: this.descriptor.sessionId,
      pairingCode: this.descriptor.pairingCode,
      x25519SharedSecret: x25519Shared,
      mlKemSharedSecret: pqShared
    })
    return this.sessionKey
  }
}
