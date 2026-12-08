import { Schema } from "effect"
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual
} from "node:crypto"

/**
 * Canonical OpenAgents server-side envelope encryption primitive (`VaultCryptoV2`).
 *
 * Security invariants:
 *  - AES-256-GCM with explicit `{ authTagLength: 16 }` and fresh 12-byte CSPRNG IV per write.
 *  - Strict `iv.length === 12 && tag.length === 16` validation before invoking `createDecipheriv`.
 *  - Per-table / per-purpose 32-byte subkeys derived via HKDF-SHA256:
 *      salt = utf8("${keyEpoch}:${kmsKeyVersion}")
 *      info = utf8("openagents.vault.v2:${purpose}:${tableName}:${subPurpose}")
 *    Derived subkey buffers are zeroized (`subkey.fill(0)`) in `finally` blocks.
 *  - Mandatory canonical NUL-delimited AAD:
 *      utf8("${tableName}\0${tenantScope}\0${tenantId}\0${recordId}\0${keyEpoch}")
 *    Rejects empty strings or embedded NUL (`\0`) bytes in any field.
 *  - Envelope format: `oa_v2:${keyEpoch}:${ivB64Url}:${tagB64Url}:${ctB64Url}`.
 *  - Errors NEVER contain plaintext secrets, DEKs, derived subkeys, or tokens.
 */

export const VAULT_V2_ENVELOPE_PREFIX = "oa_v2"
export const VAULT_V2_IV_BYTES = 12
export const VAULT_V2_TAG_BYTES = 16
export const VAULT_V2_KEY_BYTES = 32
export const VAULT_V2_MAX_WRITES_PER_DEK = 1 << 28 // 268,435,456 writes ceiling before mandatory DEK rotation

export const VaultCryptoErrorReasonSchema = Schema.Literals([
  "invalid_envelope",
  "invalid_aad",
  "decrypt_failed",
  "cmk_unavailable",
  "kms_unconfigured"
])

export type VaultCryptoErrorReason = typeof VaultCryptoErrorReasonSchema.Type

export class VaultCryptoError extends Schema.TaggedError<VaultCryptoError>()("VaultCryptoError", {
  reason: VaultCryptoErrorReasonSchema,
  message: Schema.String,
  status: Schema.Number
}) {
  constructor(reason: VaultCryptoErrorReason, message: string, status?: number) {
    super({
      reason,
      message,
      status: status ?? (reason === "cmk_unavailable" ? 423 : reason === "kms_unconfigured" ? 503 : 400)
    })
  }
}

export type VaultTenantScope = "account" | "team" | "workspace"
export type VaultSubkeyPurpose = "aead" | "hmac"

export interface VaultV2Aad {
  readonly tableName: string
  readonly tenantScope: VaultTenantScope
  readonly tenantId: string
  readonly recordId: string
  readonly keyEpoch: number
}

export interface VaultV2KeyMaterial {
  readonly dek: Buffer
  readonly keyEpoch: number
  readonly kmsKeyVersion: string
}

export interface ParsedVaultV2Envelope {
  readonly version: typeof VAULT_V2_ENVELOPE_PREFIX
  readonly keyEpoch: number
  readonly iv: Buffer
  readonly tag: Buffer
  readonly ciphertext: Buffer
}

const TENANT_SCOPES: ReadonlySet<string> = new Set(["account", "team", "workspace"])
const SUBKEY_PURPOSES: ReadonlySet<string> = new Set(["aead", "hmac"])
const B64URL_RE = /^[A-Za-z0-9_-]+$/

const assertValidAadField = (fieldName: string, value: string): string => {
  if (typeof value !== "string" || value.length === 0) {
    throw new VaultCryptoError("invalid_aad", `VaultCryptoV2 AAD field "${fieldName}" must be non-empty.`)
  }
  if (value.includes("\0")) {
    throw new VaultCryptoError("invalid_aad", `VaultCryptoV2 AAD field "${fieldName}" must not contain NUL bytes.`)
  }
  return value
}

const assertValidKeyEpoch = (keyEpoch: number): number => {
  if (!Number.isSafeInteger(keyEpoch) || keyEpoch < 1) {
    throw new VaultCryptoError("invalid_aad", "VaultCryptoV2 keyEpoch must be a positive integer.")
  }
  return keyEpoch
}

const assertValidDek = (dek: Buffer): void => {
  if (!Buffer.isBuffer(dek) || dek.length !== VAULT_V2_KEY_BYTES) {
    throw new VaultCryptoError("invalid_aad", "VaultCryptoV2 DEK must be a 32-byte Buffer.")
  }
}

const assertNonEmptySegment = (name: string, value: string): string => {
  if (typeof value !== "string" || value.length === 0 || value.includes("\0")) {
    throw new VaultCryptoError("invalid_aad", `VaultCryptoV2 HKDF segment "${name}" must be a non-empty NUL-free string.`)
  }
  return value
}

/**
 * Builds the canonical NUL-delimited AAD buffer:
 *   `${tableName}\0${tenantScope}\0${tenantId}\0${recordId}\0${keyEpoch}`
 */
export const buildVaultV2Aad = (aad: VaultV2Aad): Buffer => {
  const tableName = assertValidAadField("tableName", aad.tableName)
  const tenantScope = assertValidAadField("tenantScope", aad.tenantScope)
  if (!TENANT_SCOPES.has(tenantScope)) {
    throw new VaultCryptoError("invalid_aad", `Invalid VaultCryptoV2 tenantScope "${tenantScope}".`)
  }
  const tenantId = assertValidAadField("tenantId", aad.tenantId)
  const recordId = assertValidAadField("recordId", aad.recordId)
  const keyEpoch = assertValidKeyEpoch(aad.keyEpoch)
  return Buffer.from(`${tableName}\0${tenantScope}\0${tenantId}\0${recordId}\0${keyEpoch}`, "utf8")
}

/**
 * Derives a 32-byte table/purpose-scoped subkey via HKDF-SHA256:
 *   HKDF-SHA256(
 *     ikm  = dek32,
 *     salt = "${keyEpoch}:${kmsKeyVersion}",
 *     info = "openagents.vault.v2:${purpose}:${tableName}:${subPurpose}",
 *     len  = 32
 *   )
 *
 * Caller MUST zeroize the returned Buffer (`subkey.fill(0)`) in a `finally` block.
 */
export const deriveVaultV2Subkey = (params: {
  readonly dek: Buffer
  readonly keyEpoch: number
  readonly kmsKeyVersion: string
  readonly purpose: VaultSubkeyPurpose
  readonly tableName: string
  readonly subPurpose?: string | undefined
}): Buffer => {
  assertValidDek(params.dek)
  const keyEpoch = assertValidKeyEpoch(params.keyEpoch)
  const kmsKeyVersion = assertNonEmptySegment("kmsKeyVersion", params.kmsKeyVersion)
  if (!SUBKEY_PURPOSES.has(params.purpose)) {
    throw new VaultCryptoError("invalid_aad", `Unsupported VaultCryptoV2 subkey purpose "${String(params.purpose)}".`)
  }
  const tableName = assertNonEmptySegment("tableName", params.tableName)
  const subPurpose = assertNonEmptySegment("subPurpose", params.subPurpose ?? "default")

  const salt = Buffer.from(`${keyEpoch}:${kmsKeyVersion}`, "utf8")
  const info = Buffer.from(`openagents.vault.v2:${params.purpose}:${tableName}:${subPurpose}`, "utf8")
  const raw = hkdfSync("sha256", params.dek, salt, info, VAULT_V2_KEY_BYTES)
  return Buffer.from(raw)
}

/**
 * Checks whether a string matches the `oa_v2:` envelope prefix and structure.
 */
export const isVaultCryptoV2Envelope = (value: unknown): value is string => {
  if (typeof value !== "string") return false
  if (!value.startsWith(`${VAULT_V2_ENVELOPE_PREFIX}:`)) return false
  const parts = value.split(":")
  if (parts.length !== 5) return false
  const epochNum = Number(parts[1])
  if (!Number.isSafeInteger(epochNum) || epochNum < 1 || String(epochNum) !== parts[1]) return false
  return B64URL_RE.test(parts[2]!) && B64URL_RE.test(parts[3]!) && (parts[4]!.length === 0 || B64URL_RE.test(parts[4]!))
}

/**
 * Parses and strictly validates an `oa_v2:${keyEpoch}:${ivB64Url}:${tagB64Url}:${ctB64Url}` envelope.
 */
export const parseVaultCryptoV2Envelope = (envelope: string): ParsedVaultV2Envelope => {
  if (typeof envelope !== "string") {
    throw new VaultCryptoError("invalid_envelope", "VaultCryptoV2 envelope must be a string.")
  }
  const parts = envelope.split(":")
  if (parts.length !== 5 || parts[0] !== VAULT_V2_ENVELOPE_PREFIX) {
    throw new VaultCryptoError("invalid_envelope", "Malformed VaultCryptoV2 envelope format.")
  }
  const [, epochStr, ivB64, tagB64, ctB64] = parts as [string, string, string, string, string]
  const keyEpoch = Number(epochStr)
  if (!Number.isSafeInteger(keyEpoch) || keyEpoch < 1 || String(keyEpoch) !== epochStr) {
    throw new VaultCryptoError("invalid_envelope", "Invalid keyEpoch in VaultCryptoV2 envelope.")
  }
  if (!B64URL_RE.test(ivB64) || !B64URL_RE.test(tagB64) || (ctB64.length > 0 && !B64URL_RE.test(ctB64))) {
    throw new VaultCryptoError("invalid_envelope", "Invalid base64url encoding in VaultCryptoV2 envelope.")
  }
  const iv = Buffer.from(ivB64, "base64url")
  const tag = Buffer.from(tagB64, "base64url")
  const ciphertext = Buffer.from(ctB64, "base64url")
  if (iv.length !== VAULT_V2_IV_BYTES || tag.length !== VAULT_V2_TAG_BYTES) {
    throw new VaultCryptoError(
      "invalid_envelope",
      `Invalid IV (${iv.length}B) or auth tag (${tag.length}B) length in VaultCryptoV2 envelope.`
    )
  }
  return {
    version: VAULT_V2_ENVELOPE_PREFIX,
    keyEpoch,
    iv,
    tag,
    ciphertext
  }
}

/**
 * Encrypts raw bytes into a `VaultCryptoV2` AEAD envelope (`oa_v2:${keyEpoch}:${iv}:${tag}:${ct}`).
 */
export const encryptVaultV2Bytes = (params: {
  readonly key: VaultV2KeyMaterial
  readonly aad: VaultV2Aad
  readonly plaintext: Uint8Array
  readonly subPurpose?: string | undefined
}): string => {
  if (params.aad.keyEpoch !== params.key.keyEpoch) {
    throw new VaultCryptoError(
      "invalid_aad",
      "VaultCryptoV2 AAD keyEpoch must match the encryption keyMaterial keyEpoch."
    )
  }
  const aadBuf = buildVaultV2Aad(params.aad)
  const subkey = deriveVaultV2Subkey({
    dek: params.key.dek,
    keyEpoch: params.key.keyEpoch,
    kmsKeyVersion: params.key.kmsKeyVersion,
    purpose: "aead",
    tableName: params.aad.tableName,
    subPurpose: params.subPurpose
  })
  try {
    const iv = randomBytes(VAULT_V2_IV_BYTES)
    const cipher = createCipheriv("aes-256-gcm", subkey, iv, {
      authTagLength: VAULT_V2_TAG_BYTES
    })
    cipher.setAAD(aadBuf)
    const ciphertext = Buffer.concat([cipher.update(params.plaintext), cipher.final()])
    const tag = cipher.getAuthTag()
    return `${VAULT_V2_ENVELOPE_PREFIX}:${params.key.keyEpoch}:${iv.toString("base64url")}:${tag.toString("base64url")}:${ciphertext.toString("base64url")}`
  } finally {
    subkey.fill(0)
  }
}

/**
 * Decrypts and authenticates a `VaultCryptoV2` AEAD envelope back into raw bytes.
 */
export const decryptVaultV2Bytes = (params: {
  readonly key: VaultV2KeyMaterial
  readonly aad: VaultV2Aad
  readonly envelope: string
  readonly subPurpose?: string | undefined
}): Buffer => {
  const parsed = parseVaultCryptoV2Envelope(params.envelope)
  if (parsed.keyEpoch !== params.key.keyEpoch || parsed.keyEpoch !== params.aad.keyEpoch) {
    throw new VaultCryptoError(
      "decrypt_failed",
      "VaultCryptoV2 envelope keyEpoch does not match expected keyEpoch."
    )
  }
  const aadBuf = buildVaultV2Aad(params.aad)
  const subkey = deriveVaultV2Subkey({
    dek: params.key.dek,
    keyEpoch: params.key.keyEpoch,
    kmsKeyVersion: params.key.kmsKeyVersion,
    purpose: "aead",
    tableName: params.aad.tableName,
    subPurpose: params.subPurpose
  })
  try {
    const decipher = createDecipheriv("aes-256-gcm", subkey, parsed.iv, {
      authTagLength: VAULT_V2_TAG_BYTES
    })
    decipher.setAAD(aadBuf)
    decipher.setAuthTag(parsed.tag)
    return Buffer.concat([decipher.update(parsed.ciphertext), decipher.final()])
  } catch {
    throw new VaultCryptoError(
      "decrypt_failed",
      "Failed to decrypt or authenticate VaultCryptoV2 envelope."
    )
  } finally {
    subkey.fill(0)
  }
}

export const encryptVaultV2String = (params: {
  readonly key: VaultV2KeyMaterial
  readonly aad: VaultV2Aad
  readonly plaintext: string
  readonly subPurpose?: string | undefined
}): string =>
  encryptVaultV2Bytes({
    key: params.key,
    aad: params.aad,
    plaintext: Buffer.from(params.plaintext, "utf8"),
    subPurpose: params.subPurpose
  })

export const decryptVaultV2String = (params: {
  readonly key: VaultV2KeyMaterial
  readonly aad: VaultV2Aad
  readonly envelope: string
  readonly subPurpose?: string | undefined
}): string => decryptVaultV2Bytes(params).toString("utf8")

export const encryptVaultV2Json = (params: {
  readonly key: VaultV2KeyMaterial
  readonly aad: VaultV2Aad
  readonly payload: unknown
  readonly subPurpose?: string | undefined
}): string =>
  encryptVaultV2String({
    key: params.key,
    aad: params.aad,
    plaintext: JSON.stringify(params.payload),
    subPurpose: params.subPurpose
  })

export const decryptVaultV2Json = <T>(params: {
  readonly key: VaultV2KeyMaterial
  readonly aad: VaultV2Aad
  readonly envelope: string
  readonly subPurpose?: string | undefined
}): T => {
  const raw = decryptVaultV2String(params)
  try {
    return JSON.parse(raw) as T
  } catch {
    throw new VaultCryptoError("decrypt_failed", "Decrypted VaultCryptoV2 payload is not valid JSON.")
  }
}

/**
 * Computes a domain-separated HMAC-SHA256 digest using the `purpose = "hmac"` HKDF subkey.
 * Never reuses the AEAD subkey.
 */
export const computeVaultV2Hmac = (params: {
  readonly key: VaultV2KeyMaterial
  readonly tableName: string
  readonly message: string | Uint8Array
  readonly subPurpose?: string | undefined
}): string => {
  const macKey = deriveVaultV2Subkey({
    dek: params.key.dek,
    keyEpoch: params.key.keyEpoch,
    kmsKeyVersion: params.key.kmsKeyVersion,
    purpose: "hmac",
    tableName: params.tableName,
    subPurpose: params.subPurpose
  })
  try {
    return createHmac("sha256", macKey).update(params.message).digest("base64url")
  } finally {
    macKey.fill(0)
  }
}

export const verifyVaultV2Hmac = (params: {
  readonly key: VaultV2KeyMaterial
  readonly tableName: string
  readonly message: string | Uint8Array
  readonly expectedMacB64Url: string
  readonly subPurpose?: string | undefined
}): boolean => {
  const actual = computeVaultV2Hmac(params)
  const a = Buffer.from(actual, "utf8")
  const b = Buffer.from(params.expectedMacB64Url, "utf8")
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}
