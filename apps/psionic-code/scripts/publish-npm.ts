#!/usr/bin/env bun
/**
 * Publish Psionic Code npm packages in dependency-safe order:
 *   1. Platform optionalDependencies (`@openagentsinc/psionic-code-<os>-<arch>`)
 *   2. Scoped meta-package (`@openagentsinc/psionic-code`)
 *   3. Unscoped alias wrapper (`psionic-code`)
 *
 * Usage:
 *   bun apps/psionic-code/scripts/publish-npm.ts [--dist-dir dist/npm] [--dry-run] [--tag latest]
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { PLATFORM_TARGETS } from "./build-npm.ts"

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(SCRIPT_DIR, "..")

let distDir = path.join(APP_DIR, "dist", "npm")
let dryRun = false
let tag = "latest"

for (let i = 0; i < process.argv.length; i += 1) {
  const arg = process.argv[i]
  if (arg === "--dist-dir" && process.argv[i + 1]) {
    distDir = path.resolve(process.argv[i + 1]!)
    i += 1
  } else if (arg === "--dry-run") {
    dryRun = true
  } else if (arg === "--tag" && process.argv[i + 1]) {
    tag = process.argv[i + 1]!
    i += 1
  }
}

if (!dryRun) {
  try {
    const who = execFileSync("npm", ["whoami"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
    console.log(`[publish-npm] authenticated to npm as '${who}'`)
  } catch {
    console.error(
      "[publish-npm] ERROR: Not authenticated to npm.\n" +
        "Run `npm login` (or set NPM_TOKEN in ~/.npmrc) with publish access to `@openagentsinc` and `psionic-code`, then re-run."
    )
    process.exit(1)
  }
}

const PKG_JSON = JSON.parse(fs.readFileSync(path.join(APP_DIR, "package.json"), "utf8")) as {
  readonly version: string
}

const orderedTargets = [
  ...PLATFORM_TARGETS.map((t) => ({
    label: `${t.npmName}@${PKG_JSON.version}`,
    tgz: path.join(distDir, `openagentsinc-psionic-code-${t.slug}-${PKG_JSON.version}.tgz`),
    dir: path.join(distDir, `psionic-code-${t.slug}`)
  })),
  {
    label: `@openagentsinc/psionic-code@${PKG_JSON.version}`,
    tgz: path.join(distDir, `openagentsinc-psionic-code-${PKG_JSON.version}.tgz`),
    dir: path.join(distDir, "scoped-psionic-code")
  },
  {
    label: `psionic-code@${PKG_JSON.version}`,
    tgz: path.join(distDir, `psionic-code-${PKG_JSON.version}.tgz`),
    dir: path.join(distDir, "psionic-code")
  }
]

const existingTargets = orderedTargets.filter(
  (t) => fs.existsSync(t.tgz) || fs.existsSync(path.join(t.dir, "package.json"))
)
if (existingTargets.length === 0) {
  console.error(`[publish-npm] No staged packages or tarballs found under ${distDir}. Run build-npm.ts --all-targets --pack first.`)
  process.exit(1)
}

for (const target of existingTargets) {
  const useTgz = fs.existsSync(target.tgz)
  const args = useTgz
    ? ["publish", target.tgz, "--access", "public", "--tag", tag]
    : ["publish", "--access", "public", "--tag", tag]
  if (dryRun) args.push("--dry-run")
  console.log(`\n[publish-npm] ${dryRun ? "(dry-run) " : ""}publishing ${target.label}…`)
  execFileSync("npm", args, { cwd: useTgz ? distDir : target.dir, stdio: "inherit" })
}

console.log(`\n[publish-npm] ${dryRun ? "Dry-run verified" : "Published"} ${existingTargets.length} package(s) cleanly.`)
