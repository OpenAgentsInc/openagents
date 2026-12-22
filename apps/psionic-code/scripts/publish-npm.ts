#!/usr/bin/env bun
/**
 * Zero-downtime atomic publish for Psionic Code npm packages:
 *
 *   NEVER publishes directly to a live dist-tag (`latest` or `rc`), because npm
 *   flips dist-tags immediately while large binary tarballs remain 404 in npm's
 *   async security scan queue for 2–10+ minutes.
 *
 *   Instead, every release executes a 5-phase staging -> verify -> promote pipeline:
 *     1. Stage all platform optionalDependencies (`@openagentsinc/psionic-code-<os>-<arch>`)
 *        under `--tag staging` (live `latest`/`rc` remain 100% untouched on previous version).
 *     2. Gate on EVERY platform tarball returning HTTP 200 AND its abbreviated install
 *        packument (`Accept: application/vnd.npm.install-v1+json`) containing `version`.
 *     3. Stage `@openagentsinc/psionic-code` under `--tag staging` -> verify HTTP 200 +
 *        packument -> stage `psionic-code` under `--tag staging` -> verify HTTP 200 + packument.
 *     4. Run a real cold-cache `npx --yes psionic-code@<version> --version` smoke check
 *        against live npm BEFORE flipping the live dist-tag.
 *     5. Atomically promote bottom-up (`npm dist-tag add ... <tag>`) with `psionic-code`
 *        flipped LAST, then remove the temporary `staging` dist-tag.
 *
 * Prerelease versions (e.g. `0.2.0-rc.2`) auto-default to their prerelease dist-tag (`rc`)
 * and refuse `--tag latest` unless `--allow-prerelease-latest` is explicitly supplied.
 *
 * Usage:
 *   bun apps/psionic-code/scripts/publish-npm.ts [--dist-dir dist/npm] [--dry-run] [--tag <dist-tag>] [--allow-prerelease-latest] [--skip-smoke]
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { PLATFORM_TARGETS } from "./build-npm.ts"

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(SCRIPT_DIR, "..")

export const STAGING_DIST_TAG = "staging"
export const DEFAULT_RELEASE_BUCKET_PREFIX = "gs://openagentsgemini-cli-releases/psionic-code"

export function isPrereleaseVersion(version: string): boolean {
  return version.includes("-")
}

export function inferDefaultDistTag(version: string): string {
  const dashIdx = version.indexOf("-")
  if (dashIdx === -1) return "latest"
  const prerelease = version.slice(dashIdx + 1)
  const match = /^([a-zA-Z]+)/.exec(prerelease)
  return match ? match[1]!.toLowerCase() : "next"
}

export function resolvePublishDistTag(
  version: string,
  explicitTag: string | undefined,
  allowPrereleaseLatest = false
): string {
  const trimmed = explicitTag?.trim()
  const resolved = trimmed && trimmed.length > 0 ? trimmed : inferDefaultDistTag(version)
  if (isPrereleaseVersion(version) && resolved === "latest" && !allowPrereleaseLatest) {
    const suggested = inferDefaultDistTag(version)
    throw new Error(
      `Refusing to publish prerelease version '${version}' to dist-tag 'latest'. ` +
        `Use '--tag ${suggested}' (or omit '--tag' to auto-select '${suggested}'), ` +
        "or pass '--allow-prerelease-latest' if you genuinely want to move 'latest'."
    )
  }
  return resolved
}

export function formatPackageRegistryUrl(npmName: string): string {
  // npm registry expects scoped names URL-encoded (`@openagentsinc%2Fpsionic-code`) or unencoded;
  // encoding `/` works universally across npm and mirrors.
  const encoded = npmName.startsWith("@") ? npmName.replace("/", "%2F") : npmName
  return `https://registry.npmjs.org/${encoded}`
}

export function isPackumentVersionReady(packumentJson: unknown, version: string): boolean {
  if (!packumentJson || typeof packumentJson !== "object") return false
  const versions = (packumentJson as { readonly versions?: unknown }).versions
  if (!versions || typeof versions !== "object") return false
  return Object.prototype.hasOwnProperty.call(versions, version)
}

export interface PublishTarget {
  readonly label: string
  readonly npmName: string
  readonly version: string
  readonly registryUrl: string
  readonly tarballUrl: string
  readonly tgz: string
  readonly dir: string
}

export interface PublishPlan {
  readonly targetTag: string
  readonly uploadTag: string
  readonly needsPromotion: boolean
  readonly stageOrder: ReadonlyArray<string>
  readonly promoteOrder: ReadonlyArray<string>
}

export function buildPublishPlan(
  version: string,
  explicitTag: string | undefined,
  platformNames: ReadonlyArray<string>,
  metaNames: ReadonlyArray<string>,
  allowPrereleaseLatest = false
): PublishPlan {
  const targetTag = resolvePublishDistTag(version, explicitTag, allowPrereleaseLatest)
  const needsPromotion = targetTag !== STAGING_DIST_TAG
  const uploadTag = needsPromotion ? STAGING_DIST_TAG : targetTag
  // Bottom-up order: platform packages first, scoped meta second, unscoped `psionic-code` LAST.
  const orderedNames = [...platformNames, ...metaNames]
  return {
    targetTag,
    uploadTag,
    needsPromotion,
    stageOrder: orderedNames,
    promoteOrder: needsPromotion ? orderedNames : []
  }
}

export interface PublishCliOptions {
  readonly distDir: string
  readonly dryRun: boolean
  readonly explicitTag: string | undefined
  readonly allowPrereleaseLatest: boolean
  readonly skipSmoke: boolean
  readonly skipReleaseManifest: boolean
  readonly releaseBucketPrefix: string
}

export function parsePublishArgs(argv: readonly string[]): PublishCliOptions {
  let distDir = path.join(APP_DIR, "dist", "npm")
  let dryRun = false
  let explicitTag: string | undefined
  let allowPrereleaseLatest = false
  let skipSmoke = false
  let skipReleaseManifest = false
  let releaseBucketPrefix =
    process.env["PSIONIC_RELEASE_BUCKET_PREFIX"]?.trim() || DEFAULT_RELEASE_BUCKET_PREFIX

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    if (arg === "--dist-dir" && argv[i + 1]) {
      distDir = path.resolve(argv[i + 1]!)
      i += 1
    } else if (arg.startsWith("--dist-dir=")) {
      distDir = path.resolve(arg.slice("--dist-dir=".length))
    } else if (arg === "--dry-run") {
      dryRun = true
    } else if (arg === "--tag" && argv[i + 1]) {
      explicitTag = argv[i + 1]!
      i += 1
    } else if (arg.startsWith("--tag=")) {
      explicitTag = arg.slice("--tag=".length)
    } else if (arg === "--allow-prerelease-latest") {
      allowPrereleaseLatest = true
    } else if (arg === "--skip-smoke") {
      skipSmoke = true
    } else if (arg === "--skip-release-manifest") {
      skipReleaseManifest = true
    } else if (arg === "--release-bucket" && argv[i + 1]) {
      releaseBucketPrefix = argv[i + 1]!.replace(/\/+$/, "")
      i += 1
    } else if (arg.startsWith("--release-bucket=")) {
      releaseBucketPrefix = arg.slice("--release-bucket=".length).replace(/\/+$/, "")
    }
  }

  return {
    distDir,
    dryRun,
    explicitTag,
    allowPrereleaseLatest,
    skipSmoke,
    skipReleaseManifest,
    releaseBucketPrefix
  }
}

export function publishReleaseManifestToGcs(options: {
  readonly distDir: string
  readonly version: string
  readonly releaseBucketPrefix: string
  readonly dryRun: boolean
}): boolean {
  const checksumsPath = path.join(options.distDir, "checksums.json")
  if (!fs.existsSync(checksumsPath)) {
    return false
  }
  const bucketPrefix = options.releaseBucketPrefix.replace(/\/+$/, "")
  const versionPrefix = `${bucketPrefix}/v${options.version}`
  const releasesDir = path.join(options.distDir, "releases")
  const artifactFiles = fs.existsSync(releasesDir)
    ? fs
        .readdirSync(releasesDir)
        .filter((f) => !f.startsWith("."))
        .map((f) => path.join(releasesDir, f))
    : []

  if (options.dryRun) {
    console.log(
      `[publish-npm] (dry-run) would upload ${artifactFiles.length} binary artifact(s) + checksums.json to ${versionPrefix}/ and update ${bucketPrefix}/latest.json`
    )
    return true
  }

  for (const filePath of artifactFiles) {
    const dest = `${versionPrefix}/${path.basename(filePath)}`
    console.log(`[publish-npm] uploading release binary ${path.basename(filePath)} -> ${dest}…`)
    execFileSync(
      "gcloud",
      [
        "storage",
        "cp",
        "--cache-control=public, max-age=31536000, immutable",
        filePath,
        dest
      ],
      { stdio: "inherit" }
    )
  }

  const versionedManifestDest = `${versionPrefix}/checksums.json`
  console.log(`[publish-npm] uploading versioned manifest -> ${versionedManifestDest}…`)
  execFileSync(
    "gcloud",
    [
      "storage",
      "cp",
      "--content-type=application/json",
      "--cache-control=public, max-age=300",
      checksumsPath,
      versionedManifestDest
    ],
    { stdio: "inherit" }
  )

  const latestManifestDest = `${bucketPrefix}/latest.json`
  console.log(`[publish-npm] updating latest release manifest -> ${latestManifestDest}…`)
  execFileSync(
    "gcloud",
    [
      "storage",
      "cp",
      "--content-type=application/json",
      "--cache-control=public, max-age=60",
      checksumsPath,
      latestManifestDest
    ],
    { stdio: "inherit" }
  )
  return true
}

async function isTargetReadyOnNpm(target: PublishTarget): Promise<{
  readonly tarballOk: boolean
  readonly packumentOk: boolean
  readonly contentLength: string | null
}> {
  let tarballOk = false
  let contentLength: string | null = null
  try {
    const res = await fetch(target.tarballUrl, {
      method: "HEAD",
      headers: { "cache-control": "no-cache" }
    })
    if (res.status === 200) {
      tarballOk = true
      contentLength = res.headers.get("content-length")
    }
  } catch {
    // transient network error
  }

  let packumentOk = false
  if (tarballOk) {
    try {
      const res = await fetch(target.registryUrl, {
        method: "GET",
        headers: {
          accept: "application/vnd.npm.install-v1+json",
          "cache-control": "no-cache"
        }
      })
      if (res.status === 200) {
        const json = (await res.json()) as unknown
        packumentOk = isPackumentVersionReady(json, target.version)
      }
    } catch {
      // transient network error
    }
  }

  return { tarballOk, packumentOk, contentLength }
}

async function waitForAllPackagesLive(
  targets: ReadonlyArray<PublishTarget>,
  targetTag: string,
  timeoutMs = 25 * 60_000
): Promise<void> {
  const pending = new Map(targets.map((t) => [t.label, t]))
  const deadline = Date.now() + timeoutMs
  while (pending.size > 0 && Date.now() < deadline) {
    for (const [label, target] of [...pending.entries()]) {
      const status = await isTargetReadyOnNpm(target)
      if (status.tarballOk && status.packumentOk) {
        console.log(
          `[publish-npm] verified HTTP 200 tarball + install packument for ${label} (${status.contentLength ?? "?"} bytes)`
        )
        pending.delete(label)
      }
    }
    if (pending.size > 0) {
      console.log(
        `[publish-npm] waiting for ${pending.size} package(s) to clear npm async scan & packument CDN: ${[...pending.keys()].join(", ")}`
      )
      await new Promise((r) => setTimeout(r, 15_000))
    }
  }
  if (pending.size > 0) {
    console.error(
      `[publish-npm] ERROR: ${pending.size} package(s) still not live after ${Math.round(timeoutMs / 1000)}s: ${[...pending.keys()].join(", ")}\n` +
        `Aborting BEFORE promoting dist-tag '${targetTag}' so existing users stay on the previous working release.`
    )
    process.exit(1)
  }
}

async function verifyExactVersionInstallable(version: string, targetTag: string): Promise<void> {
  const maxAttempts = 5
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), "oa-publish-smoke-"))
    try {
      console.log(
        `[publish-npm] pre-promotion cold-cache smoke check (attempt ${attempt}/${maxAttempts}): npx --yes psionic-code@${version} --version`
      )
      const out = execFileSync("npx", ["--yes", `psionic-code@${version}`, "--version"], {
        encoding: "utf8",
        timeout: 90_000,
        env: {
          ...process.env,
          npm_config_cache: tmpCache,
          npm_config_prefer_online: "true"
        },
        stdio: ["ignore", "pipe", "pipe"]
      }).trim()
      if (out.includes(version)) {
        console.log(`[publish-npm] pre-promotion smoke PASSED: ${out}`)
        return
      }
      console.warn(
        `[publish-npm] pre-promotion smoke returned unexpected output '${out}' (expected '${version}')`
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.warn(`[publish-npm] pre-promotion smoke attempt ${attempt} failed: ${msg}`)
    } finally {
      fs.rmSync(tmpCache, { recursive: true, force: true })
    }
    if (attempt < maxAttempts) {
      await new Promise((r) => setTimeout(r, 15_000))
    }
  }
  console.error(
    `[publish-npm] ERROR: Cold-cache install of 'psionic-code@${version}' failed after ${maxAttempts} attempts.\n` +
      `Aborting BEFORE promoting dist-tag '${targetTag}' so existing users remain safely on the previous working release.`
  )
  process.exit(1)
}

async function runPublish(): Promise<void> {
  const {
    distDir,
    dryRun,
    explicitTag,
    allowPrereleaseLatest,
    skipSmoke,
    skipReleaseManifest,
    releaseBucketPrefix
  } = parsePublishArgs(process.argv.slice(2))

  const PKG_JSON = JSON.parse(fs.readFileSync(path.join(APP_DIR, "package.json"), "utf8")) as {
    readonly version: string
  }

  let targetTag: string
  try {
    targetTag = resolvePublishDistTag(PKG_JSON.version, explicitTag, allowPrereleaseLatest)
  } catch (err) {
    console.error(`[publish-npm] ERROR: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }

  const needsPromotion = targetTag !== STAGING_DIST_TAG
  const uploadTag = needsPromotion ? STAGING_DIST_TAG : targetTag
  console.log(
    `[publish-npm] zero-downtime rollout for v${PKG_JSON.version}: stage under '${uploadTag}'${
      needsPromotion ? ` -> verify -> atomically promote '${targetTag}'` : ""
    }`
  )

  if (!dryRun) {
    try {
      const who = execFileSync("npm", ["whoami"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"]
      }).trim()
      console.log(`[publish-npm] authenticated to npm as '${who}'`)
    } catch {
      console.error(
        "[publish-npm] ERROR: Not authenticated to npm.\n" +
          "Run `npm login` (or set NPM_TOKEN in ~/.npmrc) with publish access to `@openagentsinc` and `psionic-code`, then re-run."
      )
      process.exit(1)
    }
  }

  // Enforce passing v0.3 cloud receipt OR v0.2 local-Psionic purity receipt before publishing
  const cloudReceiptPath = path.join(distDir, "cloud-receipt.json")
  const purityReceiptPath = path.join(distDir, "purity-receipt.json")
  const activeReceiptPath = fs.existsSync(cloudReceiptPath)
    ? cloudReceiptPath
    : fs.existsSync(purityReceiptPath)
      ? purityReceiptPath
      : null
  if (!activeReceiptPath) {
    console.error(
      `[publish-npm] ERROR: Missing release verification receipt at '${cloudReceiptPath}' or '${purityReceiptPath}'.\n` +
        "Run `pnpm --dir apps/psionic-code build:npm -- --all-targets --pack` to generate and verify a receipt before publishing."
    )
    process.exit(1)
  }
  try {
    const receipt = JSON.parse(fs.readFileSync(activeReceiptPath, "utf8")) as {
      readonly ok?: boolean
      readonly version?: string
      readonly profile?: string
    }
    const validProfile = receipt.profile === "cloud" || receipt.profile === "local-psionic"
    if (receipt.ok !== true || !validProfile || receipt.version !== PKG_JSON.version) {
      console.error(
        `[publish-npm] ERROR: Invalid or stale receipt '${path.basename(activeReceiptPath)}' (ok=${String(receipt.ok)}, profile=${String(receipt.profile)}, receipt.version=${String(receipt.version)}, package.version=${PKG_JSON.version}).\n` +
          "Re-run `pnpm --dir apps/psionic-code build:npm` for the current package version before publishing."
      )
      process.exit(1)
    }
    console.log(
      `[publish-npm] verified passing ${path.basename(activeReceiptPath)} for v${receipt.version} (${receipt.profile})`
    )
  } catch (err) {
    console.error(
      `[publish-npm] ERROR: Failed to parse '${activeReceiptPath}': ${err instanceof Error ? err.message : String(err)}`
    )
    process.exit(1)
  }

  const platformTargets: ReadonlyArray<PublishTarget> = PLATFORM_TARGETS.map((t) => ({
    label: `${t.npmName}@${PKG_JSON.version}`,
    npmName: t.npmName,
    version: PKG_JSON.version,
    registryUrl: formatPackageRegistryUrl(t.npmName),
    tarballUrl: `https://registry.npmjs.org/${t.npmName}/-/psionic-code-${t.slug}-${PKG_JSON.version}.tgz`,
    tgz: path.join(distDir, `openagentsinc-psionic-code-${t.slug}-${PKG_JSON.version}.tgz`),
    dir: path.join(distDir, `psionic-code-${t.slug}`)
  }))

  const metaTargets: ReadonlyArray<PublishTarget> = [
    {
      label: `@openagentsinc/psionic-code@${PKG_JSON.version}`,
      npmName: "@openagentsinc/psionic-code",
      version: PKG_JSON.version,
      registryUrl: formatPackageRegistryUrl("@openagentsinc/psionic-code"),
      tarballUrl: `https://registry.npmjs.org/@openagentsinc/psionic-code/-/psionic-code-${PKG_JSON.version}.tgz`,
      tgz: path.join(distDir, `openagentsinc-psionic-code-${PKG_JSON.version}.tgz`),
      dir: path.join(distDir, "scoped-psionic-code")
    },
    {
      label: `psionic-code@${PKG_JSON.version}`,
      npmName: "psionic-code",
      version: PKG_JSON.version,
      registryUrl: formatPackageRegistryUrl("psionic-code"),
      tarballUrl: `https://registry.npmjs.org/psionic-code/-/psionic-code-${PKG_JSON.version}.tgz`,
      tgz: path.join(distDir, `psionic-code-${PKG_JSON.version}.tgz`),
      dir: path.join(distDir, "psionic-code")
    }
  ]

  const existingPlatform = platformTargets.filter(
    (t) => fs.existsSync(t.tgz) || fs.existsSync(path.join(t.dir, "package.json"))
  )
  const existingMeta = metaTargets.filter(
    (t) => fs.existsSync(t.tgz) || fs.existsSync(path.join(t.dir, "package.json"))
  )
  if (existingPlatform.length + existingMeta.length === 0) {
    console.error(
      `[publish-npm] No staged packages or tarballs found under ${distDir}. Run build-npm.ts --all-targets --pack first.`
    )
    process.exit(1)
  }

  async function stageOne(target: PublishTarget): Promise<void> {
    if (!dryRun) {
      const existing = await isTargetReadyOnNpm(target)
      if (existing.tarballOk && existing.packumentOk) {
        console.log(
          `[publish-npm] ${target.label} already live on npm (${existing.contentLength ?? "?"} bytes); skipping upload.`
        )
        return
      }
    }
    const useTgz = fs.existsSync(target.tgz)
    const args = useTgz
      ? ["publish", target.tgz, "--access", "public", "--tag", uploadTag]
      : ["publish", "--access", "public", "--tag", uploadTag]
    if (dryRun) args.push("--dry-run")
    console.log(
      `\n[publish-npm] ${dryRun ? "(dry-run) " : ""}staging ${target.label} (tag=${uploadTag})…`
    )
    try {
      execFileSync("npm", args, { cwd: useTgz ? distDir : target.dir, stdio: "inherit" })
    } catch (err) {
      if (!dryRun) {
        try {
          execFileSync("npm", ["view", target.label, "version"], { stdio: "ignore" })
          console.log(`[publish-npm] ${target.label} is already published on npm; continuing.`)
          return
        } catch {
          // Not published yet; surface error unless queued asynchronously
        }
      }
      throw err
    }
  }

  function promoteOne(target: PublishTarget): void {
    if (dryRun) {
      console.log(`[publish-npm] (dry-run) would run: npm dist-tag add ${target.label} ${targetTag}`)
      return
    }
    console.log(`[publish-npm] promoting ${target.label} -> dist-tag '${targetTag}'…`)
    execFileSync("npm", ["dist-tag", "add", target.label, targetTag], { stdio: "inherit" })
  }

  function cleanupStagingTag(target: PublishTarget): void {
    if (dryRun || !needsPromotion) return
    try {
      execFileSync("npm", ["dist-tag", "rm", target.npmName, STAGING_DIST_TAG], {
        stdio: "ignore"
      })
    } catch {
      // Best-effort cleanup if staging tag was already removed
    }
  }

  // Phase 1: Stage all platform optionalDependencies under `--tag staging` so live
  // `latest`/`rc` remain 100% intact while npm scans large binary tarballs in parallel.
  for (const target of existingPlatform) {
    try {
      await stageOne(target)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.warn(
        `[publish-npm] stage returned non-zero for ${target.label} (${msg}); checking if already queued on npm…`
      )
    }
  }

  // Phase 2: Gate meta-package staging on ALL platform tarballs + packuments being live.
  if (!dryRun && existingPlatform.length > 0) {
    await waitForAllPackagesLive(existingPlatform, targetTag)
  }

  // Phase 3: Stage scoped `@openagentsinc/psionic-code` then unscoped `psionic-code`
  // sequentially under `--tag staging`, waiting for each tarball + packument to go live.
  for (const target of existingMeta) {
    try {
      await stageOne(target)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.warn(
        `[publish-npm] stage returned non-zero for ${target.label} (${msg}); checking if already queued on npm…`
      )
    }
    if (!dryRun) {
      await waitForAllPackagesLive([target], targetTag)
    }
  }

  // Phase 4: Verify a real cold-cache `npx --yes psionic-code@<version> --version`
  // succeeds against live npm BEFORE flipping `latest`/`rc` for users.
  const hasUnscopedAlias = existingMeta.some((t) => t.npmName === "psionic-code")
  if (!dryRun && !skipSmoke && hasUnscopedAlias) {
    await verifyExactVersionInstallable(PKG_JSON.version, targetTag)
  }

  // Phase 5: Atomically promote dist-tags bottom-up (platform -> scoped -> unscoped LAST),
  // then clean up the temporary `staging` tag.
  const allTargets = [...existingPlatform, ...existingMeta]
  if (needsPromotion) {
    for (const target of allTargets) {
      promoteOne(target)
    }
    for (const target of allTargets) {
      cleanupStagingTag(target)
    }
  }

  // Phase 6: Sync release binary artifacts + `latest.json` manifest to releases.openagents.com
  // (`gs://openagentsgemini-cli-releases/psionic-code/`) when `build-npm.ts --emit-checksums` was run.
  if (!skipReleaseManifest) {
    publishReleaseManifestToGcs({
      distDir,
      version: PKG_JSON.version,
      releaseBucketPrefix,
      dryRun
    })
  }

  const installHint = targetTag === "latest" ? "npx psionic-code" : `npx psionic-code@${targetTag}`
  console.log(
    `\n[publish-npm] ${dryRun ? "Dry-run verified" : "Published & atomically promoted"} ${allTargets.length} package(s) cleanly (v${PKG_JSON.version}, tag=${targetTag}; install via \`${installHint}\`).`
  )
}

const isDirectExecution =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isDirectExecution) {
  await runPublish()
}
