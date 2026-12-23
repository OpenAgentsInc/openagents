#!/usr/bin/env node
/**
 * Atomically publishes a signed PMU1 (`oa.psionic.mobile.pmu1.v1`) OTA bundle (`#15041`):
 *   1. Verifies `manifest.pmu1.json` Ed25519 signature and every `<sha256>.zst` CAS blob locally.
 *   2. Uploads/stages ONLY missing `<sha256>.zst` blobs into CAS first (preserving unchanged
 *      font/image CAS entries so clients fetch `< 80 KiB` deltas).
 *   3. Atomically writes/uploads `latest.pmu1.json` last so clients never observe a manifest
 *      referencing an unuploaded CAS blob.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import zlib from "node:zlib"
import {
  buildPmu1CanonicalPayload,
  hasForbiddenOtaExtension,
  PINNED_RELEASE_PUBKEY_JWK_X,
  PMU1_FORMAT,
  PMU1_SCHEMA_ID,
  verifyPmu1CanonicalPayload
} from "./pmu1-format.mjs"

export const PMU1_PUBLISHED_SCHEMA_ID = PMU1_SCHEMA_ID

export async function publishPmu1Ota({
  bundleDir,
  targetDir,
  targetUrl,
  authBearerToken,
  publicJwkX = PINNED_RELEASE_PUBKEY_JWK_X,
  fetchImpl = globalThis.fetch
}) {
  if (!targetDir && !targetUrl) {
    throw new Error("publishPmu1Ota requires either targetDir or targetUrl")
  }
  const manifestPath = path.join(bundleDir, "manifest.pmu1.json")
  const manifestRaw = fs.readFileSync(manifestPath, "utf8")
  const manifest = JSON.parse(manifestRaw)

  if (manifest.schema !== PMU1_PUBLISHED_SCHEMA_ID || manifest.format !== PMU1_FORMAT) {
    throw new Error(`Invalid PMU1 manifest schema/format in ${manifestPath}`)
  }
  if (!Number.isInteger(manifest.generation) || manifest.generation <= 0) {
    throw new Error(`Invalid PMU1 generation: ${manifest.generation}`)
  }

  const canonicalPayload = buildPmu1CanonicalPayload({
    format: manifest.format,
    generation: manifest.generation,
    runtimeFingerprint: manifest.runtimeFingerprint,
    totalBytes: manifest.totalBytes,
    files: manifest.files
  })

  if (
    !verifyPmu1CanonicalPayload({
      canonicalPayload,
      signatureBase64Url: manifest.ed25519Signature,
      publicJwkX
    })
  ) {
    throw new Error("Refusing to publish PMU1 manifest: Ed25519 signature verification failed")
  }

  const casSrcDir = path.join(bundleDir, "cas")
  const uniqueBlobs = new Map()

  for (const [relPath, meta] of Object.entries(manifest.files)) {
    if (!relPath || relPath.startsWith("/") || relPath.includes("..") || hasForbiddenOtaExtension(relPath)) {
      throw new Error(`Refusing to publish forbidden OTA asset path: ${relPath}`)
    }
    const zstPath = path.join(casSrcDir, `${meta.sha256}.zst`)
    const zstBuf = fs.readFileSync(zstPath)
    if (zstBuf.byteLength !== meta.zstdBytes) {
      throw new Error(`CAS zstd size mismatch for ${relPath}`)
    }
    const zstdSha = crypto.createHash("sha256").update(zstBuf).digest("hex")
    if (zstdSha !== meta.zstdSha256) {
      throw new Error(`CAS zstd sha256 mismatch for ${relPath}`)
    }
    const rawBuf = zlib.zstdDecompressSync(zstBuf)
    if (rawBuf.byteLength !== meta.bytes) {
      throw new Error(`Decompressed size mismatch for ${relPath}`)
    }
    const rawSha = crypto.createHash("sha256").update(rawBuf).digest("hex")
    if (rawSha !== meta.sha256) {
      throw new Error(`Decompressed sha256 mismatch for ${relPath}`)
    }
    uniqueBlobs.set(meta.sha256, { zstBuf, zstdSha256: meta.zstdSha256 })
  }

  let uploadedBlobs = 0
  let skippedExistingBlobs = 0
  let uploadedBytes = 0

  if (targetDir) {
    const outCasDir = path.join(targetDir, "cas")
    fs.mkdirSync(outCasDir, { recursive: true })

    for (const [sha256, { zstBuf, zstdSha256 }] of uniqueBlobs.entries()) {
      const destBlob = path.join(outCasDir, `${sha256}.zst`)
      if (fs.existsSync(destBlob)) {
        const existingSha = crypto
          .createHash("sha256")
          .update(fs.readFileSync(destBlob))
          .digest("hex")
        if (existingSha === zstdSha256) {
          skippedExistingBlobs += 1
          continue
        }
      }
      const tmpBlob = `${destBlob}.tmp.${process.pid}`
      fs.writeFileSync(tmpBlob, zstBuf)
      fs.renameSync(tmpBlob, destBlob)
      uploadedBlobs += 1
      uploadedBytes += zstBuf.byteLength
    }

    const genManifestDest = path.join(targetDir, `manifest.${manifest.generation}.pmu1.json`)
    fs.writeFileSync(genManifestDest, manifestRaw, "utf8")

    const latestDest = path.join(targetDir, "latest.pmu1.json")
    const tmpLatest = `${latestDest}.tmp.${process.pid}`
    fs.writeFileSync(tmpLatest, manifestRaw, "utf8")
    fs.renameSync(tmpLatest, latestDest)
  }

  if (targetUrl) {
    const base = targetUrl.replace(/\/+$/, "")
    const authHeaders = authBearerToken ? { Authorization: `Bearer ${authBearerToken}` } : {}

    for (const [sha256, { zstBuf }] of uniqueBlobs.entries()) {
      const blobUrl = `${base}/cas/${sha256}.zst`
      const headRes = await fetchImpl(blobUrl, { method: "HEAD", headers: authHeaders })
      if (headRes.ok) {
        skippedExistingBlobs += 1
        continue
      }
      const putRes = await fetchImpl(blobUrl, {
        method: "PUT",
        headers: {
          ...authHeaders,
          "Content-Type": "application/zstd",
          "Cache-Control": "public, max-age=31536000, immutable"
        },
        body: zstBuf
      })
      if (!putRes.ok) {
        throw new Error(`Failed uploading CAS blob ${sha256}.zst: HTTP ${putRes.status}`)
      }
      uploadedBlobs += 1
      uploadedBytes += zstBuf.byteLength
    }

    const putLatest = await fetchImpl(`${base}/latest.pmu1.json`, {
      method: "PUT",
      headers: {
        ...authHeaders,
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-cache"
      },
      body: manifestRaw
    })
    if (!putLatest.ok) {
      throw new Error(`Failed updating latest.pmu1.json: HTTP ${putLatest.status}`)
    }
  }

  return {
    generation: manifest.generation,
    totalBlobs: uniqueBlobs.size,
    uploadedBlobs,
    skippedExistingBlobs,
    uploadedBytes
  }
}

function parseCliArgs(argv) {
  const opts = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === "--bundle-dir") opts.bundleDir = path.resolve(argv[++i] ?? "")
    else if (a === "--target-dir") opts.targetDir = path.resolve(argv[++i] ?? "")
    else if (a === "--target-url") opts.targetUrl = argv[++i] ?? ""
    else if (a === "--public-jwk-x") opts.publicJwkX = argv[++i] ?? ""
    else throw new Error(`Unknown argument: ${a}`)
  }
  return opts
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))

if (isMain) {
  const opts = parseCliArgs(process.argv.slice(2))
  if (!opts.bundleDir || (!opts.targetDir && !opts.targetUrl)) {
    console.error(
      "Usage: publish-ota.mjs --bundle-dir <DIR> [--target-dir <DIR>] [--target-url <URL>]"
    )
    process.exit(2)
  }
  const res = await publishPmu1Ota({
    bundleDir: opts.bundleDir,
    targetDir: opts.targetDir,
    targetUrl: opts.targetUrl,
    authBearerToken: process.env.OA_OTA_PUBLISH_TOKEN,
    publicJwkX: opts.publicJwkX || PINNED_RELEASE_PUBKEY_JWK_X
  })
  console.log(
    `[publish-ota] Published PMU1 gen=${res.generation}: uploaded=${res.uploadedBlobs}/${res.totalBlobs} blobs (${(res.uploadedBytes / 1024).toFixed(1)} KiB delta, ${res.skippedExistingBlobs} cached)`
  )
}
