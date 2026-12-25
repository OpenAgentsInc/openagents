#!/usr/bin/env node
/**
 * Builds and signs a content-addressed `zstd` PMU1 (`oa.psionic.mobile.pmu1.v1`)
 * WebUI OTA bundle (`#15041`):
 *   - Runs `pnpm --dir apps/psionic-mobile build` (unless `--dist-dir` / `--skip-build` passed)
 *   - Compresses each WebUI asset into `<outDir>/cas/<sha256>.zst` (RFC 8878 + XXH64 checksum)
 *   - Signs canonical `PMU1` payload with Ed25519 and verifies round-trip before writing
 *     `<outDir>/manifest.pmu1.json`.
 */
import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import zlib from "node:zlib"
import {
  buildPmu1CanonicalPayload,
  computeMobileRuntimeFingerprint,
  hasExecutableBinaryMagic,
  hasForbiddenOtaExtension,
  PINNED_RELEASE_PUBKEY_JWK_X,
  PMU1_FORMAT,
  PMU1_SCHEMA_ID,
  signPmu1CanonicalPayload,
  verifyPmu1CanonicalPayload
} from "./pmu1-format.mjs"

export const PMU1_MANIFEST_SCHEMA_ID = PMU1_SCHEMA_ID

function walkFilesSorted(rootDir) {
  const out = []
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const full = path.join(rootDir, entry.name)
    if (entry.isDirectory()) {
      out.push(...walkFilesSorted(full))
    } else if (entry.isFile() && entry.name !== "manifest.json") {
      out.push(full)
    }
  }
  return out.sort()
}

export function loadReleaseSigningKeyFromEnvFile(envFilePath) {
  const raw = fs.readFileSync(envFilePath, "utf8")
  const parseVar = (name) => {
    const m = new RegExp(`^${name}=(.+)$`, "m").exec(raw)
    return m ? m[1].trim().replace(/^["']|["']$/g, "") : undefined
  }
  const privateJwkD = parseVar("OPENAGENTS_RELEASE_SIGNING_PRIVATE_JWK_D")
  const publicJwkX = parseVar("OPENAGENTS_RELEASE_SIGNING_PUBLIC_JWK_X") ?? PINNED_RELEASE_PUBKEY_JWK_X
  const keyId = parseVar("OPENAGENTS_RELEASE_SIGNING_KID") ?? "openagents-release-2026"
  if (!privateJwkD) {
    throw new Error(`Missing OPENAGENTS_RELEASE_SIGNING_PRIVATE_JWK_D in ${envFilePath}`)
  }
  return { privateJwkD, publicJwkX, keyId }
}

export function bundlePmu1Ota({
  repoRoot,
  distDir,
  outDir,
  generation,
  privateJwkD,
  publicJwkX = PINNED_RELEASE_PUBKEY_JWK_X,
  keyId = "openagents-release-2026",
  runtimeFingerprintOverride,
  compressionLevel = 9
}) {
  if (!Number.isInteger(generation) || generation <= 0) {
    throw new Error(`Invalid PMU1 generation: ${generation} (expected integer > 0)`)
  }
  if (!fs.existsSync(distDir)) {
    throw new Error(`Missing WebUI dist directory: ${distDir}`)
  }

  const runtimeFingerprint =
    runtimeFingerprintOverride ?? computeMobileRuntimeFingerprint(repoRoot)
  if (!/^[0-9a-f]{64}$/.test(runtimeFingerprint)) {
    throw new Error(`Invalid 64-hex runtimeFingerprint: ${runtimeFingerprint}`)
  }

  const casDir = path.join(outDir, "cas")
  fs.mkdirSync(casDir, { recursive: true })

  const allFiles = walkFilesSorted(distDir)
  const manifestFiles = {}
  let totalBytes = 0
  let totalZstdBytes = 0

  for (const absFile of allFiles) {
    const rel = path.relative(distDir, absFile).split(path.sep).join("/")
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
    // Round-trip sanity check on compressed CAS blob
    const roundTrip = zlib.zstdDecompressSync(zstdBuf)
    if (!roundTrip.equals(rawBuf)) {
      throw new Error(`zstd round-trip mismatch while compressing ${rel}`)
    }
    const zstdSha256 = crypto.createHash("sha256").update(zstdBuf).digest("hex")
    const casPath = path.join(casDir, `${sha256}.zst`)
    fs.writeFileSync(casPath, zstdBuf)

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

  if (
    !verifyPmu1CanonicalPayload({
      canonicalPayload,
      signatureBase64Url: ed25519Signature,
      publicJwkX
    })
  ) {
    throw new Error("Ed25519 round-trip verification failed for PMU1 manifest")
  }

  const manifest = {
    schema: PMU1_MANIFEST_SCHEMA_ID,
    format: PMU1_FORMAT,
    generation,
    runtimeFingerprint,
    createdAt: new Date().toISOString(),
    totalBytes,
    totalZstdBytes,
    keyId,
    ed25519Signature,
    files: manifestFiles
  }

  const manifestPath = path.join(outDir, "manifest.pmu1.json")
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8")

  return {
    manifest,
    manifestPath,
    casDir,
    canonicalPayload
  }
}

function parseCliArgs(argv) {
  const opts = {
    skipBuild: false
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === "--generation") opts.generation = Number.parseInt(argv[++i] ?? "", 10)
    else if (a === "--out-dir") opts.outDir = path.resolve(argv[++i] ?? "")
    else if (a === "--dist-dir") opts.distDir = path.resolve(argv[++i] ?? "")
    else if (a === "--key-env-file") opts.keyEnvFile = path.resolve(argv[++i] ?? "")
    else if (a === "--skip-build") opts.skipBuild = true
    else throw new Error(`Unknown argument: ${a}`)
  }
  return opts
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))

if (isMain) {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url))
  const appDir = path.resolve(scriptDir, "..")
  const repoRoot = path.resolve(appDir, "../..")
  const opts = parseCliArgs(process.argv.slice(2))

  if (!opts.generation || !opts.outDir) {
    console.error(
      "Usage: bundle-ota.mjs --generation <N> --out-dir <DIR> [--dist-dir <DIR>] [--skip-build] [--key-env-file <FILE>]"
    )
    process.exit(2)
  }

  if (!opts.skipBuild && !opts.distDir) {
    execFileSync("pnpm", ["--dir", appDir, "build"], { stdio: "inherit" })
  }

  const distDir = opts.distDir ?? path.join(appDir, "dist")
  let privateJwkD = process.env.OPENAGENTS_RELEASE_SIGNING_PRIVATE_JWK_D
  let publicJwkX =
    process.env.OPENAGENTS_RELEASE_SIGNING_PUBLIC_JWK_X ?? PINNED_RELEASE_PUBKEY_JWK_X
  let keyId = process.env.OPENAGENTS_RELEASE_SIGNING_KID ?? "openagents-release-2026"

  if (!privateJwkD) {
    const defaultEnvFile =
      opts.keyEnvFile ?? path.join(os.homedir(), "work/.secrets/openagents-release-signing.env")
    const loaded = loadReleaseSigningKeyFromEnvFile(defaultEnvFile)
    privateJwkD = loaded.privateJwkD
    publicJwkX = loaded.publicJwkX
    keyId = loaded.keyId
  }

  const res = bundlePmu1Ota({
    repoRoot,
    distDir,
    outDir: opts.outDir,
    generation: opts.generation,
    privateJwkD,
    publicJwkX,
    keyId
  })

  console.log(
    `[bundle-ota] Signed PMU1 gen=${res.manifest.generation} (${Object.keys(res.manifest.files).length} files, raw=${(res.manifest.totalBytes / 1024).toFixed(1)} KiB, zstd=${(res.manifest.totalZstdBytes / 1024).toFixed(1)} KiB, fp=${res.manifest.runtimeFingerprint.slice(0, 12)}…) -> ${res.manifestPath}`
  )
}
