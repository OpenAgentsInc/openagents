#!/usr/bin/env node
/**
 * Atomically publishes a signed PMU1 (`oa.psionic.mobile.pmu1.v1`) OTA bundle (`#15041`):
 *   1. Verifies `manifest.pmu1.json` Ed25519 signature and every `<sha256>.zst` CAS blob locally.
 *   2. Uploads/stages ONLY missing `<sha256>.zst` blobs into CAS first (preserving unchanged
 *      font/image CAS entries so clients fetch `< 80 KiB` deltas).
 *   3. Atomically writes/uploads `latest.pmu1.json` last so clients never observe a manifest
 *      referencing an unuploaded CAS blob.
 */
import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import zlib from "node:zlib"
import { bundlePmu1Ota, loadReleaseSigningKeyFromEnvFile } from "./bundle-ota.mjs"
import {
  buildPmu1CanonicalPayload,
  computeMobileRuntimeFingerprint,
  hasForbiddenOtaExtension,
  PINNED_RELEASE_PUBKEY_JWK_X,
  PMU1_FORMAT,
  PMU1_SCHEMA_ID,
  verifyPmu1CanonicalPayload
} from "./pmu1-format.mjs"

export const PMU1_PUBLISHED_SCHEMA_ID = PMU1_SCHEMA_ID
export const DEFAULT_OTA_GCS_BUCKET = "gs://openagentsgemini-cli-releases/psionic-mobile/ota"
export const DEFAULT_OTA_CHANNEL = "prod"

function assertValidChannel(channel) {
  const clean = String(channel ?? DEFAULT_OTA_CHANNEL).trim()
  if (!clean || clean.includes("..") || !/^[a-z0-9._-]+$/i.test(clean)) {
    throw new Error(`Invalid PMU1 OTA channel: ${channel}`)
  }
  return clean
}

function buildGcloudEnv() {
  const env = {
    ...process.env,
    CLOUDSDK_CORE_DISABLE_PROMPTS: "1"
  }
  if (!env.CLOUDSDK_CONFIG) {
    const saConfigDir = path.join(os.homedir(), "work/.secrets/gcloud-sa-config")
    if (fs.existsSync(saConfigDir)) {
      env.CLOUDSDK_CONFIG = saConfigDir
    }
  }
  return env
}

function defaultExecGcloud(args, { allowFailure = false } = {}) {
  try {
    return execFileSync("gcloud", args, {
      env: buildGcloudEnv(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"]
    })
  } catch (err) {
    if (allowFailure) {
      return null
    }
    const stderr = err?.stderr ? String(err.stderr).trim() : ""
    throw new Error(`gcloud ${args.join(" ")} failed: ${stderr || err.message}`)
  }
}

export function resolveNextGcsGeneration({
  gcsBucket,
  channel = DEFAULT_OTA_CHANNEL,
  runtimeFingerprint,
  execGcloudImpl = defaultExecGcloud
}) {
  const cleanChannel = assertValidChannel(channel)
  const gcsPrefix = gcsBucket.replace(/\/+$/, "")
  const latestUri = `${gcsPrefix}/${cleanChannel}/${runtimeFingerprint}/latest.pmu1.json`
  const raw = execGcloudImpl(["storage", "cat", latestUri], { allowFailure: true })
  if (raw) {
    try {
      const parsed = JSON.parse(raw)
      if (Number.isInteger(parsed.generation) && parsed.generation >= 1) {
        return parsed.generation + 1
      }
    } catch {
      // Ignore unparseable remote manifest and fall back to gen 2
    }
  }
  return 2
}

export async function publishPmu1Ota({
  bundleDir,
  targetDir,
  targetUrl,
  gcsBucket,
  channel = DEFAULT_OTA_CHANNEL,
  authBearerToken,
  publicJwkX = PINNED_RELEASE_PUBKEY_JWK_X,
  fetchImpl = globalThis.fetch,
  execGcloudImpl = defaultExecGcloud
}) {
  if (!targetDir && !targetUrl && !gcsBucket) {
    throw new Error("publishPmu1Ota requires targetDir, targetUrl, or gcsBucket")
  }
  const cleanChannel = assertValidChannel(channel)
  if (gcsBucket && !gcsBucket.startsWith("gs://")) {
    throw new Error(`Invalid GCS bucket URI (expected gs://...): ${gcsBucket}`)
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
    uniqueBlobs.set(meta.sha256, { zstBuf, zstdSha256: meta.zstdSha256, zstPath })
  }

  let uploadedBlobs = 0
  let skippedExistingBlobs = 0
  let uploadedBytes = 0
  let publishedManifestUri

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

    const scopedDir = path.join(targetDir, cleanChannel, manifest.runtimeFingerprint)
    fs.mkdirSync(scopedDir, { recursive: true })
    fs.writeFileSync(
      path.join(scopedDir, `manifest.${manifest.generation}.pmu1.json`),
      manifestRaw,
      "utf8"
    )
    const scopedLatest = path.join(scopedDir, "latest.pmu1.json")
    const tmpScopedLatest = `${scopedLatest}.tmp.${process.pid}`
    fs.writeFileSync(tmpScopedLatest, manifestRaw, "utf8")
    fs.renameSync(tmpScopedLatest, scopedLatest)
    publishedManifestUri = scopedLatest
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
    publishedManifestUri = `${base}/latest.pmu1.json`
  }

  if (gcsBucket) {
    const gcsPrefix = gcsBucket.replace(/\/+$/, "")
    const casPrefix = `${gcsPrefix}/cas/`
    const existingRaw = execGcloudImpl(["storage", "ls", casPrefix], { allowFailure: true })
    const existingNames = new Set()
    if (existingRaw) {
      for (const line of existingRaw.split(/\r?\n/)) {
        const trimmed = line.trim()
        if (!trimmed) continue
        const slashIdx = trimmed.lastIndexOf("/")
        if (slashIdx >= 0 && slashIdx < trimmed.length - 1) {
          existingNames.add(trimmed.slice(slashIdx + 1))
        }
      }
    }

    const missingZstPaths = []
    for (const [sha256, { zstBuf, zstPath }] of uniqueBlobs.entries()) {
      const blobName = `${sha256}.zst`
      if (existingNames.has(blobName)) {
        skippedExistingBlobs += 1
        continue
      }
      missingZstPaths.push(zstPath)
      uploadedBlobs += 1
      uploadedBytes += zstBuf.byteLength
    }

    if (missingZstPaths.length > 0) {
      execGcloudImpl([
        "storage",
        "cp",
        "--cache-control=public, max-age=31536000, immutable",
        "--content-type=application/zstd",
        ...missingZstPaths,
        casPrefix
      ])
    }

    const channelFpPrefix = `${gcsPrefix}/${cleanChannel}/${manifest.runtimeFingerprint}`
    const genManifestUri = `${channelFpPrefix}/manifest.${manifest.generation}.pmu1.json`
    const latestManifestUri = `${channelFpPrefix}/latest.pmu1.json`

    execGcloudImpl([
      "storage",
      "cp",
      "--cache-control=public, max-age=31536000, immutable",
      "--content-type=application/json",
      manifestPath,
      genManifestUri
    ])

    execGcloudImpl([
      "storage",
      "cp",
      "--cache-control=no-cache, max-age=0",
      "--content-type=application/json",
      manifestPath,
      latestManifestUri
    ])
    publishedManifestUri = latestManifestUri
  }

  return {
    generation: manifest.generation,
    runtimeFingerprint: manifest.runtimeFingerprint,
    channel: cleanChannel,
    totalBlobs: uniqueBlobs.size,
    uploadedBlobs,
    skippedExistingBlobs,
    uploadedBytes,
    ...(publishedManifestUri ? { manifestUri: publishedManifestUri } : {})
  }
}

function parseCliArgs(argv) {
  const opts = {
    channel: process.env.OA_OTA_CHANNEL || DEFAULT_OTA_CHANNEL,
    skipBuild: false,
    dryRun: false
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === "--") continue
    else if (a === "--bundle-dir") opts.bundleDir = path.resolve(argv[++i] ?? "")
    else if (a === "--dist-dir") opts.distDir = path.resolve(argv[++i] ?? "")
    else if (a === "--target-dir") opts.targetDir = path.resolve(argv[++i] ?? "")
    else if (a === "--target-url") opts.targetUrl = argv[++i] ?? ""
    else if (a === "--gcs-bucket") opts.gcsBucket = argv[++i] ?? ""
    else if (a === "--gcs") opts.gcsBucket = process.env.OA_OTA_GCS_BUCKET || DEFAULT_OTA_GCS_BUCKET
    else if (a === "--channel") opts.channel = argv[++i] ?? DEFAULT_OTA_CHANNEL
    else if (a === "--generation") {
      const raw = argv[++i] ?? ""
      opts.generation = raw === "auto" ? "auto" : Number.parseInt(raw, 10)
    } else if (a === "--key-env-file") opts.keyEnvFile = path.resolve(argv[++i] ?? "")
    else if (a === "--public-jwk-x") opts.publicJwkX = argv[++i] ?? ""
    else if (a === "--runtime-fingerprint") opts.runtimeFingerprint = (argv[++i] ?? "").trim().toLowerCase()
    else if (a === "--skip-build") opts.skipBuild = true
    else if (a === "--dry-run") opts.dryRun = true
    else throw new Error(`Unknown argument: ${a}`)
  }
  if (!opts.targetDir && !opts.targetUrl && !opts.gcsBucket && process.env.OA_OTA_GCS_BUCKET) {
    opts.gcsBucket = process.env.OA_OTA_GCS_BUCKET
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

  if (!opts.targetDir && !opts.targetUrl && !opts.gcsBucket) {
    console.error(
      "Usage: publish-ota.mjs [--bundle-dir <DIR> | --generation <N|auto>] [--runtime-fingerprint <64-hex>] [--target-dir <DIR>] [--target-url <URL>] [--gcs | --gcs-bucket <gs://bucket/prefix>] [--channel <prod|beta|canary>] [--skip-build] [--key-env-file <FILE>] [--dry-run]"
    )
    process.exit(2)
  }

  let effectiveBundleDir = opts.bundleDir
  let tempBundleDir = null
  let effectivePublicJwkX = opts.publicJwkX || PINNED_RELEASE_PUBKEY_JWK_X

  try {
    if (!effectiveBundleDir) {
      if (!opts.skipBuild && !opts.distDir) {
        execFileSync("pnpm", ["--dir", appDir, "build"], { stdio: "inherit" })
      }
      const distDir = opts.distDir ?? path.join(appDir, "dist")
      const runtimeFingerprint = opts.runtimeFingerprint || computeMobileRuntimeFingerprint(repoRoot)
      if (!/^[0-9a-f]{64}$/.test(runtimeFingerprint)) {
        throw new Error(`Invalid 64-hex --runtime-fingerprint: ${runtimeFingerprint}`)
      }

      let generation = opts.generation
      if (!generation || generation === "auto") {
        generation = opts.gcsBucket
          ? resolveNextGcsGeneration({
              gcsBucket: opts.gcsBucket,
              channel: opts.channel,
              runtimeFingerprint
            })
          : 2
      }

      let privateJwkD = process.env.OPENAGENTS_RELEASE_SIGNING_PRIVATE_JWK_D
      let publicJwkX =
        opts.publicJwkX ||
        process.env.OPENAGENTS_RELEASE_SIGNING_PUBLIC_JWK_X ||
        PINNED_RELEASE_PUBKEY_JWK_X
      let keyId = process.env.OPENAGENTS_RELEASE_SIGNING_KID ?? "openagents-release-2026"

      if (!privateJwkD) {
        const defaultEnvFile =
          opts.keyEnvFile ?? path.join(os.homedir(), "work/.secrets/openagents-release-signing.env")
        const loaded = loadReleaseSigningKeyFromEnvFile(defaultEnvFile)
        privateJwkD = loaded.privateJwkD
        publicJwkX = opts.publicJwkX || loaded.publicJwkX
        keyId = loaded.keyId
      }
      effectivePublicJwkX = publicJwkX

      tempBundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-pmu1-bundle-"))
      const bundled = bundlePmu1Ota({
        repoRoot,
        distDir,
        outDir: tempBundleDir,
        generation,
        privateJwkD,
        publicJwkX,
        keyId,
        runtimeFingerprintOverride: runtimeFingerprint
      })
      console.log(
        `[publish-ota] Bundled & signed PMU1 gen=${bundled.manifest.generation} (${Object.keys(bundled.manifest.files).length} files, raw=${(bundled.manifest.totalBytes / 1024).toFixed(1)} KiB, zstd=${(bundled.manifest.totalZstdBytes / 1024).toFixed(1)} KiB, fp=${bundled.manifest.runtimeFingerprint.slice(0, 12)}…)`
      )
      effectiveBundleDir = tempBundleDir
    }

    if (opts.dryRun) {
      const manifest = JSON.parse(
        fs.readFileSync(path.join(effectiveBundleDir, "manifest.pmu1.json"), "utf8")
      )
      const target = opts.gcsBucket
        ? `${opts.gcsBucket.replace(/\/+$/, "")}/${assertValidChannel(opts.channel)}/${manifest.runtimeFingerprint}/latest.pmu1.json`
        : opts.targetUrl || opts.targetDir
      console.log(`[publish-ota] Dry run verified PMU1 gen=${manifest.generation} -> ${target}`)
    } else {
      const res = await publishPmu1Ota({
        bundleDir: effectiveBundleDir,
        targetDir: opts.targetDir,
        targetUrl: opts.targetUrl,
        gcsBucket: opts.gcsBucket,
        channel: opts.channel,
        authBearerToken: process.env.OA_OTA_PUBLISH_TOKEN,
        publicJwkX: effectivePublicJwkX
      })
      console.log(
        `[publish-ota] Published PMU1 gen=${res.generation} (${res.channel}): uploaded=${res.uploadedBlobs}/${res.totalBlobs} blobs (${(res.uploadedBytes / 1024).toFixed(1)} KiB delta, ${res.skippedExistingBlobs} cached)${res.manifestUri ? ` -> ${res.manifestUri}` : ""}`
      )
    }
  } finally {
    if (tempBundleDir) {
      fs.rmSync(tempBundleDir, { recursive: true, force: true })
    }
  }
}
