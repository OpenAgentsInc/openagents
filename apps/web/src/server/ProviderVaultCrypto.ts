import { Data, Schema } from "effect"
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto"
import { isProductionEnvironment } from "./Auth.ts"
import { logServerWarningSync } from "./http/effectHttp.ts"

/**
 * AES-256-GCM provider vault encryption helper with composite AAD binding
 * and multi-`keyVersion` key ring for zero-downtime key rotation (#27).
 *
 * Security invariants:
 *  - Every encryption uses a fresh 12-byte random IV.
 *  - Composite AAD binds ciphertext to `${accountId}\0${providerAccountId}\0${keyVersion}`
 *    so ciphertext cannot be replayed across accounts, records, or key versions.
 *  - Errors NEVER contain plaintext secrets, key material, or tokens.
 */

export const ProviderVaultCryptoErrorReasonSchema = Schema.Literals([
  "invalid_config",
  "invalid_envelope",
  "unknown_key_version",
  "encrypt_failed",
  "decrypt_failed"
])

export type ProviderVaultCryptoErrorReason = typeof ProviderVaultCryptoErrorReasonSchema.Type

export class ProviderVaultCryptoError extends Data.TaggedError("ProviderVaultCryptoError")<{
  readonly reason: ProviderVaultCryptoErrorReason
  readonly message: string
}> {
  constructor(reason: ProviderVaultCryptoErrorReason, message: string) {
    super({ reason, message })
  }
}

export interface ProviderVaultAad {
  readonly accountId: string
  readonly providerAccountId: string
}

export interface ProviderVaultKeyRing {
  readonly activeVersion: string
  readonly keys: ReadonlyMap<string, Buffer>
  readonly ephemeral: boolean
}

export interface EncryptedProviderSecret {
  readonly secretEnc: string
  readonly keyVersion: string
}

const DEV_FALLBACK_VAULT_KEY = "oa-local-dev-provider-vault-key-not-for-prod"
const KEY_VERSION_RE = /^[a-zA-Z0-9._-]{1,32}$/

const deriveAes256Key = (keyVersion: string, rawSecret: string): Buffer =>
  createHash("sha256")
    .update(`openagents.provider-vault.v1:${keyVersion}:${rawSecret}`, "utf8")
    .digest()

const buildCompositeAad = (
  aad: ProviderVaultAad,
  keyVersion: string
): Buffer => {
  const accountId = aad.accountId.trim()
  const providerAccountId = aad.providerAccountId.trim()
  if (accountId.length === 0 || providerAccountId.length === 0) {
    throw new ProviderVaultCryptoError(
      "invalid_config",
      "Vault AAD requires non-empty accountId and providerAccountId."
    )
  }
  return Buffer.from(`${accountId}\0${providerAccountId}\0${keyVersion}`, "utf8")
}

export const makeProviderVaultKeyRing = (opts: {
  readonly activeVersion: string
  readonly keys: Readonly<Record<string, string>>
  readonly ephemeral?: boolean | undefined
}): ProviderVaultKeyRing => {
  const activeVersion = opts.activeVersion.trim()
  if (!KEY_VERSION_RE.test(activeVersion)) {
    throw new ProviderVaultCryptoError(
      "invalid_config",
      "Invalid provider vault keyVersion format."
    )
  }

  const derived = new Map<string, Buffer>()
  for (const [ver, raw] of Object.entries(opts.keys)) {
    const cleanVer = ver.trim()
    const cleanRaw = raw.trim()
    if (!KEY_VERSION_RE.test(cleanVer) || cleanRaw.length === 0) continue
    derived.set(cleanVer, deriveAes256Key(cleanVer, cleanRaw))
  }

  if (!derived.has(activeVersion)) {
    throw new ProviderVaultCryptoError(
      "invalid_config",
      `Active provider vault keyVersion "${activeVersion}" is missing from key ring.`
    )
  }

  return {
    activeVersion,
    keys: derived,
    ephemeral: Boolean(opts.ephemeral)
  }
}

export const buildProviderVaultKeyRingFromEnv = (
  env: Readonly<Record<string, string | undefined>> = process.env
): ProviderVaultKeyRing => {
  const rawCompactKeys = (env["OA_ENCRYPTION_KEYS"] ?? "").trim()
  const rawCompactActive = (env["OA_ENCRYPTION_KEY_ID"] ?? "").trim()
  if (rawCompactKeys.length > 0) {
    const compactMap: Record<string, string> = {}
    const entries = rawCompactKeys.split(",").map((e) => e.trim()).filter(Boolean)
    let firstId = ""
    for (const entry of entries) {
      const idx = entry.indexOf(":")
      if (idx <= 0) {
        throw new ProviderVaultCryptoError(
          "invalid_config",
          "Malformed OA_ENCRYPTION_KEYS entry; expected <keyId>:<base64url-32B>."
        )
      }
      const kid = entry.slice(0, idx).trim()
      const kB64 = entry.slice(idx + 1).trim()
      if (!KEY_VERSION_RE.test(kid)) {
        throw new ProviderVaultCryptoError("invalid_config", `Invalid encryption keyId "${kid}".`)
      }
      if (compactMap[kid]) {
        throw new ProviderVaultCryptoError("invalid_config", `Duplicate encryption keyId "${kid}".`)
      }
      const rawBytes = Buffer.from(kB64, "base64url")
      if (rawBytes.length !== 32) {
        throw new ProviderVaultCryptoError(
          "invalid_config",
          `Encryption key "${kid}" must decode to exactly 32 bytes.`
        )
      }
      compactMap[kid] = kB64
      if (!firstId) firstId = kid
    }
    if (entries.length > 1 && rawCompactActive.length === 0) {
      throw new ProviderVaultCryptoError(
        "invalid_config",
        "OA_ENCRYPTION_KEY_ID is required when OA_ENCRYPTION_KEYS contains multiple keys."
      )
    }
    const chosenActive = rawCompactActive || firstId
    return makeProviderVaultKeyRing({
      activeVersion: chosenActive,
      keys: compactMap,
      ephemeral: false
    })
  }

  const rawVersion = (env["OA_PROVIDER_VAULT_KEY_VERSION"] ?? "v1").trim()
  const activeVersion = KEY_VERSION_RE.test(rawVersion) ? rawVersion : "v1"

  const rawPrimary = (env["OA_PROVIDER_VAULT_KEY"] ?? "").trim()
  const rawSession = (env["OA_SESSION_SECRET"] ?? "").trim()

  const keyMap: Record<string, string> = {}

  const rawJson = (env["OA_PROVIDER_VAULT_KEYS_JSON"] ?? "").trim()
  if (rawJson.length > 0) {
    try {
      const parsed = JSON.parse(rawJson) as unknown
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [ver, val] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof val === "string" && val.trim().length > 0 && KEY_VERSION_RE.test(ver.trim())) {
            keyMap[ver.trim()] = val.trim()
          }
        }
      }
    } catch {
      // Ignore malformed optional rotation JSON rather than crashing cold start.
    }
  }

  const hasJsonActiveKey = Boolean(keyMap[activeVersion])
  const hasConfiguredSecret = rawPrimary.length > 0 || rawSession.length > 0 || hasJsonActiveKey

  const isProd = isProductionEnvironment(env)
  if (isProd && !hasConfiguredSecret) {
    throw new ProviderVaultCryptoError(
      "invalid_config",
      "Provider vault encryption key is required in production (set OA_ENCRYPTION_KEYS, OA_PROVIDER_VAULT_KEY, OA_PROVIDER_VAULT_KEYS_JSON, or OA_SESSION_SECRET)."
    )
  }

  const primarySecret = rawPrimary || rawSession || DEV_FALLBACK_VAULT_KEY
  const ephemeral = rawPrimary.length === 0 && !hasJsonActiveKey

  if (isProd && rawPrimary.length === 0 && !hasJsonActiveKey) {
    logServerWarningSync(
      "[provider-vault] OA_PROVIDER_VAULT_KEY is not set in production; falling back to OA_SESSION_SECRET."
    )
  }

  // Ensure the active version always resolves (explicit OA_PROVIDER_VAULT_KEY takes priority
  // unless OA_PROVIDER_VAULT_KEYS_JSON explicitly defines activeVersion while OA_PROVIDER_VAULT_KEY is unset).
  if (rawPrimary.length > 0 || !keyMap[activeVersion]) {
    keyMap[activeVersion] = primarySecret
  }

  return makeProviderVaultKeyRing({
    activeVersion,
    keys: keyMap,
    ephemeral
  })
}

export const encryptProviderSecret = (
  ring: ProviderVaultKeyRing,
  aad: ProviderVaultAad,
  payload: unknown
): EncryptedProviderSecret => {
  const keyVersion = ring.activeVersion
  const aesKey = ring.keys.get(keyVersion)
  if (!aesKey) {
    throw new ProviderVaultCryptoError(
      "unknown_key_version",
      `Provider vault keyVersion "${keyVersion}" is unavailable.`
    )
  }

  const aadBuf = buildCompositeAad(aad, keyVersion)
  try {
    const iv = randomBytes(12)
    const cipher = createCipheriv("aes-256-gcm", aesKey, iv, { authTagLength: 16 })
    cipher.setAAD(aadBuf)
    const plaintext = Buffer.from(JSON.stringify(payload), "utf8")
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
    const tag = cipher.getAuthTag()
    return {
      keyVersion,
      secretEnc: `${keyVersion}:${iv.toString("base64url")}:${tag.toString("base64url")}:${ciphertext.toString("base64url")}`
    }
  } catch (err) {
    if (err instanceof ProviderVaultCryptoError) throw err
    throw new ProviderVaultCryptoError(
      "encrypt_failed",
      "Failed to encrypt provider vault credential."
    )
  }
}

export const decryptProviderSecret = <T>(
  ring: ProviderVaultKeyRing,
  aad: ProviderVaultAad,
  secretEnc: string
): T => {
  const parts = secretEnc.split(":")
  if (parts.length !== 4) {
    throw new ProviderVaultCryptoError(
      "invalid_envelope",
      "Malformed encrypted provider vault envelope."
    )
  }
  const [keyVersion, ivB64, tagB64, ctB64] = parts as [string, string, string, string]
  if (!KEY_VERSION_RE.test(keyVersion)) {
    throw new ProviderVaultCryptoError(
      "invalid_envelope",
      "Invalid keyVersion in encrypted provider vault envelope."
    )
  }
  const aesKey = ring.keys.get(keyVersion)
  if (!aesKey) {
    throw new ProviderVaultCryptoError(
      "unknown_key_version",
      `Provider vault keyVersion "${keyVersion}" is not loaded in the key ring.`
    )
  }

  const iv = Buffer.from(ivB64, "base64url")
  const tag = Buffer.from(tagB64, "base64url")
  const ciphertext = Buffer.from(ctB64, "base64url")
  if (iv.length !== 12 || tag.length !== 16) {
    throw new ProviderVaultCryptoError(
      "invalid_envelope",
      "Invalid IV or authentication tag length in provider vault envelope."
    )
  }

  const aadBuf = buildCompositeAad(aad, keyVersion)
  try {
    const decipher = createDecipheriv("aes-256-gcm", aesKey, iv, { authTagLength: 16 })
    decipher.setAAD(aadBuf)
    decipher.setAuthTag(tag)
    const plaintext = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final()
    ]).toString("utf8")
    return JSON.parse(plaintext) as T
  } catch {
    throw new ProviderVaultCryptoError(
      "decrypt_failed",
      "Failed to decrypt or authenticate provider vault credential."
    )
  }
}

export const decryptAndLazyRotateProviderSecret = <T>(
  ring: ProviderVaultKeyRing,
  aad: ProviderVaultAad,
  secretEnc: string
): {
  readonly value: T
  readonly rotated?: EncryptedProviderSecret | undefined
} => {
  const value = decryptProviderSecret<T>(ring, aad, secretEnc)
  const keyVersion = secretEnc.split(":")[0] ?? ""
  if (keyVersion !== ring.activeVersion) {
    return {
      value,
      rotated: encryptProviderSecret(ring, aad, value)
    }
  }
  return { value }
}
