import crypto from "node:crypto"
import type { CloudAgentAuthMetadata, EncryptedVaultBlob } from "./types.ts"

function deriveAesKey(secret: string): Buffer {
  const trimmed = secret.trim()
  if (!trimmed) {
    throw new Error("CLOUD_AGENT_VAULT_KEY is required.")
  }
  const raw = Buffer.from(trimmed, "base64")
  if (raw.length === 32 && raw.toString("base64") === trimmed) {
    return raw
  }
  return crypto.createHash("sha256").update(trimmed, "utf8").digest()
}

export function encryptVaultPayload(
  plaintextJson: string,
  vaultKey: string,
  metadata: CloudAgentAuthMetadata
): EncryptedVaultBlob {
  const key = deriveAesKey(vaultKey)
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv)
  const ciphertext = Buffer.concat([
    cipher.update(plaintextJson, "utf8"),
    cipher.final()
  ])
  const tag = cipher.getAuthTag()
  return {
    version: 1,
    alg: "aes-256-gcm",
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    ciphertext: ciphertext.toString("base64"),
    metadata
  }
}

export function decryptVaultPayload(
  blob: EncryptedVaultBlob,
  vaultKey: string
): string {
  if (blob.version !== 1 || blob.alg !== "aes-256-gcm") {
    throw new Error(`Unsupported vault blob format v${String(blob.version)}.`)
  }
  const key = deriveAesKey(vaultKey)
  const iv = Buffer.from(blob.iv, "base64")
  const tag = Buffer.from(blob.tag, "base64")
  const ciphertext = Buffer.from(blob.ciphertext, "base64")
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv)
  decipher.setAuthTag(tag)
  const plaintext = Buffer.concat([
    decipher.update(ciphertext),
    decipher.final()
  ])
  return plaintext.toString("utf8")
}

export function timingSafeTokenEqual(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, "utf8")
  const bBuf = Buffer.from(b, "utf8")
  if (aBuf.length !== bBuf.length) {
    crypto.timingSafeEqual(aBuf, Buffer.alloc(aBuf.length))
    return false
  }
  return crypto.timingSafeEqual(aBuf, bBuf)
}

export function generateRandomToken(bytes = 24): string {
  return crypto.randomBytes(bytes).toString("base64url")
}

export function generateAgentId(): string {
  return `ca_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`
}

export function extractAuthMetadataFromTokenJson(
  tokenPayloadJson: string,
  sourceHost: string | null = null
): CloudAgentAuthMetadata {
  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(tokenPayloadJson) as Record<string, unknown>
  } catch (err) {
    const detail = err instanceof Error ? err.message : "parse error"
    throw new Error(`tokenPayloadJson must be valid JSON (${detail}).`)
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("tokenPayloadJson must be a JSON object.")
  }
  if (!("token" in parsed) && !("access_token" in parsed) && !("refresh_token" in parsed)) {
    throw new Error("tokenPayloadJson does not contain an Antigravity token object.")
  }
  return {
    email:
      typeof parsed.id_token_email === "string"
        ? parsed.id_token_email
        : typeof parsed.email === "string"
          ? parsed.email
          : null,
    projectId:
      typeof parsed.project_id === "string"
        ? parsed.project_id
        : typeof parsed.projectId === "string"
          ? parsed.projectId
          : null,
    region: typeof parsed.region === "string" ? parsed.region : null,
    authMethod:
      typeof parsed.auth_method === "string"
        ? parsed.auth_method
        : typeof parsed.authMethod === "string"
          ? parsed.authMethod
          : null,
    sourceHost,
    updatedAt: new Date().toISOString()
  }
}
