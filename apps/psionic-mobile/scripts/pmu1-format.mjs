import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const _protoSpecPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../protocols/proto/mobile/pmu1-manifest-v1.json"
)
export const PMU1_SCHEMA_ID = JSON.parse(fs.readFileSync(_protoSpecPath, "utf8")).contracts[0].id
export const PMU1_FORMAT = "PMU1"
export const PMU1_SIGNING_PREFIX = "pmu1-manifest-v1"

// Pinned OpenAgents release Ed25519 public key (OPENAGENTS_RELEASE_SIGNING_PUBLIC_JWK_X)
export const PINNED_RELEASE_PUBKEY_JWK_X = "P9steasTKRx6gr9QQlbah4kXm17aAh2wLHLAL-Txwak"

export const FORBIDDEN_OTA_EXTENSIONS = [".wasm", ".dylib", ".so", ".dex", ".jar"]

export function hasForbiddenOtaExtension(relPath) {
  const normalized = String(relPath ?? "")
    .trim()
    .replace(/[/\\.]+$/, "")
    .toLowerCase()
  return FORBIDDEN_OTA_EXTENSIONS.some((ext) => normalized.endsWith(ext))
}

/**
 * Deterministically computes `runtimeFingerprint` over `mobile-bridge-rpc-v1.json`
 * concatenated with all sorted `.coax` sources in `runtime/local/mobile/`.
 */
export function computeMobileRuntimeFingerprint(repoRoot) {
  const protoPath = path.join(repoRoot, "protocols/proto/mobile/mobile-bridge-rpc-v1.json")
  const coaxDir = path.join(repoRoot, "runtime/local/mobile")
  const parts = [fs.readFileSync(protoPath, "utf8").replace(/\r\n/g, "\n").trimEnd()]

  const coaxFiles = fs
    .readdirSync(coaxDir)
    .filter((f) => f.endsWith(".coax"))
    .sort()
  for (const name of coaxFiles) {
    const content = fs
      .readFileSync(path.join(coaxDir, name), "utf8")
      .replace(/\r\n/g, "\n")
      .trimEnd()
    parts.push(`--${name}--\n${content}`)
  }

  return crypto.createHash("sha256").update(parts.join("\n"), "utf8").digest("hex")
}

/**
 * Builds the canonical newline-delimited UTF-8 payload signed by Ed25519 in `PMU1` manifests.
 */
export function buildPmu1CanonicalPayload({
  format = PMU1_FORMAT,
  generation,
  runtimeFingerprint,
  totalBytes,
  files
}) {
  const sortedPaths = Object.keys(files).sort()
  const lines = [
    PMU1_SIGNING_PREFIX,
    String(format),
    String(generation),
    String(runtimeFingerprint),
    String(totalBytes)
  ]
  for (const relPath of sortedPaths) {
    const entry = files[relPath]
    lines.push(
      `${relPath}:${entry.sha256}:${entry.bytes}:${entry.zstdSha256}:${entry.zstdBytes}`
    )
  }
  return lines.join("\n")
}

export function signPmu1CanonicalPayload({ canonicalPayload, privateJwkD, publicJwkX }) {
  const privKey = crypto.createPrivateKey({
    key: {
      kty: "OKP",
      crv: "Ed25519",
      d: privateJwkD,
      x: publicJwkX
    },
    format: "jwk"
  })
  const sig = crypto.sign(null, Buffer.from(canonicalPayload, "utf8"), privKey)
  return sig.toString("base64url")
}

export function verifyPmu1CanonicalPayload({ canonicalPayload, signatureBase64Url, publicJwkX }) {
  const pubKey = crypto.createPublicKey({
    key: {
      kty: "OKP",
      crv: "Ed25519",
      x: publicJwkX
    },
    format: "jwk"
  })
  const sig = Buffer.from(signatureBase64Url, "base64url")
  if (sig.length !== 64) return false
  return crypto.verify(null, Buffer.from(canonicalPayload, "utf8"), pubKey, sig)
}
