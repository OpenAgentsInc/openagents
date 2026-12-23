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
  decodeMirrorBase64Url,
  deriveKekFromPasskeyPrf,
  encodeMirrorBase64Url,
  unwrapMirrorKeyWithKek,
  wrapMirrorKeyWithKek,
  type CloudMirrorKeyRingWire
} from "@openagentsinc/shared/cloud-mirror.ts"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

export const ACCOUNT_PRF_FALLBACK_CREDENTIAL_ID = "account-hkdf-v1" as const

export const StoredCloudSyncConfigSchema = Schema.Struct({
  version: Schema.Literal(1),
  enabled: Schema.Boolean,
  originHostId: Schema.String,
  hostName: Schema.String,
  accountId: Schema.optional(Schema.String),
  origin: Schema.optional(Schema.String),
  keyEpoch: Schema.Number,
  mirrorKeyBase64Url: Schema.String,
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

export function deriveAccountFallbackPrfBytes(
  accountId: string,
  prfSalt: Uint8Array
): Uint8Array {
  const hmac = crypto.createHmac("sha256", Buffer.from(`oa-mode2-prf:${accountId.trim()}`, "utf8"))
  hmac.update(Buffer.from(prfSalt))
  return new Uint8Array(hmac.digest())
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
  readonly fetchImpl?: typeof fetch | undefined
}): Promise<{
  readonly keyEpoch: number
  readonly mirrorKey32: Uint8Array
  readonly prfSaltBase64Url: string
  readonly credentialId: string
}> {
  const fetchFn = options.fetchImpl ?? globalThis.fetch
  const baseUrl = options.origin.trim().replace(/\/+$/, "")

  // 1. Check if the account already has an active wrapped key-ring on OpenAgents Cloud.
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
      const ring = json.keyRing
      if (
        ring &&
        (!ring.credentialId || ring.credentialId === ACCOUNT_PRF_FALLBACK_CREDENTIAL_ID)
      ) {
        const saltBytes = decodeMirrorBase64Url(ring.prfSaltBase64Url)
        const prfBytes = deriveAccountFallbackPrfBytes(options.accountId, saltBytes)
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
          prfSaltBase64Url: ring.prfSaltBase64Url,
          credentialId: ring.credentialId ?? ACCOUNT_PRF_FALLBACK_CREDENTIAL_ID
        }
      }
    }
  } catch {
    // Proceed to local or newly minted key-ring provisioning
  }

  // 2. Reuse local mirror key if valid, otherwise mint a fresh 256-bit OA3E v3 mirror key.
  let mirrorKey32: Uint8Array | undefined
  if (options.existing?.mirrorKeyBase64Url) {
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
  const keyEpoch = Math.max(1, options.existing?.keyEpoch ?? 1)
  const saltBytes = new Uint8Array(crypto.randomBytes(32))
  const prfSaltBase64Url = encodeMirrorBase64Url(saltBytes)
  const prfBytes = deriveAccountFallbackPrfBytes(options.accountId, saltBytes)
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
      credentialId: ACCOUNT_PRF_FALLBACK_CREDENTIAL_ID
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
    prfSaltBase64Url,
    credentialId: ACCOUNT_PRF_FALLBACK_CREDENTIAL_ID
  }
}
