import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createSign,
  randomBytes,
  timingSafeEqual
} from "node:crypto"
import fs from "node:fs/promises"
import { isProductionEnvironment } from "../Auth.ts"
import {
  decryptVaultV2Bytes,
  decryptVaultV2String,
  encryptVaultV2Bytes,
  encryptVaultV2String,
  parseVaultCryptoV2Envelope,
  VAULT_V2_IV_BYTES,
  VAULT_V2_KEY_BYTES,
  VAULT_V2_MAX_WRITES_PER_DEK,
  VAULT_V2_TAG_BYTES,
  VaultCryptoError,
  type VaultTenantScope
} from "./VaultCryptoV2.ts"

/**
 * Cloud KMS Envelope Encryption Adapters (`GcpCloudKmsAdapter`, `LocalDevKmsAdapter`)
 * and `TenantDekManager` with zeroized 5-minute LRU RAM DEK cache.
 *
 * Security invariants:
 *  - Raw 32-byte DEKs live ONLY in RAM for up to 5 minutes (`ttlMs = 300_000`, `maxEntries = 4096`).
 *  - Every DEK Buffer is zeroized (`buf.fill(0)`) immediately on TTL expiry, LRU eviction,
 *    explicit `evictTenant()`, or `CmekUnavailableError`.
 *  - `LocalDevKmsAdapter` fails closed whenever `isProductionEnvironment(env)` is true.
 *  - Never logs or includes OAuth access tokens or raw KMS key bytes in error messages.
 */

export type KmsProviderKind = "gcp_kms" | "aws_kms" | "local_dev"
export type TenantDekStatus = "active" | "decrypt_only" | "revoked"
export type CmkConfigStatus = "pending_verify" | "active" | "key_unavailable" | "revoked"

export interface KmsWrapResult {
  readonly wrappedDekB64: string
  readonly kmsKeyVersion: string
}

export interface KmsVerifyResult {
  readonly ok: true
  readonly kmsKeyVersion: string
}

export interface KmsProvider {
  readonly providerKind: KmsProviderKind
  wrapDek(keyResource: string, dek32: Buffer): Promise<KmsWrapResult>
  unwrapDek(keyResource: string, wrappedDekB64: string): Promise<Buffer>
  verifyKeyAccess(keyResource: string): Promise<KmsVerifyResult>
}

export class CmekUnavailableError extends VaultCryptoError {
  readonly keyResource: string
  readonly httpStatus?: number | undefined

  constructor(keyResource: string, message: string, httpStatus?: number) {
    super("cmk_unavailable", message, 423)
    this.name = "CmekUnavailableError"
    this.keyResource = keyResource
    this.httpStatus = httpStatus
  }
}

const assertDek32 = (dek: Buffer): void => {
  if (!Buffer.isBuffer(dek) || dek.length !== VAULT_V2_KEY_BYTES) {
    throw new VaultCryptoError("invalid_aad", "DEK must be exactly 32 bytes.")
  }
}

const assertKeyResource = (keyResource: string): string => {
  const trimmed = keyResource.trim()
  if (trimmed.length === 0) {
    throw new VaultCryptoError("kms_unconfigured", "KMS keyResource must be non-empty.")
  }
  return trimmed
}

const defaultVerifyKeyAccess = async (
  provider: Pick<KmsProvider, "wrapDek" | "unwrapDek">,
  keyResource: string
): Promise<KmsVerifyResult> => {
  const probe = randomBytes(VAULT_V2_KEY_BYTES)
  let unwrapped: Buffer | null = null
  try {
    const wrapped = await provider.wrapDek(keyResource, probe)
    unwrapped = await provider.unwrapDek(keyResource, wrapped.wrappedDekB64)
    if (unwrapped.length !== probe.length || !timingSafeEqual(probe, unwrapped)) {
      throw new CmekUnavailableError(keyResource, "KMS verification round-trip mismatch.")
    }
    return { ok: true, kmsKeyVersion: wrapped.kmsKeyVersion }
  } finally {
    probe.fill(0)
    if (unwrapped) unwrapped.fill(0)
  }
}

// ---- GCP Cloud KMS v1 REST Adapter ----

export type GcpAccessTokenProvider = () => Promise<string>

interface ServiceAccountJson {
  readonly client_email: string
  readonly private_key: string
  readonly token_uri?: string | undefined
}

const GCP_KMS_SCOPE = "https://www.googleapis.com/auth/cloudkms"
const DEFAULT_GCP_TOKEN_URI = "https://oauth2.googleapis.com/token"
const GCE_METADATA_TOKEN_URL =
  "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token"
const CLOUD_KMS_API_BASE = "https://cloudkms.googleapis.com/v1"

const encodeJwtSegment = (obj: unknown): string =>
  Buffer.from(JSON.stringify(obj), "utf8").toString("base64url")

const exchangeServiceAccountJwt = async (
  sa: ServiceAccountJson,
  fetchFn: typeof fetch
): Promise<{ readonly accessToken: string; readonly expiresAtMs: number }> => {
  const nowSec = Math.floor(Date.now() / 1000)
  const tokenUri = (sa.token_uri ?? DEFAULT_GCP_TOKEN_URI).trim() || DEFAULT_GCP_TOKEN_URI
  const header = encodeJwtSegment({ alg: "RS256", typ: "JWT" })
  const payload = encodeJwtSegment({
    iss: sa.client_email,
    scope: GCP_KMS_SCOPE,
    aud: tokenUri,
    iat: nowSec,
    exp: nowSec + 3600
  })
  const signingInput = `${header}.${payload}`
  const signer = createSign("RSA-SHA256")
  signer.update(signingInput)
  signer.end()
  const sig = signer.sign(sa.private_key).toString("base64url")
  const assertion = `${signingInput}.${sig}`

  const body = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion
  }).toString()

  const resp = await fetchFn(tokenUri, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body
  })
  if (!resp.ok) {
    throw new VaultCryptoError(
      "kms_unconfigured",
      `GCP service account token exchange failed with HTTP ${resp.status}.`,
      503
    )
  }
  const parsed = (await resp.json()) as { access_token?: unknown; expires_in?: unknown }
  if (typeof parsed.access_token !== "string" || parsed.access_token.length === 0) {
    throw new VaultCryptoError("kms_unconfigured", "GCP token endpoint did not return an access_token.", 503)
  }
  const expiresInSec = typeof parsed.expires_in === "number" && parsed.expires_in > 60 ? parsed.expires_in : 3000
  return {
    accessToken: parsed.access_token,
    expiresAtMs: Date.now() + (expiresInSec - 60) * 1000
  }
}

export const createGcpAccessTokenProvider = (opts?: {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly fetchFn?: typeof fetch | undefined
}): GcpAccessTokenProvider => {
  const env = opts?.env ?? process.env
  const fetchFn = opts?.fetchFn ?? globalThis.fetch
  let cached: { readonly accessToken: string; readonly expiresAtMs: number } | null = null

  return async () => {
    const direct = (env["OA_GCP_ACCESS_TOKEN"] ?? "").trim()
    if (direct.length > 0) return direct

    if (cached && cached.expiresAtMs > Date.now()) {
      return cached.accessToken
    }

    const saJsonRaw = (env["OA_GCP_SERVICE_ACCOUNT_JSON"] ?? "").trim()
    const credPath = (env["GOOGLE_APPLICATION_CREDENTIALS"] ?? "").trim()
    if (saJsonRaw.length > 0 || credPath.length > 0) {
      let rawText = saJsonRaw
      if (!rawText && credPath) {
        try {
          rawText = await fs.readFile(credPath, "utf8")
        } catch {
          throw new VaultCryptoError("kms_unconfigured", "Failed to read GCP service account credentials file.", 503)
        }
      }
      let parsed: Partial<ServiceAccountJson>
      try {
        parsed = JSON.parse(rawText) as Partial<ServiceAccountJson>
      } catch {
        throw new VaultCryptoError("kms_unconfigured", "Invalid GCP service account JSON format.", 503)
      }
      if (typeof parsed.client_email === "string" && typeof parsed.private_key === "string") {
        cached = await exchangeServiceAccountJwt(
          {
            client_email: parsed.client_email,
            private_key: parsed.private_key,
            token_uri: parsed.token_uri
          },
          fetchFn
        )
        return cached.accessToken
      }
    }

    // Fallback: GCE / Cloud Run Metadata Server
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 4_000)
    try {
      const resp = await fetchFn(GCE_METADATA_TOKEN_URL, {
        method: "GET",
        headers: { "Metadata-Flavor": "Google" },
        signal: controller.signal
      })
      if (!resp.ok) {
        throw new VaultCryptoError(
          "kms_unconfigured",
          `GCP metadata token server returned HTTP ${resp.status}.`,
          503
        )
      }
      const data = (await resp.json()) as { access_token?: unknown; expires_in?: unknown }
      if (typeof data.access_token !== "string" || data.access_token.length === 0) {
        throw new VaultCryptoError("kms_unconfigured", "GCP metadata server omitted access_token.", 503)
      }
      const expiresIn = typeof data.expires_in === "number" && data.expires_in > 60 ? data.expires_in : 300
      cached = {
        accessToken: data.access_token,
        expiresAtMs: Date.now() + (expiresIn - 30) * 1000
      }
      return cached.accessToken
    } catch (err) {
      if (err instanceof VaultCryptoError) throw err
      throw new VaultCryptoError(
        "kms_unconfigured",
        "No GCP Cloud KMS credentials available (set OA_GCP_ACCESS_TOKEN, OA_GCP_SERVICE_ACCOUNT_JSON, GOOGLE_APPLICATION_CREDENTIALS, or run on GCE/Cloud Run).",
        503
      )
    } finally {
      clearTimeout(timer)
    }
  }
}

const isCmekUnavailableStatus = (httpStatus: number, grpcStatus: string): boolean => {
  if (httpStatus === 403 || httpStatus === 404 || httpStatus === 400) {
    if (httpStatus === 403 || httpStatus === 404) return true
    if (grpcStatus === "FAILED_PRECONDITION" || grpcStatus === "PERMISSION_DENIED" || grpcStatus === "NOT_FOUND") {
      return true
    }
    return true
  }
  return false
}

export class GcpCloudKmsAdapter implements KmsProvider {
  readonly providerKind: KmsProviderKind = "gcp_kms"
  private readonly getAccessToken: GcpAccessTokenProvider
  private readonly fetchFn: typeof fetch
  private readonly apiBaseUrl: string
  private readonly timeoutMs: number

  constructor(opts?: {
    readonly getAccessToken?: GcpAccessTokenProvider | undefined
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly fetchFn?: typeof fetch | undefined
    readonly apiBaseUrl?: string | undefined
    readonly timeoutMs?: number | undefined
  }) {
    this.fetchFn = opts?.fetchFn ?? globalThis.fetch
    this.getAccessToken =
      opts?.getAccessToken ?? createGcpAccessTokenProvider({ env: opts?.env, fetchFn: this.fetchFn })
    this.apiBaseUrl = (opts?.apiBaseUrl ?? CLOUD_KMS_API_BASE).replace(/\/+$/, "")
    this.timeoutMs = opts?.timeoutMs ?? 10_000
  }

  private async callKms(
    keyResource: string,
    action: "encrypt" | "decrypt",
    body: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    const cleanResource = assertKeyResource(keyResource).replace(/^\/+/, "")
    const token = await this.getAccessToken()
    const url = `${this.apiBaseUrl}/${cleanResource}:${action}`
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const resp = await this.fetchFn(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json"
        },
        body: JSON.stringify(body),
        signal: controller.signal
      })
      if (!resp.ok) {
        let grpcStatus = ""
        try {
          const errJson = (await resp.json()) as { error?: { status?: unknown } }
          if (typeof errJson?.error?.status === "string") {
            grpcStatus = errJson.error.status
          }
        } catch {
          // ignore non-JSON body
        }
        if (isCmekUnavailableStatus(resp.status, grpcStatus)) {
          throw new CmekUnavailableError(
            cleanResource,
            `GCP Cloud KMS ${action} rejected (${resp.status}${grpcStatus ? ` ${grpcStatus}` : ""}): key disabled, revoked, or inaccessible.`,
            resp.status
          )
        }
        throw new VaultCryptoError(
          "kms_unconfigured",
          `GCP Cloud KMS ${action} failed with HTTP ${resp.status}.`,
          503
        )
      }
      return (await resp.json()) as Record<string, unknown>
    } catch (err) {
      if (err instanceof VaultCryptoError) throw err
      throw new VaultCryptoError("kms_unconfigured", `GCP Cloud KMS ${action} request failed.`, 503)
    } finally {
      clearTimeout(timer)
    }
  }

  async wrapDek(keyResource: string, dek32: Buffer): Promise<KmsWrapResult> {
    assertDek32(dek32)
    const data = await this.callKms(keyResource, "encrypt", {
      plaintext: dek32.toString("base64")
    })
    const ciphertext = data["ciphertext"]
    const name = data["name"]
    if (typeof ciphertext !== "string" || ciphertext.length === 0) {
      throw new VaultCryptoError("kms_unconfigured", "GCP Cloud KMS encrypt omitted ciphertext.", 503)
    }
    const kmsKeyVersion =
      typeof name === "string" && name.length > 0 ? name : `${assertKeyResource(keyResource)}/cryptoKeyVersions/1`
    return {
      wrappedDekB64: ciphertext,
      kmsKeyVersion
    }
  }

  async unwrapDek(keyResource: string, wrappedDekB64: string): Promise<Buffer> {
    if (typeof wrappedDekB64 !== "string" || wrappedDekB64.trim().length === 0) {
      throw new VaultCryptoError("invalid_envelope", "wrappedDekB64 must be non-empty.")
    }
    const data = await this.callKms(keyResource, "decrypt", {
      ciphertext: wrappedDekB64
    })
    const plaintextB64 = data["plaintext"]
    if (typeof plaintextB64 !== "string" || plaintextB64.length === 0) {
      throw new VaultCryptoError("decrypt_failed", "GCP Cloud KMS decrypt omitted plaintext.")
    }
    const dek = Buffer.from(plaintextB64, "base64")
    if (dek.length !== VAULT_V2_KEY_BYTES) {
      dek.fill(0)
      throw new VaultCryptoError("decrypt_failed", "Unwrapped DEK length is not 32 bytes.")
    }
    return dek
  }

  async verifyKeyAccess(keyResource: string): Promise<KmsVerifyResult> {
    return defaultVerifyKeyAccess(this, keyResource)
  }
}

// ---- Local Dev / Test KMS Adapter (Strictly Refused in Production) ----

export class LocalDevKmsAdapter implements KmsProvider {
  readonly providerKind: KmsProviderKind = "local_dev"
  private readonly keks = new Map<string, Buffer>()
  private readonly keyVersions = new Map<string, number>()
  private readonly disabledKeys = new Set<string>()
  private readonly seed: string

  constructor(opts?: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly seed?: string | undefined
  }) {
    const env = opts?.env ?? process.env
    if (isProductionEnvironment(env)) {
      throw new VaultCryptoError(
        "kms_unconfigured",
        "LocalDevKmsAdapter is strictly forbidden in production environments. Configure OA_KMS_KEY_RESOURCE with Cloud KMS credentials.",
        503
      )
    }
    this.seed = opts?.seed ?? randomBytes(32).toString("hex")
  }

  private getKeyVersionNumber(keyResource: string): number {
    return this.keyVersions.get(keyResource) ?? 1
  }

  private deriveKek(keyResource: string, version: number): Buffer {
    const mapKey = `${keyResource}#v${version}`
    let buf = this.keks.get(mapKey)
    if (!buf) {
      buf = createHash("sha256")
        .update(`openagents.local-dev-kms.v1:${this.seed}:${keyResource}:v${version}`, "utf8")
        .digest()
      this.keks.set(mapKey, buf)
    }
    return buf
  }

  /** Test helper: simulate KMS KEK version rotation (`v1 -> v2`). */
  rotateKeyVersion(keyResource: string): string {
    const clean = assertKeyResource(keyResource)
    const next = this.getKeyVersionNumber(clean) + 1
    this.keyVersions.set(clean, next)
    return `${clean}/cryptoKeyVersions/${next}`
  }

  /** Test helper: simulate customer CMEK disable / IAM revocation. */
  disableKey(keyResource: string): void {
    this.disabledKeys.add(assertKeyResource(keyResource))
  }

  /** Test helper: simulate customer re-enabling a previously disabled CMEK. */
  enableKey(keyResource: string): void {
    this.disabledKeys.delete(assertKeyResource(keyResource))
  }

  isKeyDisabled(keyResource: string): boolean {
    return this.disabledKeys.has(assertKeyResource(keyResource))
  }

  async wrapDek(keyResource: string, dek32: Buffer): Promise<KmsWrapResult> {
    const clean = assertKeyResource(keyResource)
    assertDek32(dek32)
    if (this.disabledKeys.has(clean)) {
      throw new CmekUnavailableError(clean, "LocalDevKmsAdapter key is disabled (simulated CMEK kill-switch).", 403)
    }
    const ver = this.getKeyVersionNumber(clean)
    const kek = this.deriveKek(clean, ver)
    const iv = randomBytes(VAULT_V2_IV_BYTES)
    const cipher = createCipheriv("aes-256-gcm", kek, iv, { authTagLength: VAULT_V2_TAG_BYTES })
    cipher.setAAD(Buffer.from(`${clean}\0v${ver}`, "utf8"))
    const ct = Buffer.concat([cipher.update(dek32), cipher.final()])
    const tag = cipher.getAuthTag()
    const payload = JSON.stringify({
      v: ver,
      iv: iv.toString("base64url"),
      tag: tag.toString("base64url"),
      ct: ct.toString("base64url")
    })
    return {
      wrappedDekB64: Buffer.from(payload, "utf8").toString("base64"),
      kmsKeyVersion: `${clean}/cryptoKeyVersions/${ver}`
    }
  }

  async unwrapDek(keyResource: string, wrappedDekB64: string): Promise<Buffer> {
    const clean = assertKeyResource(keyResource)
    if (this.disabledKeys.has(clean)) {
      throw new CmekUnavailableError(clean, "LocalDevKmsAdapter key is disabled (simulated CMEK kill-switch).", 403)
    }
    let parsed: { v?: unknown; iv?: unknown; tag?: unknown; ct?: unknown }
    try {
      parsed = JSON.parse(Buffer.from(wrappedDekB64, "base64").toString("utf8")) as typeof parsed
    } catch {
      throw new VaultCryptoError("invalid_envelope", "Malformed local-dev wrapped DEK.")
    }
    if (
      typeof parsed.v !== "number" ||
      typeof parsed.iv !== "string" ||
      typeof parsed.tag !== "string" ||
      typeof parsed.ct !== "string"
    ) {
      throw new VaultCryptoError("invalid_envelope", "Incomplete local-dev wrapped DEK.")
    }
    const iv = Buffer.from(parsed.iv, "base64url")
    const tag = Buffer.from(parsed.tag, "base64url")
    const ct = Buffer.from(parsed.ct, "base64url")
    if (iv.length !== VAULT_V2_IV_BYTES || tag.length !== VAULT_V2_TAG_BYTES) {
      throw new VaultCryptoError("invalid_envelope", "Invalid IV/tag in local-dev wrapped DEK.")
    }
    const kek = this.deriveKek(clean, parsed.v)
    try {
      const decipher = createDecipheriv("aes-256-gcm", kek, iv, { authTagLength: VAULT_V2_TAG_BYTES })
      decipher.setAAD(Buffer.from(`${clean}\0v${parsed.v}`, "utf8"))
      decipher.setAuthTag(tag)
      const dek = Buffer.concat([decipher.update(ct), decipher.final()])
      if (dek.length !== VAULT_V2_KEY_BYTES) {
        dek.fill(0)
        throw new VaultCryptoError("decrypt_failed", "Unwrapped DEK length mismatch.")
      }
      return dek
    } catch (err) {
      if (err instanceof VaultCryptoError) throw err
      throw new VaultCryptoError("decrypt_failed", "Failed to unwrap DEK with LocalDevKmsAdapter.")
    }
  }

  async verifyKeyAccess(keyResource: string): Promise<KmsVerifyResult> {
    return defaultVerifyKeyAccess(this, keyResource)
  }
}

export const createKmsProviderFromEnv = (
  env: Readonly<Record<string, string | undefined>> = process.env
): {
  readonly kmsProvider: KmsProvider
  readonly defaultKeyResource: string
} => {
  const keyResource = (env["OA_KMS_KEY_RESOURCE"] ?? "").trim()
  if (keyResource.length > 0) {
    return {
      kmsProvider: new GcpCloudKmsAdapter({ env }),
      defaultKeyResource: keyResource
    }
  }
  if (isProductionEnvironment(env)) {
    throw new VaultCryptoError(
      "kms_unconfigured",
      "OA_KMS_KEY_RESOURCE is required in production environments.",
      503
    )
  }
  const allowDev = (env["OA_ALLOW_INSECURE_DEV_KEYS"] ?? "").trim() === "1"
  const isTest = env["NODE_ENV"] === "test" || Boolean(env["VITEST"])
  if (!allowDev && !isTest && (env["OA_REQUIRE_KMS"] ?? "").trim() === "1") {
    throw new VaultCryptoError(
      "kms_unconfigured",
      "OA_KMS_KEY_RESOURCE is not set and OA_ALLOW_INSECURE_DEV_KEYS=1 is not enabled.",
      503
    )
  }
  return {
    kmsProvider: new LocalDevKmsAdapter({ env, seed: "oa-local-dev-kms-default-seed" }),
    defaultKeyResource: "projects/local-dev/locations/global/keyRings/oa-dev/cryptoKeys/oa-dev-kek"
  }
}

// ---- Tenant DEK Store & LRU Zeroizing Cache Manager ----

export interface TenantEncryptionKeyRecord {
  readonly tenantScope: VaultTenantScope
  readonly tenantId: string
  readonly keyEpoch: number
  readonly kmsProvider: KmsProviderKind
  readonly kmsKeyResource: string
  readonly kmsKeyVersion: string
  readonly hkdfSaltKeyVersion?: string | undefined
  readonly wrappedDekB64: string
  readonly cmkConfigId?: string | undefined
  readonly status: TenantDekStatus
  readonly writeCountEstimate: number
  readonly createdMs: number
  readonly rotatedAtMs?: number | undefined
  readonly revokedAtMs?: number | undefined
}

export interface CmkConfigurationRecord {
  readonly teamId: string
  readonly cmkKeyId: string
  readonly kmsProvider: "gcp_kms" | "aws_kms"
  readonly kmsKeyResource: string
  readonly serviceAccountEmail: string
  readonly status: CmkConfigStatus
  readonly lastVerifiedMs: number
  readonly createdMs: number
}

export interface TenantDekStore {
  getActiveKey(tenantScope: VaultTenantScope, tenantId: string): Promise<TenantEncryptionKeyRecord | null>
  getKeyByEpoch(
    tenantScope: VaultTenantScope,
    tenantId: string,
    keyEpoch: number
  ): Promise<TenantEncryptionKeyRecord | null>
  listKeys(tenantScope: VaultTenantScope, tenantId: string): Promise<ReadonlyArray<TenantEncryptionKeyRecord>>
  saveKey(record: TenantEncryptionKeyRecord): Promise<TenantEncryptionKeyRecord>
  getTeamCmk(teamId: string): Promise<CmkConfigurationRecord | null>
  saveTeamCmk(record: CmkConfigurationRecord): Promise<CmkConfigurationRecord>
  updateTeamCmkStatus(teamId: string, status: CmkConfigStatus, verifiedMs?: number): Promise<void>
}

export class InMemoryTenantDekStore implements TenantDekStore {
  private readonly keys = new Map<string, TenantEncryptionKeyRecord>()
  private readonly cmks = new Map<string, CmkConfigurationRecord>()

  private keyId(scope: VaultTenantScope, tenantId: string, epoch: number): string {
    return `${scope}\0${tenantId}\0${epoch}`
  }

  async getActiveKey(tenantScope: VaultTenantScope, tenantId: string): Promise<TenantEncryptionKeyRecord | null> {
    let best: TenantEncryptionKeyRecord | null = null
    for (const rec of this.keys.values()) {
      if (rec.tenantScope === tenantScope && rec.tenantId === tenantId && rec.status === "active") {
        if (!best || rec.keyEpoch > best.keyEpoch) best = rec
      }
    }
    return best
  }

  async getKeyByEpoch(
    tenantScope: VaultTenantScope,
    tenantId: string,
    keyEpoch: number
  ): Promise<TenantEncryptionKeyRecord | null> {
    return this.keys.get(this.keyId(tenantScope, tenantId, keyEpoch)) ?? null
  }

  async listKeys(
    tenantScope: VaultTenantScope,
    tenantId: string
  ): Promise<ReadonlyArray<TenantEncryptionKeyRecord>> {
    return Array.from(this.keys.values())
      .filter((r) => r.tenantScope === tenantScope && r.tenantId === tenantId)
      .sort((a, b) => b.keyEpoch - a.keyEpoch)
  }

  async saveKey(record: TenantEncryptionKeyRecord): Promise<TenantEncryptionKeyRecord> {
    this.keys.set(this.keyId(record.tenantScope, record.tenantId, record.keyEpoch), record)
    return record
  }

  async getTeamCmk(teamId: string): Promise<CmkConfigurationRecord | null> {
    return this.cmks.get(teamId) ?? null
  }

  async saveTeamCmk(record: CmkConfigurationRecord): Promise<CmkConfigurationRecord> {
    this.cmks.set(record.teamId, record)
    return record
  }

  async updateTeamCmkStatus(teamId: string, status: CmkConfigStatus, verifiedMs?: number): Promise<void> {
    const existing = this.cmks.get(teamId)
    if (!existing) return
    this.cmks.set(teamId, {
      ...existing,
      status,
      ...(verifiedMs !== undefined ? { lastVerifiedMs: verifiedMs } : {})
    })
  }
}

interface CachedDekEntry {
  readonly tenantScope: VaultTenantScope
  readonly tenantId: string
  readonly keyEpoch: number
  readonly kmsKeyResource: string
  readonly kmsKeyVersion: string
  readonly hkdfSaltKeyVersion: string
  readonly cmkConfigId?: string | undefined
  readonly dek: Buffer
  readonly expiresAtMs: number
  writeCountEstimate: number
  unflushedWrites: number
}

export interface ResolvedTenantDek {
  readonly dek: Buffer
  readonly keyEpoch: number
  readonly kmsKeyVersion: string
  readonly hkdfSaltKeyVersion: string
  readonly kmsKeyResource: string
  readonly cmkConfigId?: string | undefined
  readonly writeCountEstimate: number
}

export const DEFAULT_DEK_CACHE_TTL_MS = 300_000 // 5 minutes
export const DEFAULT_DEK_CACHE_MAX_ENTRIES = 4096
export const DEFAULT_WRITE_COUNT_FLUSH_INTERVAL = 250

export class TenantDekManager {
  readonly kmsProvider: KmsProvider
  readonly defaultKeyResource: string
  readonly store: TenantDekStore
  private readonly ttlMs: number
  private readonly maxEntries: number
  private readonly writeCountFlushInterval: number
  private readonly nowMs: () => number
  private readonly cache = new Map<string, CachedDekEntry>()
  private readonly activeEpochCache = new Map<string, { readonly keyEpoch: number; readonly expiresAtMs: number }>()
  private readonly teamCmkCache = new Map<string, { readonly cmk: CmkConfigurationRecord | null; readonly expiresAtMs: number }>()

  constructor(opts: {
    readonly kmsProvider: KmsProvider
    readonly defaultKeyResource: string
    readonly store?: TenantDekStore | undefined
    readonly ttlMs?: number | undefined
    readonly maxEntries?: number | undefined
    readonly writeCountFlushInterval?: number | undefined
    readonly nowMs?: (() => number) | undefined
  }) {
    this.kmsProvider = opts.kmsProvider
    this.defaultKeyResource = assertKeyResource(opts.defaultKeyResource)
    this.store = opts.store ?? new InMemoryTenantDekStore()
    this.ttlMs = opts.ttlMs ?? DEFAULT_DEK_CACHE_TTL_MS
    this.maxEntries = Math.max(1, opts.maxEntries ?? DEFAULT_DEK_CACHE_MAX_ENTRIES)
    this.writeCountFlushInterval = Math.max(
      1,
      opts.writeCountFlushInterval ??
        (this.store instanceof InMemoryTenantDekStore ? 1 : DEFAULT_WRITE_COUNT_FLUSH_INTERVAL)
    )
    this.nowMs = opts.nowMs ?? (() => Date.now())
  }

  private tenantKey(scope: VaultTenantScope, tenantId: string): string {
    return `${scope}\0${tenantId}`
  }

  private cacheKey(scope: VaultTenantScope, tenantId: string, keyEpoch: number): string {
    return `${scope}\0${tenantId}\0${keyEpoch}`
  }

  private deleteAndZeroize(cacheKey: string): boolean {
    const existing = this.cache.get(cacheKey)
    if (!existing) return false
    existing.dek.fill(0)
    this.cache.delete(cacheKey)
    return true
  }

  private sweepExpired(now: number): void {
    for (const [k, entry] of this.cache) {
      if (entry.expiresAtMs <= now) {
        entry.dek.fill(0)
        this.cache.delete(k)
      }
    }
    for (const [k, entry] of this.activeEpochCache) {
      if (entry.expiresAtMs <= now) {
        this.activeEpochCache.delete(k)
      }
    }
    for (const [k, entry] of this.teamCmkCache) {
      if (entry.expiresAtMs <= now) {
        this.teamCmkCache.delete(k)
      }
    }
  }

  private putCached(entry: CachedDekEntry): void {
    const k = this.cacheKey(entry.tenantScope, entry.tenantId, entry.keyEpoch)
    if (this.cache.has(k)) {
      this.deleteAndZeroize(k)
    }
    this.sweepExpired(this.nowMs())
    while (this.cache.size >= this.maxEntries) {
      const lruKey = this.cache.keys().next().value
      if (lruKey === undefined) break
      this.deleteAndZeroize(lruKey)
    }
    this.cache.set(k, entry)
  }

  private getCached(scope: VaultTenantScope, tenantId: string, keyEpoch: number): CachedDekEntry | null {
    const k = this.cacheKey(scope, tenantId, keyEpoch)
    const entry = this.cache.get(k)
    if (!entry) return null
    if (entry.expiresAtMs <= this.nowMs()) {
      this.deleteAndZeroize(k)
      return null
    }
    // Refresh LRU order (Map preserves insertion order)
    this.cache.delete(k)
    this.cache.set(k, entry)
    return entry
  }

  /** Number of live DEKs currently cached in RAM. */
  get cacheSize(): number {
    this.sweepExpired(this.nowMs())
    return this.cache.size
  }

  /** Immediately evicts and zeroizes all cached DEKs for `(tenantScope, tenantId)`. */
  evictTenant(tenantScope: VaultTenantScope, tenantId: string): number {
    this.activeEpochCache.delete(this.tenantKey(tenantScope, tenantId))
    if (tenantScope === "team") {
      this.teamCmkCache.delete(tenantId)
    }
    let evicted = 0
    for (const [k, entry] of this.cache) {
      if (entry.tenantScope === tenantScope && entry.tenantId === tenantId) {
        entry.dek.fill(0)
        this.cache.delete(k)
        evicted += 1
      }
    }
    return evicted
  }

  /** Immediately evicts and zeroizes every cached DEK in RAM. */
  evictAll(): number {
    this.activeEpochCache.clear()
    this.teamCmkCache.clear()
    let evicted = 0
    for (const [k, entry] of this.cache) {
      entry.dek.fill(0)
      this.cache.delete(k)
      evicted += 1
    }
    return evicted
  }

  /** Resolves the team CMEK config using the TTL-bounded RAM cache (evicted on `evictTenant`). */
  async getCachedTeamCmk(teamId: string): Promise<CmkConfigurationRecord | null> {
    const now = this.nowMs()
    const cached = this.teamCmkCache.get(teamId)
    if (cached && cached.expiresAtMs > now) {
      return cached.cmk
    }
    const cmk = await this.store.getTeamCmk(teamId)
    this.teamCmkCache.set(teamId, { cmk, expiresAtMs: this.nowMs() + this.ttlMs })
    return cmk
  }

  private async resolveKeyResourceForTenant(
    tenantScope: VaultTenantScope,
    tenantId: string
  ): Promise<{ readonly keyResource: string; readonly cmkConfigId?: string | undefined }> {
    if (tenantScope === "team") {
      const cmk = await this.getCachedTeamCmk(tenantId)
      if (cmk && cmk.status !== "revoked") {
        return { keyResource: cmk.kmsKeyResource, cmkConfigId: cmk.cmkKeyId }
      }
    }
    return { keyResource: this.defaultKeyResource }
  }

  private async handleCmekError(
    tenantScope: VaultTenantScope,
    tenantId: string,
    err: unknown
  ): Promise<never> {
    if (err instanceof CmekUnavailableError) {
      this.evictTenant(tenantScope, tenantId)
      if (tenantScope === "team") {
        await this.store.updateTeamCmkStatus(tenantId, "key_unavailable")
      }
      throw err
    }
    throw err
  }

  private async provisionDekEpoch(params: {
    readonly tenantScope: VaultTenantScope
    readonly tenantId: string
    readonly keyEpoch: number
    readonly keyResource: string
    readonly cmkConfigId?: string | undefined
  }): Promise<ResolvedTenantDek> {
    const rawDek = randomBytes(VAULT_V2_KEY_BYTES)
    let wrapped: KmsWrapResult
    try {
      wrapped = await this.kmsProvider.wrapDek(params.keyResource, rawDek)
    } catch (err) {
      rawDek.fill(0)
      return await this.handleCmekError(params.tenantScope, params.tenantId, err)
    }
    const now = this.nowMs()
    const record: TenantEncryptionKeyRecord = {
      tenantScope: params.tenantScope,
      tenantId: params.tenantId,
      keyEpoch: params.keyEpoch,
      kmsProvider: this.kmsProvider.providerKind,
      kmsKeyResource: params.keyResource,
      kmsKeyVersion: wrapped.kmsKeyVersion,
      wrappedDekB64: wrapped.wrappedDekB64,
      ...(params.cmkConfigId ? { cmkConfigId: params.cmkConfigId } : {}),
      status: "active",
      writeCountEstimate: 0,
      createdMs: now
    }
    await this.store.saveKey(record)
    this.putCached({
      tenantScope: params.tenantScope,
      tenantId: params.tenantId,
      keyEpoch: params.keyEpoch,
      kmsKeyResource: params.keyResource,
      kmsKeyVersion: wrapped.kmsKeyVersion,
      hkdfSaltKeyVersion: wrapped.kmsKeyVersion,
      cmkConfigId: params.cmkConfigId,
      dek: rawDek,
      expiresAtMs: now + this.ttlMs,
      writeCountEstimate: 0,
      unflushedWrites: 0
    })
    this.activeEpochCache.set(this.tenantKey(params.tenantScope, params.tenantId), {
      keyEpoch: params.keyEpoch,
      expiresAtMs: now + this.ttlMs
    })
    return {
      dek: rawDek,
      keyEpoch: record.keyEpoch,
      kmsKeyVersion: record.kmsKeyVersion,
      hkdfSaltKeyVersion: record.kmsKeyVersion,
      kmsKeyResource: record.kmsKeyResource,
      cmkConfigId: record.cmkConfigId,
      writeCountEstimate: record.writeCountEstimate
    }
  }

  /**
   * Resolves (or lazily provisions) the active DEK for `(tenantScope, tenantId)`.
   * Returns a borrowed RAM Buffer reference that is zeroized automatically on eviction/expiry.
   */
  async getActiveDek(tenantScope: VaultTenantScope, tenantId: string): Promise<ResolvedTenantDek> {
    const tk = this.tenantKey(tenantScope, tenantId)
    const now = this.nowMs()
    const activePtr = this.activeEpochCache.get(tk)
    if (activePtr && activePtr.expiresAtMs > now) {
      const hit = this.getCached(tenantScope, tenantId, activePtr.keyEpoch)
      if (hit) {
        return {
          dek: hit.dek,
          keyEpoch: hit.keyEpoch,
          kmsKeyVersion: hit.kmsKeyVersion,
          hkdfSaltKeyVersion: hit.hkdfSaltKeyVersion,
          kmsKeyResource: hit.kmsKeyResource,
          cmkConfigId: hit.cmkConfigId,
          writeCountEstimate: hit.writeCountEstimate
        }
      }
    }
    const existing = await this.store.getActiveKey(tenantScope, tenantId)
    if (!existing) {
      const target = await this.resolveKeyResourceForTenant(tenantScope, tenantId)
      return await this.provisionDekEpoch({
        tenantScope,
        tenantId,
        keyEpoch: 1,
        keyResource: target.keyResource,
        cmkConfigId: target.cmkConfigId
      })
    }
    const resolved = await this.resolveRecordDek(existing)
    this.activeEpochCache.set(tk, {
      keyEpoch: existing.keyEpoch,
      expiresAtMs: this.nowMs() + this.ttlMs
    })
    return resolved
  }

  /**
   * Resolves the DEK for a specific historical or active `keyEpoch` (used during decrypt).
   */
  async getDekForEpoch(
    tenantScope: VaultTenantScope,
    tenantId: string,
    keyEpoch: number
  ): Promise<ResolvedTenantDek> {
    const hit = this.getCached(tenantScope, tenantId, keyEpoch)
    if (hit) {
      return {
        dek: hit.dek,
        keyEpoch: hit.keyEpoch,
        kmsKeyVersion: hit.kmsKeyVersion,
        hkdfSaltKeyVersion: hit.hkdfSaltKeyVersion,
        kmsKeyResource: hit.kmsKeyResource,
        cmkConfigId: hit.cmkConfigId,
        writeCountEstimate: hit.writeCountEstimate
      }
    }
    const record = await this.store.getKeyByEpoch(tenantScope, tenantId, keyEpoch)
    if (!record) {
      throw new VaultCryptoError(
        "decrypt_failed",
        `No tenant encryption key found for ${tenantScope}/${tenantId} epoch ${keyEpoch}.`
      )
    }
    if (record.status === "revoked") {
      throw new CmekUnavailableError(
        record.kmsKeyResource,
        `Tenant encryption key epoch ${keyEpoch} has been revoked.`
      )
    }
    return await this.resolveRecordDek(record)
  }

  private async resolveRecordDek(record: TenantEncryptionKeyRecord): Promise<ResolvedTenantDek> {
    const saltVersion = record.hkdfSaltKeyVersion ?? record.kmsKeyVersion
    const hit = this.getCached(record.tenantScope, record.tenantId, record.keyEpoch)
    if (hit) {
      return {
        dek: hit.dek,
        keyEpoch: hit.keyEpoch,
        kmsKeyVersion: hit.kmsKeyVersion,
        hkdfSaltKeyVersion: hit.hkdfSaltKeyVersion,
        kmsKeyResource: hit.kmsKeyResource,
        cmkConfigId: hit.cmkConfigId,
        writeCountEstimate: hit.writeCountEstimate
      }
    }
    let unwrapped: Buffer
    try {
      unwrapped = await this.kmsProvider.unwrapDek(record.kmsKeyResource, record.wrappedDekB64)
    } catch (err) {
      return await this.handleCmekError(record.tenantScope, record.tenantId, err)
    }
    if (record.tenantScope === "team" && record.cmkConfigId) {
      await this.store.updateTeamCmkStatus(record.tenantId, "active", this.nowMs())
    }
    const now = this.nowMs()
    this.putCached({
      tenantScope: record.tenantScope,
      tenantId: record.tenantId,
      keyEpoch: record.keyEpoch,
      kmsKeyResource: record.kmsKeyResource,
      kmsKeyVersion: record.kmsKeyVersion,
      hkdfSaltKeyVersion: saltVersion,
      cmkConfigId: record.cmkConfigId,
      dek: unwrapped,
      expiresAtMs: now + this.ttlMs,
      writeCountEstimate: record.writeCountEstimate,
      unflushedWrites: 0
    })
    return {
      dek: unwrapped,
      keyEpoch: record.keyEpoch,
      kmsKeyVersion: record.kmsKeyVersion,
      hkdfSaltKeyVersion: saltVersion,
      kmsKeyResource: record.kmsKeyResource,
      cmkConfigId: record.cmkConfigId,
      writeCountEstimate: record.writeCountEstimate
    }
  }

  /**
   * Rotates a tenant's DEK to `keyEpoch + 1` (`status: "active"`), marking the prior
   * active epoch as `"decrypt_only"`.
   */
  async rotateTenantDek(
    tenantScope: VaultTenantScope,
    tenantId: string,
    override?: { readonly keyResource?: string | undefined; readonly cmkConfigId?: string | undefined }
  ): Promise<TenantEncryptionKeyRecord> {
    const existingList = await this.store.listKeys(tenantScope, tenantId)
    const now = this.nowMs()
    let maxEpoch = 0
    for (const rec of existingList) {
      if (rec.keyEpoch > maxEpoch) maxEpoch = rec.keyEpoch
      if (rec.status === "active") {
        await this.store.saveKey({
          ...rec,
          status: "decrypt_only",
          rotatedAtMs: now
        })
      }
    }
    const target =
      override?.keyResource !== undefined
        ? { keyResource: override.keyResource, cmkConfigId: override.cmkConfigId }
        : await this.resolveKeyResourceForTenant(tenantScope, tenantId)
    const nextEpoch = maxEpoch + 1
    await this.provisionDekEpoch({
      tenantScope,
      tenantId,
      keyEpoch: nextEpoch,
      keyResource: target.keyResource,
      cmkConfigId: target.cmkConfigId
    })
    const created = await this.store.getKeyByEpoch(tenantScope, tenantId, nextEpoch)
    if (!created) {
      throw new VaultCryptoError("kms_unconfigured", "Failed to persist rotated tenant DEK.", 503)
    }
    return created
  }

  /**
   * Re-wraps an existing `wrappedDekB64` under the latest KMS KEK version without touching
   * any encrypted user data rows.
   */
  async rekeyWrappedDek(
    tenantScope: VaultTenantScope,
    tenantId: string,
    keyEpoch: number
  ): Promise<TenantEncryptionKeyRecord> {
    const record = await this.store.getKeyByEpoch(tenantScope, tenantId, keyEpoch)
    if (!record) {
      throw new VaultCryptoError(
        "decrypt_failed",
        `Tenant key ${tenantScope}/${tenantId} epoch ${keyEpoch} not found for rekey.`
      )
    }
    let rawDek: Buffer | null = null
    try {
      rawDek = await this.kmsProvider.unwrapDek(record.kmsKeyResource, record.wrappedDekB64)
      const rewrapped = await this.kmsProvider.wrapDek(record.kmsKeyResource, rawDek)
      const updated: TenantEncryptionKeyRecord = {
        ...record,
        wrappedDekB64: rewrapped.wrappedDekB64,
        kmsKeyVersion: rewrapped.kmsKeyVersion,
        hkdfSaltKeyVersion: record.hkdfSaltKeyVersion ?? record.kmsKeyVersion
      }
      await this.store.saveKey(updated)
      // Evict old cached version metadata so future lookups see the updated kmsKeyVersion
      this.deleteAndZeroize(this.cacheKey(tenantScope, tenantId, keyEpoch))
      return updated
    } catch (err) {
      return await this.handleCmekError(tenantScope, tenantId, err)
    } finally {
      if (rawDek) rawDek.fill(0)
    }
  }

  /**
   * Verifies a customer CMEK via KMS round-trip probe, registers `cmkConfigurations`,
   * evicts old RAM DEKs, and provisions a new CMEK-wrapped tenant DEK epoch.
   */
  async registerTeamCmk(params: {
    readonly teamId: string
    readonly kmsKeyResource: string
    readonly kmsProvider?: "gcp_kms" | "aws_kms" | undefined
    readonly serviceAccountEmail?: string | undefined
    readonly cmkKeyId?: string | undefined
  }): Promise<{
    readonly cmkConfig: CmkConfigurationRecord
    readonly keyRecord: TenantEncryptionKeyRecord
    readonly kmsKeyVersion: string
  }> {
    const cleanResource = assertKeyResource(params.kmsKeyResource)
    const verified = await this.kmsProvider.verifyKeyAccess(cleanResource)
    const now = this.nowMs()
    const cmkKeyId = (params.cmkKeyId ?? `cmk_${randomBytes(8).toString("hex")}`).trim()
    const cmkConfig: CmkConfigurationRecord = {
      teamId: params.teamId,
      cmkKeyId,
      kmsProvider: params.kmsProvider ?? "gcp_kms",
      kmsKeyResource: cleanResource,
      serviceAccountEmail: (params.serviceAccountEmail ?? "openagents-cmek@system.local").trim(),
      status: "active",
      lastVerifiedMs: now,
      createdMs: now
    }
    await this.store.saveTeamCmk(cmkConfig)
    this.evictTenant("team", params.teamId)
    const keyRecord = await this.rotateTenantDek("team", params.teamId, {
      keyResource: cleanResource,
      cmkConfigId: cmkKeyId
    })
    return {
      cmkConfig,
      keyRecord,
      kmsKeyVersion: verified.kmsKeyVersion
    }
  }

  private async bumpWriteCount(
    tenantScope: VaultTenantScope,
    tenantId: string,
    keyEpoch: number
  ): Promise<void> {
    const cached = this.cache.get(this.cacheKey(tenantScope, tenantId, keyEpoch))
    if (cached) {
      cached.writeCountEstimate += 1
      cached.unflushedWrites += 1
      if (
        cached.unflushedWrites < this.writeCountFlushInterval &&
        cached.writeCountEstimate < VAULT_V2_MAX_WRITES_PER_DEK
      ) {
        return
      }
      const delta = cached.unflushedWrites
      cached.unflushedWrites = 0
      const rec = await this.store.getKeyByEpoch(tenantScope, tenantId, keyEpoch)
      if (rec) {
        const nextCount = Math.max(rec.writeCountEstimate + delta, cached.writeCountEstimate)
        cached.writeCountEstimate = nextCount
        await this.store.saveKey({ ...rec, writeCountEstimate: nextCount })
      }
      return
    }
    const rec = await this.store.getKeyByEpoch(tenantScope, tenantId, keyEpoch)
    if (rec) {
      await this.store.saveKey({ ...rec, writeCountEstimate: rec.writeCountEstimate + 1 })
    }
  }

  /** High-level helper: encrypts a UTF-8 string under the tenant's active DEK and increments writeCountEstimate. */
  async encryptString(params: {
    readonly tableName: string
    readonly tenantScope: VaultTenantScope
    readonly tenantId: string
    readonly recordId: string
    readonly plaintext: string
    readonly subPurpose?: string | undefined
  }): Promise<{ readonly envelope: string; readonly keyEpoch: number; readonly cmkConfigId?: string | undefined }> {
    let active = await this.getActiveDek(params.tenantScope, params.tenantId)
    if (active.writeCountEstimate >= VAULT_V2_MAX_WRITES_PER_DEK) {
      await this.rotateTenantDek(params.tenantScope, params.tenantId)
      active = await this.getActiveDek(params.tenantScope, params.tenantId)
    }
    const envelope = encryptVaultV2String({
      key: { dek: active.dek, keyEpoch: active.keyEpoch, kmsKeyVersion: active.hkdfSaltKeyVersion },
      aad: {
        tableName: params.tableName,
        tenantScope: params.tenantScope,
        tenantId: params.tenantId,
        recordId: params.recordId,
        keyEpoch: active.keyEpoch
      },
      plaintext: params.plaintext,
      subPurpose: params.subPurpose
    })
    await this.bumpWriteCount(params.tenantScope, params.tenantId, active.keyEpoch)
    return { envelope, keyEpoch: active.keyEpoch, cmkConfigId: active.cmkConfigId }
  }

  /** High-level helper: encrypts raw bytes under the tenant's active DEK. */
  async encryptBytes(params: {
    readonly tableName: string
    readonly tenantScope: VaultTenantScope
    readonly tenantId: string
    readonly recordId: string
    readonly plaintext: Uint8Array
    readonly subPurpose?: string | undefined
  }): Promise<{ readonly envelope: string; readonly keyEpoch: number; readonly cmkConfigId?: string | undefined }> {
    let active = await this.getActiveDek(params.tenantScope, params.tenantId)
    if (active.writeCountEstimate >= VAULT_V2_MAX_WRITES_PER_DEK) {
      await this.rotateTenantDek(params.tenantScope, params.tenantId)
      active = await this.getActiveDek(params.tenantScope, params.tenantId)
    }
    const envelope = encryptVaultV2Bytes({
      key: { dek: active.dek, keyEpoch: active.keyEpoch, kmsKeyVersion: active.hkdfSaltKeyVersion },
      aad: {
        tableName: params.tableName,
        tenantScope: params.tenantScope,
        tenantId: params.tenantId,
        recordId: params.recordId,
        keyEpoch: active.keyEpoch
      },
      plaintext: params.plaintext,
      subPurpose: params.subPurpose
    })
    await this.bumpWriteCount(params.tenantScope, params.tenantId, active.keyEpoch)
    return { envelope, keyEpoch: active.keyEpoch, cmkConfigId: active.cmkConfigId }
  }

  /** High-level helper: decrypts a `VaultCryptoV2` string envelope using the envelope's embedded `keyEpoch`. */
  async decryptString(params: {
    readonly tableName: string
    readonly tenantScope: VaultTenantScope
    readonly tenantId: string
    readonly recordId: string
    readonly envelope: string
    readonly subPurpose?: string | undefined
  }): Promise<string> {
    const parsed = parseVaultCryptoV2Envelope(params.envelope)
    const dekInfo = await this.getDekForEpoch(params.tenantScope, params.tenantId, parsed.keyEpoch)
    return decryptVaultV2String({
      key: { dek: dekInfo.dek, keyEpoch: dekInfo.keyEpoch, kmsKeyVersion: dekInfo.hkdfSaltKeyVersion },
      aad: {
        tableName: params.tableName,
        tenantScope: params.tenantScope,
        tenantId: params.tenantId,
        recordId: params.recordId,
        keyEpoch: parsed.keyEpoch
      },
      envelope: params.envelope,
      subPurpose: params.subPurpose
    })
  }

  /** High-level helper: decrypts a `VaultCryptoV2` bytes envelope using the envelope's embedded `keyEpoch`. */
  async decryptBytes(params: {
    readonly tableName: string
    readonly tenantScope: VaultTenantScope
    readonly tenantId: string
    readonly recordId: string
    readonly envelope: string
    readonly subPurpose?: string | undefined
  }): Promise<Buffer> {
    const parsed = parseVaultCryptoV2Envelope(params.envelope)
    const dekInfo = await this.getDekForEpoch(params.tenantScope, params.tenantId, parsed.keyEpoch)
    return decryptVaultV2Bytes({
      key: { dek: dekInfo.dek, keyEpoch: dekInfo.keyEpoch, kmsKeyVersion: dekInfo.hkdfSaltKeyVersion },
      aad: {
        tableName: params.tableName,
        tenantScope: params.tenantScope,
        tenantId: params.tenantId,
        recordId: params.recordId,
        keyEpoch: parsed.keyEpoch
      },
      envelope: params.envelope,
      subPurpose: params.subPurpose
    })
  }
}
