/**
 * Layer 1 Local Device At-Rest Field Cipher (`oa_loc1:`).
 *
 * Lightweight Node `node:crypto` AES-256-GCM field envelope used across
 * `@openagentsinc/agent` JSONL stores (`memory/events.jsonl`, project transcript
 * mirrors) and Desktop SQLite stores (`projects.sqlite`, `transcripts.sqlite`,
 * `mcp-and-reviews.sqlite`).
 *
 * Envelope format: `oa_loc1:${ivB64Url}:${tagB64Url}:${ctB64Url}`
 *   - Cipher: AES-256-GCM with `{ authTagLength: 16 }`
 *   - IV: 12-byte OS CSPRNG (`crypto.randomBytes(12)`)
 *   - Tag: 16-byte GCM authentication tag (strictly validated)
 *   - AAD: UTF-8 domain/table/record binding string
 */
import crypto from "node:crypto"

export const OA_LOCAL_ENVELOPE_PREFIX = "oa_loc1:"
const EXPECTED_KEY_BYTES = 32
const EXPECTED_IV_BYTES = 12
const EXPECTED_TAG_BYTES = 16

function assertValidSubkey(subkey: Uint8Array): Buffer {
  if (!(subkey instanceof Uint8Array) || subkey.byteLength !== EXPECTED_KEY_BYTES) {
    throw new Error(
      `Invalid local encryption key length: expected ${EXPECTED_KEY_BYTES} bytes, got ${
        subkey instanceof Uint8Array ? subkey.byteLength : typeof subkey
      }`
    )
  }
  // Reject an all-zero buffer (e.g. a disposed/zeroized key) to fail closed.
  let nonZero = 0
  for (let i = 0; i < subkey.byteLength; i++) {
    nonZero |= subkey[i]!
  }
  if (nonZero === 0) {
    throw new Error("Local encryption key is zeroized or invalid")
  }
  return Buffer.from(subkey.buffer, subkey.byteOffset, subkey.byteLength)
}

function decodeBase64UrlStrict(encoded: string, label: string): Buffer {
  if (encoded.length === 0) return Buffer.alloc(0)
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) {
    throw new Error(`Malformed oa_loc1 ${label}: invalid base64url characters`)
  }
  const buf = Buffer.from(encoded, "base64url")
  if (buf.toString("base64url") !== encoded) {
    throw new Error(`Malformed oa_loc1 ${label}: non-canonical base64url encoding`)
  }
  return buf
}

export function isLocalEncryptedField(value: unknown): value is string {
  return typeof value === "string" && value.startsWith(OA_LOCAL_ENVELOPE_PREFIX)
}

/**
 * Encrypts a UTF-8 string with AES-256-GCM and binds it to `aad`.
 */
export function sealLocalField(subkey: Uint8Array, aad: string, plaintext: string): string {
  const keyBuf = assertValidSubkey(subkey)
  const iv = crypto.randomBytes(EXPECTED_IV_BYTES)
  const cipher = crypto.createCipheriv("aes-256-gcm", keyBuf, iv, {
    authTagLength: EXPECTED_TAG_BYTES
  })
  cipher.setAAD(Buffer.from(aad, "utf8"))
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()])
  const tag = cipher.getAuthTag()
  if (iv.byteLength !== EXPECTED_IV_BYTES || tag.byteLength !== EXPECTED_TAG_BYTES) {
    throw new Error("AES-256-GCM invariant failed: unexpected IV or auth tag length")
  }
  return `${OA_LOCAL_ENVELOPE_PREFIX}${iv.toString("base64url")}:${tag.toString("base64url")}:${ct.toString("base64url")}`
}

/**
 * Decrypts an `oa_loc1:` AES-256-GCM field envelope bound to `aad`.
 *
 * Backward-compatible hydration: if `stored` does not start with `oa_loc1:`,
 * returns `stored` unchanged as legacy plaintext. If `stored` starts with
 * `oa_loc1:`, any structural error, wrong key, wrong AAD, or tampered tag/ciphertext
 * throws (fail closed).
 */
export function openLocalField(subkey: Uint8Array, aad: string, stored: string): string {
  if (!isLocalEncryptedField(stored)) {
    return stored
  }
  const keyBuf = assertValidSubkey(subkey)
  const parts = stored.split(":")
  if (parts.length !== 4 || parts[0] !== "oa_loc1") {
    throw new Error("Malformed oa_loc1 envelope: expected 4 colon-separated segments")
  }
  const iv = decodeBase64UrlStrict(parts[1]!, "iv")
  const tag = decodeBase64UrlStrict(parts[2]!, "authTag")
  const ct = decodeBase64UrlStrict(parts[3]!, "ciphertext")
  if (iv.byteLength !== EXPECTED_IV_BYTES || tag.byteLength !== EXPECTED_TAG_BYTES) {
    throw new Error(
      `Invalid oa_loc1 parameter lengths: iv=${iv.byteLength} (expected ${EXPECTED_IV_BYTES}), tag=${tag.byteLength} (expected ${EXPECTED_TAG_BYTES})`
    )
  }
  const decipher = crypto.createDecipheriv("aes-256-gcm", keyBuf, iv, {
    authTagLength: EXPECTED_TAG_BYTES
  })
  decipher.setAAD(Buffer.from(aad, "utf8"))
  decipher.setAuthTag(tag)
  const plain = Buffer.concat([decipher.update(ct), decipher.final()])
  return plain.toString("utf8")
}
