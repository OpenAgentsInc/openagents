#!/usr/bin/env bun
/**
 * Publish Psionic Code npm packages in dependency-safe order:
 *   1. Platform optionalDependencies (`@openagentsinc/psionic-code-<os>-<arch>`)
 *   2. Scoped meta-package (`@openagentsinc/psionic-code`)
 *   3. Unscoped alias wrapper (`psionic-code`)
 *
 * Prerelease versions (e.g. `0.2.0-rc.1`, `0.2.0-beta.1`) automatically default to
 * their prerelease dist-tag (`rc`, `beta`, etc.) and refuse `--tag latest` unless
 * `--allow-prerelease-latest` is explicitly supplied.
 *
 * Usage:
 *   bun apps/psionic-code/scripts/publish-npm.ts [--dist-dir dist/npm] [--dry-run] [--tag <dist-tag>] [--allow-prerelease-latest]
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { PLATFORM_TARGETS } from "./build-npm.ts"

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(SCRIPT_DIR, "..")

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

export interface PublishCliOptions {
  readonly distDir: string
  readonly dryRun: boolean
  readonly explicitTag: string | undefined
  readonly allowPrereleaseLatest: boolean
}

export function parsePublishArgs(argv: readonly string[]): PublishCliOptions {
  let distDir = path.join(APP_DIR, "dist", "npm")
  let dryRun = false
  let explicitTag: string | undefined
  let allowPrereleaseLatest = false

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
    }
  }

  return { distDir, dryRun, explicitTag, allowPrereleaseLatest }
}

async function runPublish(): Promise<void> {
  const { distDir, dryRun, explicitTag, allowPrereleaseLatest } = parsePublishArgs(
    process.argv.slice(2)
  )

  const PKG_JSON = JSON.parse(fs.readFileSync(path.join(APP_DIR, "package.json"), "utf8")) as {
    readonly version: string
  }

  let tag: string
  try {
    tag = resolvePublishDistTag(PKG_JSON.version, explicitTag, allowPrereleaseLatest)
  } catch (err) {
    console.error(`[publish-npm] ERROR: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
  console.log(`[publish-npm] target version v${PKG_JSON.version} -> npm dist-tag '${tag}'`)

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

  // Enforce v0.2 4-layer local-Psionic purity receipt before publishing any package
  const purityReceiptPath = path.join(distDir, "purity-receipt.json")
  if (!fs.existsSync(purityReceiptPath)) {
    console.error(
      `[publish-npm] ERROR: Missing v0.2 purity receipt at '${purityReceiptPath}'.\n` +
        "Run `pnpm --dir apps/psionic-code build:npm` (local-psionic profile) to generate and verify purity-receipt.json before publishing."
    )
    process.exit(1)
  }
  try {
    const receipt = JSON.parse(fs.readFileSync(purityReceiptPath, "utf8")) as {
      readonly ok?: boolean
      readonly version?: string
      readonly profile?: string
    }
    if (
      receipt.ok !== true ||
      receipt.profile !== "local-psionic" ||
      receipt.version !== PKG_JSON.version
    ) {
      console.error(
        `[publish-npm] ERROR: Invalid or stale purity-receipt.json (ok=${String(receipt.ok)}, profile=${String(receipt.profile)}, receipt.version=${String(receipt.version)}, package.version=${PKG_JSON.version}).\n` +
          "Re-run `pnpm --dir apps/psionic-code build:npm` for the current package version before publishing."
      )
      process.exit(1)
    }
    console.log(
      `[publish-npm] verified passing purity-receipt.json for v${receipt.version} (${receipt.profile})`
    )
  } catch (err) {
    console.error(
      `[publish-npm] ERROR: Failed to parse '${purityReceiptPath}': ${err instanceof Error ? err.message : String(err)}`
    )
    process.exit(1)
  }

  const platformTargets = PLATFORM_TARGETS.map((t) => ({
    label: `${t.npmName}@${PKG_JSON.version}`,
    npmName: t.npmName,
    tarballUrl: `https://registry.npmjs.org/${t.npmName}/-/psionic-code-${t.slug}-${PKG_JSON.version}.tgz`,
    tgz: path.join(distDir, `openagentsinc-psionic-code-${t.slug}-${PKG_JSON.version}.tgz`),
    dir: path.join(distDir, `psionic-code-${t.slug}`)
  }))

  const metaTargets = [
    {
      label: `@openagentsinc/psionic-code@${PKG_JSON.version}`,
      npmName: "@openagentsinc/psionic-code",
      tarballUrl: `https://registry.npmjs.org/@openagentsinc/psionic-code/-/psionic-code-${PKG_JSON.version}.tgz`,
      tgz: path.join(distDir, `openagentsinc-psionic-code-${PKG_JSON.version}.tgz`),
      dir: path.join(distDir, "scoped-psionic-code")
    },
    {
      label: `psionic-code@${PKG_JSON.version}`,
      npmName: "psionic-code",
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

  function publishOne(target: { label: string; tgz: string; dir: string }): void {
    const useTgz = fs.existsSync(target.tgz)
    const args = useTgz
      ? ["publish", target.tgz, "--access", "public", "--tag", tag]
      : ["publish", "--access", "public", "--tag", tag]
    if (dryRun) args.push("--dry-run")
    console.log(
      `\n[publish-npm] ${dryRun ? "(dry-run) " : ""}publishing ${target.label} (tag=${tag})…`
    )
    try {
      execFileSync("npm", args, { cwd: useTgz ? distDir : target.dir, stdio: "inherit" })
    } catch (err) {
      // Re-check if npm already accepted/staged this exact version (e.g. retrying after CDN propagation)
      if (!dryRun) {
        try {
          execFileSync("npm", ["view", target.label, "version"], { stdio: "ignore" })
          console.log(`[publish-npm] ${target.label} is already published on npm; continuing.`)
          return
        } catch {
          // Not published yet; surface original error unless already staged in async queue
        }
      }
      throw err
    }
  }

  async function waitForAllTarballsLive(
    targets: ReadonlyArray<{ label: string; tarballUrl: string }>,
    timeoutMs = 12 * 60_000
  ): Promise<void> {
    const pending = new Map(targets.map((t) => [t.label, t.tarballUrl]))
    const deadline = Date.now() + timeoutMs
    while (pending.size > 0 && Date.now() < deadline) {
      for (const [label, url] of [...pending.entries()]) {
        try {
          const res = await fetch(url, { method: "HEAD" })
          if (res.status === 200) {
            const len = res.headers.get("content-length")
            console.log(`[publish-npm] verified HTTP 200 ${label} (${len ?? "?"} bytes)`)
            pending.delete(label)
          }
        } catch {
          // transient error, retry
        }
      }
      if (pending.size > 0) {
        console.log(
          `[publish-npm] waiting for ${pending.size} tarball(s) to finish npm async publish: ${[...pending.keys()].join(", ")}`
        )
        await new Promise((r) => setTimeout(r, 15_000))
      }
    }
    if (pending.size > 0) {
      console.error(
        `[publish-npm] ERROR: ${pending.size} tarball(s) still not HTTP 200 after ${Math.round(timeoutMs / 1000)}s: ${[...pending.keys()].join(", ")}\n` +
          `Aborting BEFORE publishing dependent meta-packages so '${tag}' stays intact.`
      )
      process.exit(1)
    }
  }

  // Phase 1: publish all platform optionalDependencies first so npm scans them in parallel.
  for (const target of existingPlatform) {
    try {
      publishOne(target)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.warn(
        `[publish-npm] publish returned non-zero for ${target.label} (${msg}); checking if already staged in npm queue…`
      )
    }
  }

  // Phase 2: gate meta-package publish on ALL platform tarballs returning HTTP 200.
  if (!dryRun && existingPlatform.length > 0) {
    await waitForAllTarballsLive(existingPlatform)
  }

  // Phase 3: publish meta-packages sequentially in dependency order so the unscoped
  // `psionic-code` wrapper is NEVER published until `@openagentsinc/psionic-code`
  // is already HTTP 200 live on npm (prevents ETARGET races on fresh `npx` runs).
  for (const target of existingMeta) {
    publishOne(target)
    if (!dryRun) {
      await waitForAllTarballsLive([target], 12 * 60_000)
    }
  }

  const installHint = tag === "latest" ? "npx psionic-code" : `npx psionic-code@${tag}`
  console.log(
    `\n[publish-npm] ${dryRun ? "Dry-run verified" : "Published"} ${existingPlatform.length + existingMeta.length} package(s) cleanly (v${PKG_JSON.version}, tag=${tag}; install via \`${installHint}\`).`
  )
}

const isDirectExecution =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isDirectExecution) {
  await runPublish()
}
