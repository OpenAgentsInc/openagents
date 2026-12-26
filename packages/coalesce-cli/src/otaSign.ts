/**
 * Deterministic `PMU1` (`oa.psionic.mobile.pmu1.v1`) Ed25519 OTA Bundle Signer & Verifier (`#15088`).
 *
 * Uses `node:crypto` Ed25519 + `node:zlib` `zstd` content-addressed compression,
 * rejects forbidden native/executable payloads (`.wasm`, `.dylib`, `.so`, `.dex`, `.jar`,
 * `Mach-O`, `ELF`, `DEX`), signs the canonical `pmu1-manifest-v1` payload, and verifies
 * the Ed25519 signature round-trip before writing `manifest.pmu1.json`.
 */
import * as crypto from "node:crypto"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import * as zlib from "node:zlib"
import {
  COALESCE_CONTROL_RPC_METHODS,
  CSHM_HEADER_BYTES,
  CSHM_MAGIC,
  CSHM_MAX_SLOT_BYTES,
  CSHM_VERSION
} from "@openagentsinc/coalesce"
import type { CliSession } from "@openagentsinc/effuse-cli"
import { PSIONIC_MOBILE_PMU1_SCHEMA_V1 } from "@openagentsinc/shared/mobile-bridge.ts"

export const PMU1_SCHEMA_ID = PSIONIC_MOBILE_PMU1_SCHEMA_V1
export const PMU1_FORMAT = "PMU1" as const
export const PMU1_SIGNING_PREFIX = "pmu1-manifest-v1" as const
export const PINNED_RELEASE_PUBKEY_JWK_X = "P9steasTKRx6gr9QQlbah4kXm17aAh2wLHLAL-Txwak" as const

// RFC 8410 ASN.1 PKCS#8 prefix for a 32-byte raw Ed25519 private seed
const ED25519_PKCS8_SEED_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex")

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
] as const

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
] as const

export function hasForbiddenOtaExtension(relPath: string): boolean {
  const normalized = relPath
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

export function hasExecutableBinaryMagic(buf: Uint8Array): boolean {
  if (buf.byteLength < 4) return false
  const b0 = buf[0]
  const b1 = buf[1]
  const b2 = buf[2]
  const b3 = buf[3]
  if (b0 === 0x00 && b1 === 0x61 && b2 === 0x73 && b3 === 0x6d) return true // \0asm
  if (b0 === 0x7f && b1 === 0x45 && b2 === 0x4c && b3 === 0x46) return true // \x7fELF
  if (b0 === 0xfe && b1 === 0xed && b2 === 0xfa && (b3 === 0xcf || b3 === 0xce)) return true // Mach-O BE
  if ((b0 === 0xcf || b0 === 0xce) && b1 === 0xfa && b2 === 0xed && b3 === 0xfe) return true // Mach-O LE
  if (b0 === 0xca && b1 === 0xfe && b2 === 0xba && (b3 === 0xbe || b3 === 0xbf)) return true // Mach-O Fat BE
  if ((b0 === 0xbe || b0 === 0xbf) && b1 === 0xba && b2 === 0xfe && b3 === 0xca) return true // Mach-O Fat LE
  if (b0 === 0x64 && b1 === 0x65 && b2 === 0x78 && b3 === 0x0a) return true // Android DEX
  return false
}

export interface Pmu1FileEntry {
  readonly sha256: string
  readonly bytes: number
  readonly zstdSha256: string
  readonly zstdBytes: number
}

export interface Pmu1Manifest {
  readonly schema: typeof PMU1_SCHEMA_ID
  readonly format: typeof PMU1_FORMAT
  readonly generation: number
  readonly channel?: string | undefined
  readonly runtimeFingerprint: string
  readonly createdAt: string
  readonly totalBytes: number
  readonly totalZstdBytes: number
  readonly keyId: string
  readonly publicJwkX: string
  readonly ed25519Signature: string
  readonly files: Readonly<Record<string, Pmu1FileEntry>>
}

export function computeCoalesceRuntimeFingerprint(searchRoot: string): string {
  // Walk up to locate monorepo `protocols/proto/mobile/mobile-bridge-rpc-v1.json` if available
  let current = path.resolve(searchRoot)
  for (let depth = 0; depth < 8; depth++) {
    const protoPath = path.join(current, "protocols/proto/mobile/mobile-bridge-rpc-v1.json")
    if (fs.existsSync(protoPath)) {
      const parts = [fs.readFileSync(protoPath, "utf8").replace(/\r\n/g, "\n").trimEnd()]
      for (const relDir of ["runtime/local/coalesce", "runtime/local/mobile"]) {
        const absDir = path.join(current, relDir)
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
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }

  // Deterministic standalone contract fingerprint over the 49 locked RPCs + CSHM v1 constants
  const canonicalStandalone = JSON.stringify({
    schema: PMU1_SCHEMA_ID,
    rpcMethods: COALESCE_CONTROL_RPC_METHODS,
    cshm: {
      magic: CSHM_MAGIC,
      version: CSHM_VERSION,
      headerBytes: CSHM_HEADER_BYTES,
      maxSlotBytes: CSHM_MAX_SLOT_BYTES
    }
  })
  return crypto.createHash("sha256").update(canonicalStandalone, "utf8").digest("hex")
}

export function buildPmu1CanonicalPayload(params: {
  readonly format?: string | undefined
  readonly generation: number
  readonly runtimeFingerprint: string
  readonly totalBytes: number
  readonly files: Readonly<Record<string, Pmu1FileEntry>>
}): string {
  const format = params.format ?? PMU1_FORMAT
  const sortedPaths = Object.keys(params.files).sort()
  const lines = [
    PMU1_SIGNING_PREFIX,
    String(format),
    String(params.generation),
    String(params.runtimeFingerprint),
    String(params.totalBytes)
  ]
  for (const relPath of sortedPaths) {
    const entry = params.files[relPath]!
    lines.push(
      `${relPath}:${entry.sha256}:${entry.bytes}:${entry.zstdSha256}:${entry.zstdBytes}`
    )
  }
  return lines.join("\n")
}

export function deriveDeterministicEd25519JwkFromSeed(seedInput: string): {
  readonly privateJwkD: string
  readonly publicJwkX: string
} {
  const seed32 = crypto
    .createHmac("sha256", "coalesce-pmu1-ed25519-v1")
    .update(seedInput, "utf8")
    .digest()
  const pkcs8Der = Buffer.concat([ED25519_PKCS8_SEED_PREFIX, seed32])
  const privKey = crypto.createPrivateKey({
    key: pkcs8Der,
    format: "der",
    type: "pkcs8"
  })
  const pubKey = crypto.createPublicKey(privKey)
  const privJwk = privKey.export({ format: "jwk" }) as { readonly d?: string; readonly x?: string }
  const pubJwk = pubKey.export({ format: "jwk" }) as { readonly x?: string }
  if (!privJwk.d || !pubJwk.x) {
    throw new Error("Failed exporting deterministic Ed25519 JWK parameters.")
  }
  return {
    privateJwkD: privJwk.d,
    publicJwkX: pubJwk.x
  }
}

export function signPmu1CanonicalPayload(params: {
  readonly canonicalPayload: string
  readonly privateJwkD: string
  readonly publicJwkX: string
}): string {
  const privKey = crypto.createPrivateKey({
    key: {
      kty: "OKP",
      crv: "Ed25519",
      d: params.privateJwkD,
      x: params.publicJwkX
    },
    format: "jwk"
  })
  const sig = crypto.sign(null, Buffer.from(params.canonicalPayload, "utf8"), privKey)
  return sig.toString("base64url")
}

export function verifyPmu1CanonicalPayload(params: {
  readonly canonicalPayload: string
  readonly signatureBase64Url: string
  readonly publicJwkX: string
}): boolean {
  try {
    const pubKey = crypto.createPublicKey({
      key: {
        kty: "OKP",
        crv: "Ed25519",
        x: params.publicJwkX
      },
      format: "jwk"
    })
    const sig = Buffer.from(params.signatureBase64Url, "base64url")
    if (sig.byteLength !== 64) return false
    return crypto.verify(null, Buffer.from(params.canonicalPayload, "utf8"), pubKey, sig)
  } catch {
    return false
  }
}

function walkFilesSorted(rootDir: string): Array<string> {
  const out: Array<string> = []
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (entry.name === "ota" || entry.name === "cas") continue
    const full = path.join(rootDir, entry.name)
    if (entry.isDirectory()) {
      out.push(...walkFilesSorted(full))
    } else if (
      entry.isFile() &&
      entry.name !== "manifest.json" &&
      entry.name !== "manifest.pmu1.json" &&
      !entry.name.endsWith(".pmu1.json")
    ) {
      out.push(full)
    }
  }
  return out.sort()
}

function parseEnvVarFromText(raw: string, name: string): string | undefined {
  const match = new RegExp(`^${name}=(.+)$`, "m").exec(raw)
  return match?.[1]?.trim().replace(/^["']|["']$/g, "")
}

export interface SignPmu1BundleOptions {
  readonly cwd: string
  readonly bundleDir: string
  readonly manifestOutPath: string
  readonly generation?: number | undefined
  readonly channel?: string | undefined
  readonly keyId?: string | undefined
  readonly privateJwkD?: string | undefined
  readonly publicJwkX?: string | undefined
  readonly seedSecret?: string | undefined
  readonly runtimeFingerprintOverride?: string | undefined
  readonly createdAtOverride?: string | undefined
  readonly compressionLevel?: number | undefined
}

export interface SignPmu1BundleResult {
  readonly manifest: Pmu1Manifest
  readonly manifestPath: string
  readonly casDir: string
  readonly canonicalPayload: string
  readonly verified: boolean
}

export function signPmu1Bundle(options: SignPmu1BundleOptions): SignPmu1BundleResult {
  const generation = options.generation ?? 1
  if (!Number.isInteger(generation) || generation <= 0) {
    throw new Error(`Invalid PMU1 generation "${String(generation)}" (expected integer > 0).`)
  }
  if (!fs.existsSync(options.bundleDir)) {
    throw new Error(`Bundle directory does not exist: ${options.bundleDir}`)
  }

  const runtimeFingerprint =
    options.runtimeFingerprintOverride ?? computeCoalesceRuntimeFingerprint(options.cwd)
  if (!/^[0-9a-f]{64}$/.test(runtimeFingerprint)) {
    throw new Error(`Invalid 64-hex runtimeFingerprint: ${runtimeFingerprint}`)
  }

  let privateJwkD = options.privateJwkD
  let publicJwkX = options.publicJwkX
  if (!privateJwkD || !publicJwkX) {
    const derived = deriveDeterministicEd25519JwkFromSeed(
      options.seedSecret ?? `coalesce-dev-ota:${path.basename(options.cwd)}`
    )
    privateJwkD = derived.privateJwkD
    publicJwkX = derived.publicJwkX
  }

  const keyId = options.keyId ?? "coalesce-ed25519-v1"
  const compressionLevel = options.compressionLevel ?? 6
  const outDir = path.dirname(path.resolve(options.manifestOutPath))
  const casDir = path.join(outDir, "cas")
  fs.mkdirSync(casDir, { recursive: true })

  const allFiles = walkFilesSorted(options.bundleDir)
  const manifestFiles: Record<string, Pmu1FileEntry> = {}
  let totalBytes = 0
  let totalZstdBytes = 0

  for (const absFile of allFiles) {
    const rel = path.relative(options.bundleDir, absFile).split(path.sep).join("/")
    if (!rel || rel.startsWith("/") || rel.includes("..") || hasForbiddenOtaExtension(rel)) {
      throw new Error(`Forbidden OTA asset path in WebUI bundle: ${rel}`)
    }
    const rawBuf = fs.readFileSync(absFile)
    if (hasExecutableBinaryMagic(rawBuf)) {
      throw new Error(`Forbidden executable binary magic in OTA asset: ${rel}`)
    }
    const sha256 = crypto.createHash("sha256").update(rawBuf).digest("hex")
    const zstdBuf = zlib.zstdCompressSync(rawBuf, {
      params: {
        [zlib.constants.ZSTD_c_compressionLevel]: compressionLevel,
        [zlib.constants.ZSTD_c_checksumFlag]: 1
      }
    })
    const roundTrip = zlib.zstdDecompressSync(zstdBuf)
    if (!roundTrip.equals(rawBuf)) {
      throw new Error(`zstd round-trip mismatch while compressing ${rel}`)
    }
    const zstdSha256 = crypto.createHash("sha256").update(zstdBuf).digest("hex")
    fs.writeFileSync(path.join(casDir, `${sha256}.zst`), zstdBuf)

    totalBytes += rawBuf.byteLength
    totalZstdBytes += zstdBuf.byteLength
    manifestFiles[rel] = {
      sha256,
      bytes: rawBuf.byteLength,
      zstdSha256,
      zstdBytes: zstdBuf.byteLength
    }
  }

  if (!Object.prototype.hasOwnProperty.call(manifestFiles, "index.html")) {
    throw new Error("PMU1 WebUI bundle must include index.html")
  }

  const canonicalPayload = buildPmu1CanonicalPayload({
    format: PMU1_FORMAT,
    generation,
    runtimeFingerprint,
    totalBytes,
    files: manifestFiles
  })

  const ed25519Signature = signPmu1CanonicalPayload({
    canonicalPayload,
    privateJwkD,
    publicJwkX
  })

  const verified = verifyPmu1CanonicalPayload({
    canonicalPayload,
    signatureBase64Url: ed25519Signature,
    publicJwkX
  })
  if (!verified) {
    throw new Error("Ed25519 round-trip verification failed for PMU1 manifest.")
  }

  const manifest: Pmu1Manifest = {
    schema: PMU1_SCHEMA_ID,
    format: PMU1_FORMAT,
    generation,
    ...(options.channel !== undefined ? { channel: options.channel } : {}),
    runtimeFingerprint,
    createdAt: options.createdAtOverride ?? new Date().toISOString(),
    totalBytes,
    totalZstdBytes,
    keyId,
    publicJwkX,
    ed25519Signature,
    files: manifestFiles
  }

  const manifestPath = path.resolve(options.manifestOutPath)
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true })
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8")

  return {
    manifest,
    manifestPath,
    casDir,
    canonicalPayload,
    verified
  }
}

function ensureDefaultWebUiDist(projectDir: string): string {
  const candidates = [
    path.join(projectDir, "dist", "client"),
    path.join(projectDir, "dist"),
    path.join(projectDir, "public")
  ]
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "index.html"))) {
      return dir
    }
  }

  const fallbackDir = path.join(projectDir, "dist", "client")
  fs.mkdirSync(fallbackDir, { recursive: true })
  const appName = path.basename(projectDir)
  fs.writeFileSync(
    path.join(fallbackDir, "index.html"),
    `<!doctype html>\n<html lang="en" data-theme="dark" data-color-theme="psionic">\n<head><meta charset="utf-8"><title>${appName}</title><script type="module" src="./entry.js"></script></head>\n<body><main id="app"></main></body>\n</html>\n`,
    "utf8"
  )
  fs.writeFileSync(
    path.join(fallbackDir, "entry.js"),
    `export const COALESCE_OTA_SURFACE = ${JSON.stringify(appName)};\n`,
    "utf8"
  )
  return fallbackDir
}

export function runOtaSignCommand(params: {
  readonly argv: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly session: CliSession
}): number {
  const { argv, cwd, env, session } = params
  try {
    let explicitBundleDir: string | undefined
    let explicitOutPath: string | undefined
    let generation = 1
    let channel: string | undefined
    let keyEnvFile: string | undefined
    let runtimeFingerprintOverride: string | undefined

    for (let i = 0; i < argv.length; i++) {
      const arg = argv[i]!
      if (arg === "--bundle" || arg === "--dist-dir" || arg === "--dir") {
        const val = argv[++i]
        if (!val) throw new Error(`Missing directory after ${arg}`)
        explicitBundleDir = path.resolve(cwd, val)
      } else if (arg === "--out") {
        const val = argv[++i]
        if (!val) throw new Error("Missing path after --out")
        const resolved = path.resolve(cwd, val)
        explicitOutPath = resolved.endsWith(".json")
          ? resolved
          : path.join(resolved, "manifest.pmu1.json")
      } else if (arg === "--out-dir") {
        const val = argv[++i]
        if (!val) throw new Error("Missing directory after --out-dir")
        explicitOutPath = path.join(path.resolve(cwd, val), "manifest.pmu1.json")
      } else if (arg === "--generation") {
        const val = argv[++i]
        generation = Number.parseInt(val ?? "", 10)
      } else if (arg === "--channel") {
        channel = argv[++i]
      } else if (arg === "--key-env-file") {
        const val = argv[++i]
        if (!val) throw new Error("Missing file path after --key-env-file")
        keyEnvFile = path.resolve(cwd, val)
      } else if (arg === "--runtime-fingerprint") {
        runtimeFingerprintOverride = argv[++i]
      } else if (
        arg === "--json" ||
        arg === "--agent" ||
        arg === "--no-json" ||
        arg === "--human"
      ) {
        continue
      } else if (arg.startsWith("-")) {
        throw new Error(`Unknown ota:sign flag: ${arg}`)
      }
    }

    const bundleDir = explicitBundleDir ?? ensureDefaultWebUiDist(cwd)
    const manifestOutPath =
      explicitOutPath ?? path.join(cwd, "dist", "ota", "manifest.pmu1.json")

    let privateJwkD = env["OPENAGENTS_RELEASE_SIGNING_PRIVATE_JWK_D"]
    let publicJwkX = env["OPENAGENTS_RELEASE_SIGNING_PUBLIC_JWK_X"]
    let keyId = env["OPENAGENTS_RELEASE_SIGNING_KID"]

    if (keyEnvFile) {
      const keyFileRaw = fs.readFileSync(keyEnvFile, "utf8")
      privateJwkD = parseEnvVarFromText(keyFileRaw, "OPENAGENTS_RELEASE_SIGNING_PRIVATE_JWK_D")
      publicJwkX =
        parseEnvVarFromText(keyFileRaw, "OPENAGENTS_RELEASE_SIGNING_PUBLIC_JWK_X") ??
        PINNED_RELEASE_PUBKEY_JWK_X
      keyId =
        parseEnvVarFromText(keyFileRaw, "OPENAGENTS_RELEASE_SIGNING_KID") ??
        "openagents-release-2026"
    } else if (!privateJwkD) {
      const defaultSecretEnvPath = path.join(
        os.homedir(),
        "work/.secrets/openagents-release-signing.env"
      )
      if (env["COALESCE_OTA_USE_RELEASE_SECRET"] === "1" && fs.existsSync(defaultSecretEnvPath)) {
        const keyFileRaw = fs.readFileSync(defaultSecretEnvPath, "utf8")
        privateJwkD = parseEnvVarFromText(keyFileRaw, "OPENAGENTS_RELEASE_SIGNING_PRIVATE_JWK_D")
        publicJwkX =
          parseEnvVarFromText(keyFileRaw, "OPENAGENTS_RELEASE_SIGNING_PUBLIC_JWK_X") ??
          PINNED_RELEASE_PUBKEY_JWK_X
        keyId =
          parseEnvVarFromText(keyFileRaw, "OPENAGENTS_RELEASE_SIGNING_KID") ??
          "openagents-release-2026"
      }
    }

    let appKeySeed = env["APP_KEY"]
    if (!appKeySeed) {
      const dotEnvPath = path.join(cwd, ".env")
      if (fs.existsSync(dotEnvPath)) {
        appKeySeed = parseEnvVarFromText(fs.readFileSync(dotEnvPath, "utf8"), "APP_KEY")
      }
    }

    session.log(`Signing PMU1 OTA bundle from ${bundleDir} (generation=${generation})`)
    const signed = signPmu1Bundle({
      cwd,
      bundleDir,
      manifestOutPath,
      generation,
      channel,
      keyId,
      privateJwkD,
      publicJwkX,
      seedSecret: appKeySeed ?? `coalesce-ota-seed:${path.resolve(cwd)}`,
      runtimeFingerprintOverride
    })

    const fileCount = Object.keys(signed.manifest.files).length
    if (session.jsonOutput) {
      session.emitSuccess({
        path: path.resolve(cwd),
        schema: signed.manifest.schema,
        format: signed.manifest.format,
        generation: signed.manifest.generation,
        ...(signed.manifest.channel !== undefined ? { channel: signed.manifest.channel } : {}),
        runtimeFingerprint: signed.manifest.runtimeFingerprint,
        keyId: signed.manifest.keyId,
        publicJwkX: signed.manifest.publicJwkX,
        ed25519Signature: signed.manifest.ed25519Signature,
        fileCount,
        totalBytes: signed.manifest.totalBytes,
        totalZstdBytes: signed.manifest.totalZstdBytes,
        manifestPath: signed.manifestPath,
        casDir: signed.casDir,
        verified: signed.verified
      })
    } else {
      session.printHuman(
        `Signed PMU1 manifest (gen=${signed.manifest.generation}, files=${fileCount}, bytes=${signed.manifest.totalBytes}, fp=${signed.manifest.runtimeFingerprint.slice(0, 12)}…) -> ${signed.manifestPath}`
      )
    }
    return 0
  } catch (err) {
    session.emitError(err, { path: path.resolve(cwd) })
    return 1
  }
}
