/**
 * Portable schemas, `OA3E v3` WebCrypto envelope codec, Passkey `PRF` KEK/DEK key-wrapping,
 * and `(originHostId, originSessionId)` hybrid Mode-1 + Mode-2 inbox deduplication (`#15046`).
 *
 * Purity note: Contains zero cloud hostname literals so modules shared with local builds
 * remain 100% clean under `verify-local-bundle.ts`.
 */
import * as Schema from "effect/Schema"
import type { CandidateRouteKind, HostReachability, PairedHostSummary } from "./mobile-bridge.ts"

export const OA3E_V3_MAGIC = "OA3E" as const
export const OA3E_V3_VERSION = 3 as const
export const OA3E_V3_HEADER_BYTES = 16
export const OA3E_V3_NONCE_BYTES = 12
export const OA3E_V3_TAG_BYTES = 16
export const OA3E_FLAG_ZSTD = 0x01
export const OA3E_FLAG_PQ_HYBRID = 0x02

export const CLIENT_VAULT_SECRET_CREDENTIAL_ID = "client-vault-secret-v1" as const
export const SYNC_RECOVERY_CODE_PREFIX = "oasync1." as const
const CLIENT_VAULT_PRF_DOMAIN = "oa-client-prf-v2:"

const PRF_HKDF_INFO = "openagents.mode2.prf-kek.v1"
const KEY_WRAP_AAD = "openagents.mode2.keywrap.v1"

const utf8Encoder = new TextEncoder()
const utf8Decoder = new TextDecoder()

const BASE64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"

export const encodeMirrorBase64Url = (bytes: Uint8Array): string => {
  let out = ""
  let i = 0
  const len = bytes.byteLength
  while (i + 2 < len) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!
    out +=
      BASE64URL_ALPHABET[(n >>> 18) & 63]! +
      BASE64URL_ALPHABET[(n >>> 12) & 63]! +
      BASE64URL_ALPHABET[(n >>> 6) & 63]! +
      BASE64URL_ALPHABET[n & 63]!
    i += 3
  }
  const rem = len - i
  if (rem === 1) {
    const n = bytes[i]! << 16
    out += BASE64URL_ALPHABET[(n >>> 18) & 63]! + BASE64URL_ALPHABET[(n >>> 12) & 63]!
  } else if (rem === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8)
    out +=
      BASE64URL_ALPHABET[(n >>> 18) & 63]! +
      BASE64URL_ALPHABET[(n >>> 12) & 63]! +
      BASE64URL_ALPHABET[(n >>> 6) & 63]!
  }
  return out
}

export const decodeMirrorBase64Url = (raw: string): Uint8Array => {
  const clean = raw.trim().replace(/=+$/, "")
  if (clean.length === 0) return new Uint8Array(0)
  const mod = clean.length % 4
  if (mod === 1) {
    throw new Error("Invalid base64url length.")
  }
  const outLen = Math.floor((clean.length * 3) / 4)
  const out = new Uint8Array(outLen)
  let outIdx = 0
  let acc = 0
  let bits = 0
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean.charCodeAt(i)
    let val = -1
    if (ch >= 65 && ch <= 90) val = ch - 65
    else if (ch >= 97 && ch <= 122) val = ch - 97 + 26
    else if (ch >= 48 && ch <= 57) val = ch - 48 + 52
    else if (ch === 45 || ch === 43) val = 62
    else if (ch === 95 || ch === 47) val = 63
    if (val < 0) {
      throw new Error("Invalid base64url character.")
    }
    acc = (acc << 6) | val
    bits += 6
    if (bits >= 8) {
      bits -= 8
      if (outIdx < outLen) {
        out[outIdx++] = (acc >>> bits) & 0xff
      }
    }
  }
  return out
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

interface SyncNodeCryptoLike {
  readonly createCipheriv: (
    alg: "aes-256-gcm",
    key: Uint8Array,
    iv: Uint8Array,
    opts?: { readonly authTagLength?: number }
  ) => {
    setAAD(buf: Uint8Array): void
    update(data: Uint8Array): Uint8Array
    final(): Uint8Array
    getAuthTag(): Uint8Array
  }
  readonly createDecipheriv: (
    alg: "aes-256-gcm",
    key: Uint8Array,
    iv: Uint8Array,
    opts?: { readonly authTagLength?: number }
  ) => {
    setAAD(buf: Uint8Array): void
    setAuthTag(tag: Uint8Array): void
    update(data: Uint8Array): Uint8Array
    final(): Uint8Array
  }
  readonly hkdfSync: (
    digest: "sha256",
    ikm: Uint8Array,
    salt: Uint8Array,
    info: Uint8Array,
    keylen: number
  ) => ArrayBuffer
  readonly createHmac: (
    alg: "sha256",
    key: Uint8Array
  ) => {
    update(data: Uint8Array): unknown
    digest(): Uint8Array
  }
}

function getSyncNodeCrypto(): SyncNodeCryptoLike | null {
  const proc = (globalThis as { readonly process?: { readonly getBuiltinModule?: (id: string) => unknown } }).process
  if (typeof proc?.getBuiltinModule !== "function") return null
  try {
    const mod = proc.getBuiltinModule("node:crypto") as Partial<SyncNodeCryptoLike> | undefined
    if (
      mod &&
      typeof mod.createCipheriv === "function" &&
      typeof mod.createDecipheriv === "function" &&
      typeof mod.hkdfSync === "function"
    ) {
      return mod as SyncNodeCryptoLike
    }
  } catch {
    return null
  }
  return null
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.byteLength + b.byteLength)
  out.set(a, 0)
  out.set(b, a.byteLength)
  return out
}

function getSubtleCrypto(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) {
    throw new Error("WebCrypto SubtleCrypto is required for OA3E v3 operations.")
  }
  return subtle
}

function buildOa3eHeader16(flags: number, keyEpoch: number, seq: number): Uint8Array {
  const header = new Uint8Array(OA3E_V3_HEADER_BYTES)
  header[0] = 0x4f // 'O'
  header[1] = 0x41 // 'A'
  header[2] = 0x33 // '3'
  header[3] = 0x45 // 'E'
  header[4] = OA3E_V3_VERSION
  header[5] = flags & 0xff
  const view = new DataView(header.buffer)
  view.setUint16(6, keyEpoch & 0xffff, false)
  view.setBigUint64(8, BigInt(seq), false)
  return header
}

function buildOa3eAad(header16: Uint8Array, sessionId: string): Uint8Array {
  const sidBytes = utf8Encoder.encode(sessionId)
  const aad = new Uint8Array(header16.byteLength + sidBytes.byteLength)
  aad.set(header16, 0)
  aad.set(sidBytes, header16.byteLength)
  return aad
}

export interface SealedOa3eV3Wire {
  readonly wireBase64Url: string
  readonly sessionId: string
  readonly keyEpoch: number
  readonly seq: number
  readonly uncompressedBytes: number
}

/**
 * Seals UTF-8/binary plaintext into an `OA3E v3` binary wire envelope (`base64url`)
 * bit-for-bit compatible with `Oa3eSessionCipher` (`[header16 || nonce12 || tag16 || ciphertext]`).
 */
export async function sealOa3eV3Bytes(options: {
  readonly sessionId: string
  readonly sessionKey32: Uint8Array
  readonly plaintext: Uint8Array
  readonly keyEpoch?: number | undefined
  readonly seq?: number | undefined
  readonly pqHybrid?: boolean | undefined
  readonly nonce12?: Uint8Array | undefined
}): Promise<SealedOa3eV3Wire> {
  if (options.sessionKey32.byteLength !== 32) {
    throw new Error(`OA3E v3 requires a 32-byte key (got ${options.sessionKey32.byteLength}).`)
  }
  const keyEpoch = Math.max(1, options.keyEpoch ?? 1)
  const seq = Math.max(1, Math.floor(options.seq ?? 1))
  if (!Number.isSafeInteger(seq)) {
    throw new Error("Invalid OA3E v3 sequence counter.")
  }
  const flags = options.pqHybrid === false ? 0 : OA3E_FLAG_PQ_HYBRID
  const header = buildOa3eHeader16(flags, keyEpoch, seq)
  const nonce =
    options.nonce12 && options.nonce12.byteLength === OA3E_V3_NONCE_BYTES
      ? new Uint8Array(options.nonce12)
      : globalThis.crypto.getRandomValues(new Uint8Array(OA3E_V3_NONCE_BYTES))
  const aad = buildOa3eAad(header, options.sessionId)
  let ciphertext: Uint8Array
  let authTag: Uint8Array
  const nodeCrypto = getSyncNodeCrypto()
  if (nodeCrypto) {
    const cipher = nodeCrypto.createCipheriv("aes-256-gcm", options.sessionKey32, nonce, {
      authTagLength: OA3E_V3_TAG_BYTES
    })
    cipher.setAAD(aad)
    ciphertext = concatBytes(cipher.update(options.plaintext), cipher.final())
    authTag = new Uint8Array(cipher.getAuthTag())
  } else {
    const subtle = getSubtleCrypto()
    const cryptoKey = await subtle.importKey(
      "raw",
      toArrayBuffer(options.sessionKey32),
      { name: "AES-GCM" },
      false,
      ["encrypt"]
    )
    const encryptedBuf = await subtle.encrypt(
      {
        name: "AES-GCM",
        iv: toArrayBuffer(nonce),
        additionalData: toArrayBuffer(aad),
        tagLength: 128
      },
      cryptoKey,
      toArrayBuffer(options.plaintext)
    )
    const encrypted = new Uint8Array(encryptedBuf)
    if (encrypted.byteLength < OA3E_V3_TAG_BYTES) {
      throw new Error("Unexpected WebCrypto AES-GCM output length.")
    }
    const ciphertextLen = encrypted.byteLength - OA3E_V3_TAG_BYTES
    ciphertext = encrypted.subarray(0, ciphertextLen)
    authTag = encrypted.subarray(ciphertextLen)
  }
  const ciphertextLen = ciphertext.byteLength

  const wire = new Uint8Array(
    OA3E_V3_HEADER_BYTES + OA3E_V3_NONCE_BYTES + OA3E_V3_TAG_BYTES + ciphertextLen
  )
  wire.set(header, 0)
  wire.set(nonce, OA3E_V3_HEADER_BYTES)
  wire.set(authTag, OA3E_V3_HEADER_BYTES + OA3E_V3_NONCE_BYTES)
  wire.set(ciphertext, OA3E_V3_HEADER_BYTES + OA3E_V3_NONCE_BYTES + OA3E_V3_TAG_BYTES)

  return {
    wireBase64Url: encodeMirrorBase64Url(wire),
    sessionId: options.sessionId,
    keyEpoch,
    seq,
    uncompressedBytes: options.plaintext.byteLength
  }
}

export async function sealOa3eV3Json(options: {
  readonly sessionId: string
  readonly sessionKey32: Uint8Array
  readonly value: unknown
  readonly keyEpoch?: number | undefined
  readonly seq?: number | undefined
  readonly pqHybrid?: boolean | undefined
}): Promise<SealedOa3eV3Wire> {
  return sealOa3eV3Bytes({
    sessionId: options.sessionId,
    sessionKey32: options.sessionKey32,
    plaintext: utf8Encoder.encode(JSON.stringify(options.value)),
    keyEpoch: options.keyEpoch,
    seq: options.seq,
    pqHybrid: options.pqHybrid
  })
}

export async function openOa3eV3Bytes(options: {
  readonly wireBase64Url: string
  readonly sessionId: string
  readonly sessionKey32: Uint8Array
  readonly zstdDecompress?: ((compressed: Uint8Array) => Uint8Array) | undefined
}): Promise<{
  readonly plaintext: Uint8Array
  readonly keyEpoch: number
  readonly seq: number
  readonly compressed: boolean
}> {
  if (options.sessionKey32.byteLength !== 32) {
    throw new Error(`OA3E v3 requires a 32-byte key (got ${options.sessionKey32.byteLength}).`)
  }
  const wire = decodeMirrorBase64Url(options.wireBase64Url)
  if (wire.byteLength < OA3E_V3_HEADER_BYTES + OA3E_V3_NONCE_BYTES + OA3E_V3_TAG_BYTES) {
    throw new Error("OA3E v3 envelope truncated.")
  }
  if (
    wire[0] !== 0x4f ||
    wire[1] !== 0x41 ||
    wire[2] !== 0x33 ||
    wire[3] !== 0x45 ||
    wire[4] !== OA3E_V3_VERSION
  ) {
    throw new Error("Unsupported OA3E envelope magic or version.")
  }
  const flags = wire[5]!
  const view = new DataView(wire.buffer, wire.byteOffset, wire.byteLength)
  const keyEpoch = view.getUint16(6, false)
  const seqBig = view.getBigUint64(8, false)
  const seq = Number(seqBig)
  if (!Number.isSafeInteger(seq) || seq <= 0) {
    throw new Error("Invalid OA3E v3 sequence counter.")
  }

  const header = wire.subarray(0, OA3E_V3_HEADER_BYTES)
  const nonce = wire.subarray(OA3E_V3_HEADER_BYTES, OA3E_V3_HEADER_BYTES + OA3E_V3_NONCE_BYTES)
  const authTag = wire.subarray(
    OA3E_V3_HEADER_BYTES + OA3E_V3_NONCE_BYTES,
    OA3E_V3_HEADER_BYTES + OA3E_V3_NONCE_BYTES + OA3E_V3_TAG_BYTES
  )
  const ciphertext = wire.subarray(OA3E_V3_HEADER_BYTES + OA3E_V3_NONCE_BYTES + OA3E_V3_TAG_BYTES)
  const aad = buildOa3eAad(header, options.sessionId)

  let decrypted: Uint8Array
  const nodeCrypto = getSyncNodeCrypto()
  if (nodeCrypto) {
    const decipher = nodeCrypto.createDecipheriv("aes-256-gcm", options.sessionKey32, nonce, {
      authTagLength: OA3E_V3_TAG_BYTES
    })
    decipher.setAAD(aad)
    decipher.setAuthTag(authTag)
    decrypted = concatBytes(decipher.update(ciphertext), decipher.final())
  } else {
    const webCryptoInput = new Uint8Array(ciphertext.byteLength + OA3E_V3_TAG_BYTES)
    webCryptoInput.set(ciphertext, 0)
    webCryptoInput.set(authTag, ciphertext.byteLength)

    const subtle = getSubtleCrypto()
    const cryptoKey = await subtle.importKey(
      "raw",
      toArrayBuffer(options.sessionKey32),
      { name: "AES-GCM" },
      false,
      ["decrypt"]
    )
    const decryptedBuf = await subtle.decrypt(
      {
        name: "AES-GCM",
        iv: toArrayBuffer(nonce),
        additionalData: toArrayBuffer(aad),
        tagLength: 128
      },
      cryptoKey,
      toArrayBuffer(webCryptoInput)
    )
    decrypted = new Uint8Array(decryptedBuf)
  }
  const isCompressed = (flags & OA3E_FLAG_ZSTD) !== 0
  if (isCompressed) {
    if (!options.zstdDecompress) {
      throw new Error("OA3E v3 payload uses zstd compression but no zstdDecompress callback was supplied.")
    }
    return {
      plaintext: options.zstdDecompress(decrypted),
      keyEpoch,
      seq,
      compressed: true
    }
  }
  return {
    plaintext: decrypted,
    keyEpoch,
    seq,
    compressed: false
  }
}

export async function openOa3eV3Json<T = unknown>(options: {
  readonly wireBase64Url: string
  readonly sessionId: string
  readonly sessionKey32: Uint8Array
  readonly zstdDecompress?: ((compressed: Uint8Array) => Uint8Array) | undefined
}): Promise<T> {
  const opened = await openOa3eV3Bytes(options)
  return JSON.parse(utf8Decoder.decode(opened.plaintext)) as T
}

/**
 * Derives a 256-bit Key-Encryption-Key (KEK) from a 32-byte WebAuthn Passkey `PRF`
 * assertion output using `HKDF-SHA256` (`"openagents.mode2.prf-kek.v1"`).
 */
export async function deriveKekFromPasskeyPrf(
  prfOutputBytes: Uint8Array,
  saltBytes: Uint8Array
): Promise<Uint8Array> {
  if (prfOutputBytes.byteLength < 16) {
    throw new Error("Passkey PRF output must be at least 16 bytes.")
  }
  const nodeCrypto = getSyncNodeCrypto()
  if (nodeCrypto) {
    const derived = nodeCrypto.hkdfSync(
      "sha256",
      prfOutputBytes,
      saltBytes,
      utf8Encoder.encode(PRF_HKDF_INFO),
      32
    )
    return new Uint8Array(derived)
  }
  const subtle = getSubtleCrypto()
  const baseKey = await subtle.importKey(
    "raw",
    toArrayBuffer(prfOutputBytes),
    "HKDF",
    false,
    ["deriveBits"]
  )
  const bits = await subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: toArrayBuffer(saltBytes),
      info: toArrayBuffer(utf8Encoder.encode(PRF_HKDF_INFO))
    },
    baseKey,
    256
  )
  return new Uint8Array(bits)
}

/**
 * Derives a 32-byte PRF output from a cryptographically random 256-bit **client-only**
 * device/vault secret (`clientSecret32` — stored exclusively in `0600` local `cloud-sync.json`,
 * iOS Keychain, or Android Keystore, NEVER transmitted to the server or derivable from `accountId`).
 */
export async function derivePrfOutputFromClientVaultSecret(
  clientSecret32: Uint8Array,
  prfSalt: Uint8Array
): Promise<Uint8Array> {
  if (clientSecret32.byteLength !== 32) {
    throw new Error("Client vault secret must be exactly 32 random bytes (256-bit).")
  }
  if (prfSalt.byteLength < 16) {
    throw new Error("PRF salt must be at least 16 bytes.")
  }
  const message = concatBytes(utf8Encoder.encode(CLIENT_VAULT_PRF_DOMAIN), prfSalt)
  const nodeCrypto = getSyncNodeCrypto()
  if (nodeCrypto) {
    const hmac = nodeCrypto.createHmac("sha256", clientSecret32)
    hmac.update(message)
    return new Uint8Array(hmac.digest())
  }
  const subtle = getSubtleCrypto()
  const hmacKey = await subtle.importKey(
    "raw",
    toArrayBuffer(clientSecret32),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  )
  const sig = await subtle.sign("HMAC", hmacKey, toArrayBuffer(message))
  return new Uint8Array(sig)
}

export interface ParsedClientSyncRecoveryCode {
  readonly clientSecret32: Uint8Array
  readonly mirrorKey32?: Uint8Array | undefined
  readonly keyEpoch?: number | undefined
}

export function formatClientSyncRecoveryCode(input: {
  readonly clientSecret32: Uint8Array
  readonly mirrorKey32?: Uint8Array | undefined
  readonly keyEpoch?: number | undefined
}): string {
  if (input.clientSecret32.byteLength !== 32) {
    throw new Error("clientSecret32 must be 32 bytes.")
  }
  const payload: Record<string, unknown> = {
    v: 1,
    s: encodeMirrorBase64Url(input.clientSecret32)
  }
  if (input.mirrorKey32 && input.mirrorKey32.byteLength === 32) {
    payload["m"] = encodeMirrorBase64Url(input.mirrorKey32)
  }
  if (input.keyEpoch !== undefined && Number.isFinite(input.keyEpoch) && input.keyEpoch >= 1) {
    payload["e"] = Math.floor(input.keyEpoch)
  }
  return `${SYNC_RECOVERY_CODE_PREFIX}${encodeMirrorBase64Url(utf8Encoder.encode(JSON.stringify(payload)))}`
}

export function parseClientSyncRecoveryCode(raw: string): ParsedClientSyncRecoveryCode | null {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return null

  if (trimmed.startsWith("psioniccode://")) {
    try {
      const u = new URL(trimmed)
      const codeParam = u.searchParams.get("syncKey") ?? u.searchParams.get("code")
      if (codeParam) return parseClientSyncRecoveryCode(codeParam)
      const secretParam = u.searchParams.get("s")
      if (secretParam) {
        const sBytes = decodeMirrorBase64Url(secretParam)
        if (sBytes.byteLength !== 32) return null
        const mParam = u.searchParams.get("m")
        const mBytes = mParam ? decodeMirrorBase64Url(mParam) : undefined
        const eParam = Number(u.searchParams.get("e") ?? "")
        return {
          clientSecret32: sBytes,
          ...(mBytes && mBytes.byteLength === 32 ? { mirrorKey32: mBytes } : {}),
          ...(Number.isFinite(eParam) && eParam >= 1 ? { keyEpoch: Math.floor(eParam) } : {})
        }
      }
    } catch {
      return null
    }
  }

  if (trimmed.startsWith(SYNC_RECOVERY_CODE_PREFIX)) {
    try {
      const bodyBytes = decodeMirrorBase64Url(trimmed.slice(SYNC_RECOVERY_CODE_PREFIX.length))
      const parsed = JSON.parse(utf8Decoder.decode(bodyBytes)) as {
        readonly v?: unknown
        readonly s?: unknown
        readonly m?: unknown
        readonly e?: unknown
      }
      if (parsed.v !== 1 || typeof parsed.s !== "string") return null
      const sBytes = decodeMirrorBase64Url(parsed.s)
      if (sBytes.byteLength !== 32) return null
      const mBytes = typeof parsed.m === "string" ? decodeMirrorBase64Url(parsed.m) : undefined
      return {
        clientSecret32: sBytes,
        ...(mBytes && mBytes.byteLength === 32 ? { mirrorKey32: mBytes } : {}),
        ...(typeof parsed.e === "number" && Number.isFinite(parsed.e) && parsed.e >= 1
          ? { keyEpoch: Math.floor(parsed.e) }
          : {})
      }
    } catch {
      return null
    }
  }

  try {
    const rawBytes = decodeMirrorBase64Url(trimmed)
    if (rawBytes.byteLength === 32) {
      return { clientSecret32: rawBytes }
    }
  } catch {
    // Invalid base64url
  }
  return null
}

export async function wrapMirrorKeyWithKek(options: {
  readonly mirrorKey32: Uint8Array
  readonly kek32: Uint8Array
  readonly accountId: string
}): Promise<{
  readonly wrappedKeyBase64Url: string
  readonly ivBase64Url: string
}> {
  if (options.mirrorKey32.byteLength !== 32 || options.kek32.byteLength !== 32) {
    throw new Error("Both mirrorKey32 and kek32 must be 32 bytes.")
  }
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12))
  const aad = utf8Encoder.encode(`${KEY_WRAP_AAD}:${options.accountId}`)
  const nodeCrypto = getSyncNodeCrypto()
  if (nodeCrypto) {
    const cipher = nodeCrypto.createCipheriv("aes-256-gcm", options.kek32, iv, {
      authTagLength: OA3E_V3_TAG_BYTES
    })
    cipher.setAAD(aad)
    const body = concatBytes(cipher.update(options.mirrorKey32), cipher.final())
    const tag = new Uint8Array(cipher.getAuthTag())
    return {
      wrappedKeyBase64Url: encodeMirrorBase64Url(concatBytes(body, tag)),
      ivBase64Url: encodeMirrorBase64Url(iv)
    }
  }
  const subtle = getSubtleCrypto()
  const kek = await subtle.importKey("raw", toArrayBuffer(options.kek32), { name: "AES-GCM" }, false, [
    "encrypt"
  ])
  const cipher = await subtle.encrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aad),
      tagLength: 128
    },
    kek,
    toArrayBuffer(options.mirrorKey32)
  )
  return {
    wrappedKeyBase64Url: encodeMirrorBase64Url(new Uint8Array(cipher)),
    ivBase64Url: encodeMirrorBase64Url(iv)
  }
}

export async function unwrapMirrorKeyWithKek(options: {
  readonly wrappedKeyBase64Url: string
  readonly ivBase64Url: string
  readonly kek32: Uint8Array
  readonly accountId: string
}): Promise<Uint8Array> {
  if (options.kek32.byteLength !== 32) {
    throw new Error("kek32 must be 32 bytes.")
  }
  const iv = decodeMirrorBase64Url(options.ivBase64Url)
  const wrapped = decodeMirrorBase64Url(options.wrappedKeyBase64Url)
  const aad = utf8Encoder.encode(`${KEY_WRAP_AAD}:${options.accountId}`)
  const nodeCrypto = getSyncNodeCrypto()
  if (nodeCrypto) {
    if (wrapped.byteLength < OA3E_V3_TAG_BYTES) {
      throw new Error("Wrapped key truncated.")
    }
    const body = wrapped.subarray(0, wrapped.byteLength - OA3E_V3_TAG_BYTES)
    const tag = wrapped.subarray(wrapped.byteLength - OA3E_V3_TAG_BYTES)
    const decipher = nodeCrypto.createDecipheriv("aes-256-gcm", options.kek32, iv, {
      authTagLength: OA3E_V3_TAG_BYTES
    })
    decipher.setAAD(aad)
    decipher.setAuthTag(tag)
    const out = concatBytes(decipher.update(body), decipher.final())
    if (out.byteLength !== 32) {
      throw new Error("Unwrapped mirror key length mismatch.")
    }
    return out
  }
  const subtle = getSubtleCrypto()
  const kek = await subtle.importKey("raw", toArrayBuffer(options.kek32), { name: "AES-GCM" }, false, [
    "decrypt"
  ])
  const raw = await subtle.decrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aad),
      tagLength: 128
    },
    kek,
    toArrayBuffer(wrapped)
  )
  const out = new Uint8Array(raw)
  if (out.byteLength !== 32) {
    throw new Error("Unwrapped mirror key length mismatch.")
  }
  return out
}

export const CloudMirrorTranscriptItemSchema = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["user", "assistant", "tool", "error"]),
  text: Schema.String,
  toolName: Schema.optional(Schema.String),
  toolArgs: Schema.optional(Schema.String),
  toolOutput: Schema.optional(Schema.String),
  toolStatus: Schema.optional(Schema.Literals(["running", "ok", "error"])),
  createdAt: Schema.optional(Schema.String)
})
export type CloudMirrorTranscriptItem = typeof CloudMirrorTranscriptItemSchema.Type

export const CloudMirrorSummaryPayloadSchema = Schema.Struct({
  title: Schema.String,
  cwd: Schema.String,
  gitBranch: Schema.optional(Schema.String),
  gitRepoUrl: Schema.optional(Schema.String),
  model: Schema.String,
  harness: Schema.String,
  status: Schema.Literals(["idle", "running", "waiting_approval", "stopped", "error"]),
  turns: Schema.Number,
  latestSeq: Schema.Number,
  updatedAt: Schema.String
})
export type CloudMirrorSummaryPayload = typeof CloudMirrorSummaryPayloadSchema.Type

export const CloudMirrorTranscriptPayloadSchema = Schema.Struct({
  originHostId: Schema.String,
  originSessionId: Schema.String,
  hostName: Schema.String,
  summary: CloudMirrorSummaryPayloadSchema,
  items: Schema.Array(CloudMirrorTranscriptItemSchema)
})
export type CloudMirrorTranscriptPayload = typeof CloudMirrorTranscriptPayloadSchema.Type

export const CloudMirrorHandoffCheckpointSchema = Schema.Struct({
  cwd: Schema.String,
  gitRepoUrl: Schema.optional(Schema.String),
  gitBranch: Schema.optional(Schema.String),
  headCommitSha: Schema.optional(Schema.String),
  uncommittedPatch: Schema.optional(Schema.String),
  handoffGitBundleBase64: Schema.optional(Schema.String)
})
export type CloudMirrorHandoffCheckpoint = typeof CloudMirrorHandoffCheckpointSchema.Type

export const UpsertCloudMirrorKeyRingRequest = Schema.Struct({
  keyEpoch: Schema.Number,
  wrappedKeyBase64Url: Schema.String,
  ivBase64Url: Schema.String,
  prfSaltBase64Url: Schema.String,
  credentialId: Schema.optional(Schema.String)
})

export const CloudMirrorKeyRingWireSchema = Schema.Struct({
  keyEpoch: Schema.Number,
  wrappedKeyBase64Url: Schema.String,
  ivBase64Url: Schema.String,
  prfSaltBase64Url: Schema.String,
  credentialId: Schema.optional(Schema.String),
  updatedAtMs: Schema.Number
})
export type CloudMirrorKeyRingWire = typeof CloudMirrorKeyRingWireSchema.Type

export const UpsertCloudMirroredSessionRequest = Schema.Struct({
  originHostId: Schema.String,
  originSessionId: Schema.String,
  hostName: Schema.String,
  platform: Schema.String,
  harness: Schema.String,
  keyEpoch: Schema.Number,
  latestSeq: Schema.Number,
  updatedAtMs: Schema.Number,
  oa3eSummaryWire: Schema.String,
  oa3eTranscriptWire: Schema.String,
  handoffCheckpoint: Schema.optional(CloudMirrorHandoffCheckpointSchema)
})
export type UpsertCloudMirroredSessionRequest = typeof UpsertCloudMirroredSessionRequest.Type

export const CloudMirroredSessionWireSchema = Schema.Struct({
  originHostId: Schema.String,
  originSessionId: Schema.String,
  hostName: Schema.String,
  platform: Schema.String,
  harness: Schema.String,
  keyEpoch: Schema.Number,
  latestSeq: Schema.Number,
  updatedAtMs: Schema.Number,
  oa3eSummaryWire: Schema.String,
  oa3eTranscriptWire: Schema.optional(Schema.String),
  handoffCheckpoint: Schema.optional(CloudMirrorHandoffCheckpointSchema),
  continuedConversationId: Schema.optional(Schema.String)
})
export type CloudMirroredSessionWire = typeof CloudMirroredSessionWireSchema.Type

export const ContinueMirroredSessionInCloudRequest = Schema.Struct({
  originHostId: Schema.String,
  originSessionId: Schema.String,
  title: Schema.String,
  cwd: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  prompt: Schema.optional(Schema.String),
  decryptedItems: Schema.Array(CloudMirrorTranscriptItemSchema),
  handoffCheckpoint: Schema.optional(CloudMirrorHandoffCheckpointSchema)
})
export type ContinueMirroredSessionInCloudRequest = typeof ContinueMirroredSessionInCloudRequest.Type

export const ContinueMirroredSessionInCloudResponse = Schema.Struct({
  ok: Schema.Literal(true),
  conversationId: Schema.String,
  originHostId: Schema.String,
  originSessionId: Schema.String,
  sandboxImage: Schema.String,
  hydratedTurns: Schema.Number,
  status: Schema.Literals(["idle", "running", "completed", "failed"]),
  assistantReply: Schema.optional(Schema.String)
})
export type ContinueMirroredSessionInCloudResponse = typeof ContinueMirroredSessionInCloudResponse.Type

export const makeCanonicalOriginKey = (originHostId: string, originSessionId: string): string => {
  const host = originHostId.trim()
  const session = originSessionId.trim()
  return `${host.length}:${host}:${session}`
}

export interface DecryptedMirroredSessionView {
  readonly originHostId: string
  readonly originSessionId: string
  readonly hostName: string
  readonly platform: string
  readonly harness: string
  readonly title: string
  readonly cwd: string
  readonly gitBranch?: string | undefined
  readonly gitRepoUrl?: string | undefined
  readonly model: string
  readonly status: "idle" | "running" | "waiting_approval" | "stopped" | "error"
  readonly turns: number
  readonly latestSeq: number
  readonly updatedAt: string
  readonly updatedAtMs: number
  readonly items: ReadonlyArray<CloudMirrorTranscriptItem>
  readonly handoffCheckpoint?: CloudMirrorHandoffCheckpoint | undefined
  readonly continuedConversationId?: string | undefined
}

export interface LivePairedSessionInput {
  readonly hostId: string
  readonly hostName: string
  readonly sessionId: string
  readonly title: string
  readonly status: "idle" | "running" | "waiting_approval" | "stopped" | "error"
  readonly model: string
  readonly cwd: string
  readonly updatedAt: string
  readonly turns: number
  readonly latestSeq: number
  readonly pendingApprovalCount?: number | undefined
}

export interface CloudSandboxSessionInput {
  readonly conversationId: string
  readonly title: string
  readonly status: "idle" | "running" | "waiting_approval" | "stopped" | "error"
  readonly model: string
  readonly cwd: string
  readonly updatedAt: string
  readonly turns: number
  readonly originHostId?: string | undefined
  readonly originSessionId?: string | undefined
}

export type HybridSessionSourceKind = "paired_host" | "cloud_mirror" | "cloud_sandbox"
export type HybridSessionControlMode = "native_live" | "cached_offline"

export interface UnifiedHybridSessionRow {
  readonly canonicalKey: string
  readonly sourceKind: HybridSessionSourceKind
  readonly controlMode: HybridSessionControlMode
  readonly routeTarget: "server_link_direct" | "cloud_sandbox" | "continue_in_cloud_required"
  readonly hostId: string
  readonly hostName: string
  readonly sessionId: string
  readonly originHostId: string
  readonly originSessionId: string
  readonly title: string
  readonly status: "idle" | "running" | "waiting_approval" | "stopped" | "error"
  readonly model: string
  readonly cwd: string
  readonly updatedAt: string
  readonly updatedAtMs: number
  readonly turns: number
  readonly latestSeq: number
  readonly pendingApprovalCount: number
  readonly canContinueInCloud: boolean
  readonly continuedConversationId?: string | undefined
  readonly activeRouteKind?: CandidateRouteKind | undefined
  readonly hostReachability?: HostReachability | undefined
}

function parseIsoMs(iso: string, fallback = 0): number {
  const parsed = Date.parse(iso)
  return Number.isFinite(parsed) ? parsed : fallback
}

/**
 * Deterministic `(originHostId, originSessionId)` merger across Mode-1 `ServerLink` paired
 * hosts and Mode-2 Cloud-mirrored + Cloud Sandbox sessions:
 *   1. When a paired computer is ONLINE (`reachability === "connected"`) and reports the live
 *      session, its direct `ServerLink` row wins (`routeTarget = "server_link_direct"`, `0` cloud
 *      latency) and the Cloud-mirrored duplicate for `(originHostId, originSessionId)` is suppressed.
 *   2. When that paired computer is OFFLINE / lid-closed (or unpaired on another phone signed in to
 *      Mode 2), the decrypted Cloud-mirrored row surfaces seamlessly with `controlMode = "cached_offline"`,
 *      `routeTarget = "continue_in_cloud_required"`, and `canContinueInCloud = true` — STILL with zero
 *      duplicate `(originHostId, originSessionId)` entries.
 *   3. Cloud Sandbox sessions (`oa-sandbox:trixie-coax`, including threads forked via 1-tap
 *      `Continue in Cloud`) appear as `sourceKind = "cloud_sandbox"`, `routeTarget = "cloud_sandbox"`.
 */
export function mergeHybridWorkspaceInbox(input: {
  readonly pairedHosts: ReadonlyArray<
    Pick<PairedHostSummary, "hostId" | "displayName" | "reachability" | "activeRouteKind">
  >
  readonly liveSessions: ReadonlyArray<LivePairedSessionInput>
  readonly mirroredSessions: ReadonlyArray<DecryptedMirroredSessionView>
  readonly cloudSandboxSessions?: ReadonlyArray<CloudSandboxSessionInput> | undefined
}): ReadonlyArray<UnifiedHybridSessionRow> {
  const hostById = new Map(input.pairedHosts.map((h) => [h.hostId, h]))
  const rows: Array<UnifiedHybridSessionRow> = []
  const emittedOriginKeys = new Set<string>()

  for (const live of input.liveSessions) {
    const host = hostById.get(live.hostId)
    const reachability = host?.reachability ?? "connected"
    if (reachability !== "connected") {
      // If the paired computer went offline/asleep, prefer the Mode-2 Cloud Mirror if present;
      // otherwise we fall back below if no mirror exists.
      continue
    }
    const originKey = makeCanonicalOriginKey(live.hostId, live.sessionId)
    emittedOriginKeys.add(originKey)
    rows.push({
      canonicalKey: originKey,
      sourceKind: "paired_host",
      controlMode: "native_live",
      routeTarget: "server_link_direct",
      hostId: live.hostId,
      hostName: live.hostName,
      sessionId: live.sessionId,
      originHostId: live.hostId,
      originSessionId: live.sessionId,
      title: live.title,
      status: live.status,
      model: live.model,
      cwd: live.cwd,
      updatedAt: live.updatedAt,
      updatedAtMs: parseIsoMs(live.updatedAt),
      turns: live.turns,
      latestSeq: live.latestSeq,
      pendingApprovalCount: live.pendingApprovalCount ?? 0,
      canContinueInCloud: false,
      activeRouteKind: host?.activeRouteKind,
      hostReachability: reachability
    })
  }

  for (const mirror of input.mirroredSessions) {
    const originKey = makeCanonicalOriginKey(mirror.originHostId, mirror.originSessionId)
    if (emittedOriginKeys.has(originKey)) {
      continue
    }
    emittedOriginKeys.add(originKey)
    const pairedHost = hostById.get(mirror.originHostId)
    rows.push({
      canonicalKey: originKey,
      sourceKind: "cloud_mirror",
      controlMode: "cached_offline",
      routeTarget: "continue_in_cloud_required",
      hostId: mirror.originHostId,
      hostName: mirror.hostName,
      sessionId: mirror.originSessionId,
      originHostId: mirror.originHostId,
      originSessionId: mirror.originSessionId,
      title: mirror.title,
      status: mirror.status === "running" ? "idle" : mirror.status,
      model: mirror.model,
      cwd: mirror.cwd,
      updatedAt: mirror.updatedAt,
      updatedAtMs: mirror.updatedAtMs || parseIsoMs(mirror.updatedAt),
      turns: mirror.turns,
      latestSeq: mirror.latestSeq,
      pendingApprovalCount: 0,
      canContinueInCloud: true,
      continuedConversationId: mirror.continuedConversationId,
      activeRouteKind: pairedHost?.activeRouteKind,
      hostReachability: pairedHost?.reachability ?? "offline"
    })
  }

  // Any cached live session from an offline Mode-1-only host (not mirrored to Cloud)
  for (const live of input.liveSessions) {
    const host = hostById.get(live.hostId)
    const reachability = host?.reachability ?? "connected"
    if (reachability === "connected") continue
    const originKey = makeCanonicalOriginKey(live.hostId, live.sessionId)
    if (emittedOriginKeys.has(originKey)) continue
    emittedOriginKeys.add(originKey)
    rows.push({
      canonicalKey: originKey,
      sourceKind: "paired_host",
      controlMode: "cached_offline",
      routeTarget: "server_link_direct",
      hostId: live.hostId,
      hostName: live.hostName,
      sessionId: live.sessionId,
      originHostId: live.hostId,
      originSessionId: live.sessionId,
      title: live.title,
      status: live.status === "running" ? "idle" : live.status,
      model: live.model,
      cwd: live.cwd,
      updatedAt: live.updatedAt,
      updatedAtMs: parseIsoMs(live.updatedAt),
      turns: live.turns,
      latestSeq: live.latestSeq,
      pendingApprovalCount: 0,
      canContinueInCloud: false,
      activeRouteKind: host?.activeRouteKind,
      hostReachability: reachability
    })
  }

  for (const sb of input.cloudSandboxSessions ?? []) {
    const sbKey = makeCanonicalOriginKey("cloud_sandbox", sb.conversationId)
    rows.push({
      canonicalKey: sbKey,
      sourceKind: "cloud_sandbox",
      controlMode: "native_live",
      routeTarget: "cloud_sandbox",
      hostId: "cloud_sandbox",
      hostName: "Cloud Sandbox",
      sessionId: sb.conversationId,
      originHostId: sb.originHostId ?? "cloud_sandbox",
      originSessionId: sb.originSessionId ?? sb.conversationId,
      title: sb.title,
      status: sb.status,
      model: sb.model,
      cwd: sb.cwd,
      updatedAt: sb.updatedAt,
      updatedAtMs: parseIsoMs(sb.updatedAt),
      turns: sb.turns,
      latestSeq: sb.turns,
      pendingApprovalCount: 0,
      canContinueInCloud: false,
      hostReachability: "connected"
    })
  }

  rows.sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.canonicalKey.localeCompare(b.canonicalKey))
  return rows
}

/**
 * Formats USD credits in micro-USD (`1_000_000 = $1.00`) strictly as `$X.XX`
 * per Darklit v2 v1.0 USD-credits-only contract.
 */
export function formatUsdCreditsFromMicros(balanceUsdMicros: number | null | undefined): string {
  const safeMicros =
    typeof balanceUsdMicros === "number" && Number.isFinite(balanceUsdMicros)
      ? Math.max(0, balanceUsdMicros)
      : 0
  const dollars = safeMicros / 1_000_000
  return `$${dollars.toFixed(2)}`
}
