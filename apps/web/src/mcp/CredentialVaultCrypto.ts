import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto"

/**
 * Cryptographic primitives & key-ring helpers for the MCP Credential Vault.
 *
 * Security invariants:
 *  - New ciphertexts use `oa_vault2.<keyVersion>.<iv>.<tag>.<ct>` with HKDF-SHA256
 *    key derivation mixing `keyVersion` and `keyVersion` bound into AES-256-GCM AAD.
 *  - Strictly enforces 12-byte IV and 16-byte GCM authentication tag on encrypt & decrypt.
 *  - Backward-compatibly decrypts legacy `oa_vault1.<iv>.<tag>.<ct>` envelopes.
 */

export const VAULT_V1_PREFIX = "oa_vault1"
export const VAULT_V2_PREFIX = "oa_vault2"
export const DEFAULT_KEY_VERSION = "v1"

const KEY_VERSION_RE = /^[a-zA-Z0-9_-]{1,32}$/
const AES_GCM_IV_BYTES = 12
const AES_GCM_AUTH_TAG_BYTES = 16

export interface VaultKeyRing {
  readonly activeVersion: string
  readonly activeKey: Buffer
  readonly keysV2: ReadonlyMap<string, Buffer>
  readonly keysV1: ReadonlyMap<string, Buffer>
}

export const sha256Hex = (value: string): string =>
  createHash("sha256").update(value, "utf8").digest("hex")

const deriveVaultKeyV1 = (secret: string): Buffer =>
  createHash("sha256").update(`openagents:mcp:vault:v1:${secret}`, "utf8").digest()

const deriveVaultKeyV2 = (keyVersion: string, secret: string): Buffer =>
  Buffer.from(
    hkdfSync(
      "sha256",
      Buffer.from(secret, "utf8"),
      Buffer.from("openagents:mcp:vault:v2", "utf8"),
      Buffer.from(`keyVersion:${keyVersion}`, "utf8"),
      32
    )
  )

export const buildVaultKeyRing = (
  secret: string,
  keyVersion?: string | undefined,
  fallbackSecrets?: Readonly<Record<string, string>> | undefined
): VaultKeyRing => {
  const rawVersion = (keyVersion ?? "").trim() || DEFAULT_KEY_VERSION
  const activeVersion = KEY_VERSION_RE.test(rawVersion) ? rawVersion : DEFAULT_KEY_VERSION
  const activeKey = deriveVaultKeyV2(activeVersion, secret)
  const keysV2 = new Map<string, Buffer>([[activeVersion, activeKey]])
  const keysV1 = new Map<string, Buffer>([[activeVersion, deriveVaultKeyV1(secret)]])
  if (fallbackSecrets) {
    for (const [ver, sec] of Object.entries(fallbackSecrets)) {
      const cleanVer = ver.trim()
      const cleanSec = sec.trim()
      if (KEY_VERSION_RE.test(cleanVer) && cleanSec.length > 0 && !keysV2.has(cleanVer)) {
        keysV2.set(cleanVer, deriveVaultKeyV2(cleanVer, cleanSec))
        keysV1.set(cleanVer, deriveVaultKeyV1(cleanSec))
      }
    }
  }
  return { activeVersion, activeKey, keysV2, keysV1 }
}

export const parseFallbackSecrets = (
  raw: string | undefined
): Readonly<Record<string, string>> | undefined => {
  const trimmed = (raw ?? "").trim()
  if (trimmed.length === 0) return undefined
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return undefined
    }
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string" && k.trim().length > 0 && v.trim().length > 0) {
        out[k.trim()] = v.trim()
      }
    }
    return Object.keys(out).length > 0 ? out : undefined
  } catch {
    return undefined
  }
}

const makeV2Aad = (aad: string, keyVersion: string): string =>
  JSON.stringify([VAULT_V2_PREFIX, keyVersion, aad])

export const encryptVaultJson = (keyRing: VaultKeyRing, aad: string, value: unknown): string => {
  const keyVersion = keyRing.activeVersion
  const iv = randomBytes(AES_GCM_IV_BYTES)
  const cipher = createCipheriv("aes-256-gcm", keyRing.activeKey, iv, {
    authTagLength: AES_GCM_AUTH_TAG_BYTES
  })
  cipher.setAAD(Buffer.from(makeV2Aad(aad, keyVersion), "utf8"))
  const plaintext = Buffer.from(JSON.stringify(value), "utf8")
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const tag = cipher.getAuthTag()
  return `${VAULT_V2_PREFIX}.${keyVersion}.${iv.toString("base64url")}.${tag.toString("base64url")}.${ciphertext.toString("base64url")}`
}

const decryptVaultJsonV1 = <T>(
  aesKey: Buffer,
  aad: string,
  ivB64: string,
  tagB64: string,
  ctB64: string
): T => {
  const iv = Buffer.from(ivB64, "base64url")
  const tag = Buffer.from(tagB64, "base64url")
  const ciphertext = Buffer.from(ctB64, "base64url")
  if (iv.length !== AES_GCM_IV_BYTES || tag.length !== AES_GCM_AUTH_TAG_BYTES) {
    throw new Error("Malformed encrypted vault envelope")
  }
  const decipher = createDecipheriv("aes-256-gcm", aesKey, iv, {
    authTagLength: AES_GCM_AUTH_TAG_BYTES
  })
  decipher.setAAD(Buffer.from(aad, "utf8"))
  decipher.setAuthTag(tag)
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8")
  return JSON.parse(plaintext) as T
}

const decryptVaultJsonV2 = <T>(
  aesKey: Buffer,
  keyVersion: string,
  aad: string,
  ivB64: string,
  tagB64: string,
  ctB64: string
): T => {
  const iv = Buffer.from(ivB64, "base64url")
  const tag = Buffer.from(tagB64, "base64url")
  const ciphertext = Buffer.from(ctB64, "base64url")
  if (iv.length !== AES_GCM_IV_BYTES || tag.length !== AES_GCM_AUTH_TAG_BYTES) {
    throw new Error("Malformed encrypted vault envelope")
  }
  const decipher = createDecipheriv("aes-256-gcm", aesKey, iv, {
    authTagLength: AES_GCM_AUTH_TAG_BYTES
  })
  decipher.setAAD(Buffer.from(makeV2Aad(aad, keyVersion), "utf8"))
  decipher.setAuthTag(tag)
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8")
  return JSON.parse(plaintext) as T
}

export const decryptVaultJsonWithRing = <T>(
  keyRing: VaultKeyRing,
  aad: string,
  token: string
): T => {
  const parts = token.split(".")
  if (parts.length === 5 && parts[0] === VAULT_V2_PREFIX) {
    const keyVersion = parts[1]!
    if (!KEY_VERSION_RE.test(keyVersion)) {
      throw new Error("Malformed encrypted vault envelope")
    }
    const key = keyRing.keysV2.get(keyVersion)
    if (!key) {
      throw new Error("Unsupported vault key version")
    }
    return decryptVaultJsonV2<T>(key, keyVersion, aad, parts[2]!, parts[3]!, parts[4]!)
  }
  if (parts.length === 4 && parts[0] === VAULT_V1_PREFIX) {
    let lastError: unknown
    const activeV1 = keyRing.keysV1.get(keyRing.activeVersion)
    if (activeV1) {
      try {
        return decryptVaultJsonV1<T>(activeV1, aad, parts[1]!, parts[2]!, parts[3]!)
      } catch (err) {
        lastError = err
      }
    }
    for (const [ver, key] of keyRing.keysV1) {
      if (ver === keyRing.activeVersion) continue
      try {
        return decryptVaultJsonV1<T>(key, aad, parts[1]!, parts[2]!, parts[3]!)
      } catch (err) {
        lastError = err
      }
    }
    throw lastError ?? new Error("Unable to decrypt vault envelope")
  }
  throw new Error("Malformed encrypted vault envelope")
}

export const decryptVaultDocWithVersion = <T>(
  keyRing: VaultKeyRing,
  keyVersion: string,
  aad: string,
  tokenEnc: string
): T => {
  const parts = tokenEnc.split(".")
  if (parts.length === 5 && parts[0] === VAULT_V2_PREFIX) {
    const envKeyVersion = parts[1]!
    if (!KEY_VERSION_RE.test(envKeyVersion)) {
      throw new Error("Malformed encrypted vault envelope")
    }
    if (envKeyVersion !== keyVersion) {
      throw new Error("Vault key version mismatch")
    }
    const key = keyRing.keysV2.get(envKeyVersion)
    if (!key) {
      throw new Error("Unsupported vault key version")
    }
    return decryptVaultJsonV2<T>(key, envKeyVersion, aad, parts[2]!, parts[3]!, parts[4]!)
  }
  if (parts.length === 4 && parts[0] === VAULT_V1_PREFIX) {
    const key = keyRing.keysV1.get(keyVersion)
    if (!key) {
      throw new Error("Unsupported vault key version")
    }
    return decryptVaultJsonV1<T>(key, aad, parts[1]!, parts[2]!, parts[3]!)
  }
  throw new Error("Malformed encrypted vault envelope")
}

export const reencryptTokenOnActiveKeyIfNeeded = (
  keyRing: VaultKeyRing,
  aad: string,
  encryptedToken: string
): string => {
  const parts = encryptedToken.split(".")
  if (parts.length === 5 && parts[0] === VAULT_V2_PREFIX && parts[1] === keyRing.activeVersion) {
    try {
      decryptVaultJsonV2<unknown>(
        keyRing.activeKey,
        keyRing.activeVersion,
        aad,
        parts[2]!,
        parts[3]!,
        parts[4]!
      )
      return encryptedToken
    } catch {
      // fall through to ring decrypt / failure
    }
  }
  const dec = decryptVaultJsonWithRing<unknown>(keyRing, aad, encryptedToken)
  return encryptVaultJson(keyRing, aad, dec)
}
