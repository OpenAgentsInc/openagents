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

export const FORBIDDEN_OTA_EXTENSIONS = [
  ".wasm",
  ".dylib",
  ".so",
  ".dex",
  ".jar",
  ".framework",
  ".xcframework",
  ".appex",
  ".apk",
  ".metallib"
]

export const ADMITTED_OTA_EXTENSIONS = [
  ".js",
  ".mjs",
  ".css",
  ".html",
  ".json",
  ".wgsl",
  ".coaxscene",
  ".woff2",
  ".png",
  ".svg",
  ".webp",
  ".ico",
  ".txt",
  ".map",
  ".ttf",
  ".otf"
]

export function hasForbiddenOtaExtension(relPath) {
  const normalized = String(relPath ?? "")
    .trim()
    .replace(/[/\\.]+$/, "")
    .toLowerCase()
  if (normalized.length === 0) return true
  const segments = normalized.split("/")
  if (
    segments.some((seg) =>
      FORBIDDEN_OTA_EXTENSIONS.some((ext) => seg.endsWith(ext) || seg.includes(`${ext}.`))
    )
  ) {
    return true
  }
  const leaf = segments[segments.length - 1] ?? ""
  return !ADMITTED_OTA_EXTENSIONS.some((ext) => leaf.endsWith(ext))
}

export function hasExecutableBinaryMagic(buf) {
  if (!buf || buf.length < 4) return false
  const b0 = buf[0]
  const b1 = buf[1]
  const b2 = buf[2]
  const b3 = buf[3]
  if (b0 === 0x00 && b1 === 0x61 && b2 === 0x73 && b3 === 0x6d) return true // \x00asm
  if (b0 === 0x7f && b1 === 0x45 && b2 === 0x4c && b3 === 0x46) return true // \x7fELF
  if (b0 === 0xfe && b1 === 0xed && b2 === 0xfa && (b3 === 0xcf || b3 === 0xce)) return true // Mach-O 32/64 BE
  if ((b0 === 0xcf || b0 === 0xce) && b1 === 0xfa && b2 === 0xed && b3 === 0xfe) return true // Mach-O 32/64 LE
  if (b0 === 0xca && b1 === 0xfe && b2 === 0xba && (b3 === 0xbe || b3 === 0xbf)) return true // Mach-O Fat 32/64 BE
  if ((b0 === 0xbe || b0 === 0xbf) && b1 === 0xba && b2 === 0xfe && b3 === 0xca) return true // Mach-O Fat 32/64 LE
  if (b0 === 0x64 && b1 === 0x65 && b2 === 0x78 && b3 === 0x0a) return true // Android DEX
  return false
}

/**
 * Deterministically computes `runtimeFingerprint` over `mobile-bridge-rpc-v1.json`
 * concatenated with all sorted `.coax` sources in `runtime/local/coalesce/` and
 * `runtime/local/mobile/`.
 */
export function computeMobileRuntimeFingerprint(repoRoot) {
  const protoPath = path.join(repoRoot, "protocols/proto/mobile/mobile-bridge-rpc-v1.json")
  const parts = [fs.readFileSync(protoPath, "utf8").replace(/\r\n/g, "\n").trimEnd()]

  for (const relDir of ["runtime/local/coalesce", "runtime/local/mobile"]) {
    const absDir = path.join(repoRoot, relDir)
    if (!fs.existsSync(absDir)) continue
    const coaxFiles = fs
      .readdirSync(absDir)
      .filter((f) => f.endsWith(".coax"))
      .sort()
    for (const name of coaxFiles) {
      const content = fs
        .readFileSync(path.join(absDir, name), "utf8")
        .replace(/\r\n/g, "\n")
        .trimEnd()
      parts.push(`--${relDir}/${name}--\n${content}`)
    }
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
