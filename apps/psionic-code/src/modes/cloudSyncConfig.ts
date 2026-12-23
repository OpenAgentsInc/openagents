/**
 * Opt-in Mode-2 `psi cloud sync` configuration (`0600` `~/.openagents/psionic-code/cloud-sync.json`)
 * and `OA3E v3` key-ring provisioning (`#15046`).
 *
 * Cloud-only module: imported exclusively by `cloudCli.ts` and `cloud.live.ts`.
 * Default state when `cloud-sync.json` is absent: `enabled = false` (Mode-1 zero-cloud isolation).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  CLIENT_VAULT_SECRET_CREDENTIAL_ID,
  decodeMirrorBase64Url,
  deriveKekFromPasskeyPrf,
  derivePrfOutputFromClientVaultSecret,
  encodeMirrorBase64Url,
  formatClientSyncRecoveryCode,
  parseClientSyncRecoveryCode,
  unwrapMirrorKeyWithKek,
  wrapMirrorKeyWithKek,
  type CloudMirrorKeyRingWire
} from "@openagentsinc/shared/cloud-mirror.ts"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

export {
  CLIENT_VAULT_SECRET_CREDENTIAL_ID,
  formatClientSyncRecoveryCode,
  parseClientSyncRecoveryCode
}

export const StoredCloudSyncConfigSchema = Schema.Struct({
  version: Schema.Literal(1),
  enabled: Schema.Boolean,
  originHostId: Schema.String,
  hostName: Schema.String,
  accountId: Schema.optional(Schema.String),
  origin: Schema.optional(Schema.String),
  keyEpoch: Schema.Number,
  mirrorKeyBase64Url: Schema.String,
  clientSyncSecretBase64Url: Schema.optional(Schema.String),
  prfSaltBase64Url: Schema.optional(Schema.String),
  credentialId: Schema.optional(Schema.String),
  updatedAt: Schema.String
})
export type StoredCloudSyncConfig = typeof StoredCloudSyncConfigSchema.Type

const StoredCloudSyncJsonSchema = Schema.fromJsonString(StoredCloudSyncConfigSchema)

export function resolveCloudSyncConfigPath(homeDir: string = os.homedir()): string {
  const envDir = process.env["PSIONIC_CONFIG_DIR"]?.trim()
  const baseDir =
    envDir && envDir.length > 0 ? path.resolve(envDir) : path.join(homeDir, ".openagents", "psionic-code")
  return path.join(baseDir, "cloud-sync.json")
}

export function readStoredCloudSyncConfig(
  homeDir: string = os.homedir()
): StoredCloudSyncConfig | undefined {
  const filePath = resolveCloudSyncConfigPath(homeDir)
  if (!fs.existsSync(filePath)) return undefined
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    const decoded = Schema.decodeUnknownOption(StoredCloudSyncJsonSchema)(raw)
    return Option.isSome(decoded) ? decoded.value : undefined
  } catch {
    return undefined
  }
}

export function writeStoredCloudSyncConfig(
  config: StoredCloudSyncConfig,
  homeDir: string = os.homedir()
): string {
  const filePath = resolveCloudSyncConfigPath(homeDir)
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`
  fs.writeFileSync(tmpPath, `${JSON.stringify(config, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600
  })
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(tmpPath, 0o600)
    } catch {
      // Ignore on filesystems without chmod
    }
  }
  fs.renameSync(tmpPath, filePath)
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(filePath, 0o600)
    } catch {
      // Ignore on filesystems without chmod
    }
  }
  return filePath
}

export async function deriveClientVaultPrfBytes(
  clientSecret32: Uint8Array,
  prfSalt: Uint8Array
): Promise<Uint8Array> {
  return derivePrfOutputFromClientVaultSecret(clientSecret32, prfSalt)
}

export function ensureStableOriginHostId(
  existing: StoredCloudSyncConfig | undefined,
  homeDir: string = os.homedir()
): string {
  if (existing?.originHostId && existing.originHostId.trim().length > 0) {
    return existing.originHostId.trim()
  }
  const serviceFile = path.join(homeDir, ".openagents", "psionic-code", "service.json")
  try {
    if (fs.existsSync(serviceFile)) {
      const parsed = JSON.parse(fs.readFileSync(serviceFile, "utf8")) as { readonly id?: unknown }
      if (typeof parsed.id === "string" && parsed.id.trim().length > 0) {
        return parsed.id.trim()
      }
    }
  } catch {
    // Fall back to deterministic random srv_* id
  }
  return `srv_${crypto.randomBytes(8).toString("hex")}`
}

export async function provisionOrLoadCloudMirrorKey(options: {
  readonly accountId: string
  readonly origin: string
  readonly accessToken: string
  readonly existing?: StoredCloudSyncConfig | undefined
  readonly importedSyncKey?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Promise<{
  readonly keyEpoch: number
  readonly mirrorKey32: Uint8Array
  readonly clientSecret32: Uint8Array
  readonly prfSaltBase64Url: string
  readonly credentialId: string
}> {
  const fetchFn = options.fetchImpl ?? globalThis.fetch
  const baseUrl = options.origin.trim().replace(/\/+$/, "")

  let clientSecret32: Uint8Array | undefined
  let importedMirrorKey32: Uint8Array | undefined
  let importedEpoch: number | undefined

  if (options.importedSyncKey && options.importedSyncKey.trim().length > 0) {
    const parsedImport = parseClientSyncRecoveryCode(options.importedSyncKey)
    if (!parsedImport) {
      throw new Error("Invalid --sync-key recovery code or psioniccode://sync-key URI.")
    }
    clientSecret32 = parsedImport.clientSecret32
    importedMirrorKey32 = parsedImport.mirrorKey32
    importedEpoch = parsedImport.keyEpoch
  }

  if (!clientSecret32 && options.existing?.clientSyncSecretBase64Url) {
    try {
      const decoded = decodeMirrorBase64Url(options.existing.clientSyncSecretBase64Url)
      if (decoded.byteLength === 32) {
        clientSecret32 = decoded
      }
    } catch {
      clientSecret32 = undefined
    }
  }

  if (!clientSecret32) {
    clientSecret32 = new Uint8Array(crypto.randomBytes(32))
  }

  // 1. Check if the account already has an active wrapped key-ring on OpenAgents Cloud,
  //    and try unwrapping it with our zero-knowledge client-only 256-bit secret.
  let ring: CloudMirrorKeyRingWire | null = null
  try {
    const getRes = await fetchFn(`${baseUrl}/api/v1/cloud-mirror/key-ring`, {
      method: "GET",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${options.accessToken}`
      }
    })
    if (getRes.ok) {
      const json = (await getRes.json()) as {
        readonly ok?: boolean
        readonly keyRing?: CloudMirrorKeyRingWire | null
      }
      ring = json.keyRing ?? null
      if (ring) {
        const saltBytes = decodeMirrorBase64Url(ring.prfSaltBase64Url)
        const prfBytes = await deriveClientVaultPrfBytes(clientSecret32, saltBytes)
        const kek32 = await deriveKekFromPasskeyPrf(prfBytes, saltBytes)
        const unwrapped = await unwrapMirrorKeyWithKek({
          wrappedKeyBase64Url: ring.wrappedKeyBase64Url,
          ivBase64Url: ring.ivBase64Url,
          kek32,
          accountId: options.accountId
        })
        return {
          keyEpoch: ring.keyEpoch,
          mirrorKey32: unwrapped,
          clientSecret32,
          prfSaltBase64Url: ring.prfSaltBase64Url,
          credentialId: ring.credentialId ?? CLIENT_VAULT_SECRET_CREDENTIAL_ID
        }
      }
    }
  } catch {
    // Existing ring either absent or wrapped under a different device passkey/secret; rotate monotonically below.
  }

  // 2. Reuse imported/local mirror key if valid (when no conflicting ring exists), else mint a fresh 256-bit OA3E v3 mirror key.
  let mirrorKey32: Uint8Array | undefined = importedMirrorKey32
  if (!mirrorKey32 && !ring && options.existing?.mirrorKeyBase64Url) {
    try {
      const candidate = decodeMirrorBase64Url(options.existing.mirrorKeyBase64Url)
      if (candidate.byteLength === 32) mirrorKey32 = candidate
    } catch {
      mirrorKey32 = undefined
    }
  }
  if (!mirrorKey32) {
    mirrorKey32 = new Uint8Array(crypto.randomBytes(32))
  }
  const keyEpoch = Math.max(
    1,
    importedEpoch ?? 0,
    (options.existing?.keyEpoch ?? 0) + 1,
    (ring?.keyEpoch ?? 0) + 1
  )
  const saltBytes = new Uint8Array(crypto.randomBytes(32))
  const prfSaltBase64Url = encodeMirrorBase64Url(saltBytes)
  const prfBytes = await deriveClientVaultPrfBytes(clientSecret32, saltBytes)
  const kek32 = await deriveKekFromPasskeyPrf(prfBytes, saltBytes)
  const wrapped = await wrapMirrorKeyWithKek({
    mirrorKey32,
    kek32,
    accountId: options.accountId
  })

  const putRes = await fetchFn(`${baseUrl}/api/v1/cloud-mirror/key-ring`, {
    method: "PUT",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${options.accessToken}`
    },
    body: JSON.stringify({
      keyEpoch,
      wrappedKeyBase64Url: wrapped.wrappedKeyBase64Url,
      ivBase64Url: wrapped.ivBase64Url,
      prfSaltBase64Url,
      credentialId: CLIENT_VAULT_SECRET_CREDENTIAL_ID
    })
  })
  if (!putRes.ok) {
    const errText = await putRes.text().catch(() => "")
    throw new Error(
      `Failed to publish Mode-2 OA3E v3 mirror key-ring (HTTP ${putRes.status})${errText ? `: ${errText.slice(0, 200)}` : ""}`
    )
  }

  return {
    keyEpoch,
    mirrorKey32,
    clientSecret32,
    prfSaltBase64Url,
    credentialId: CLIENT_VAULT_SECRET_CREDENTIAL_ID
  }
}
