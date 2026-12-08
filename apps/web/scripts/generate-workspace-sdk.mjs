#!/usr/bin/env node
/**
 * Canonical Workspace SDK generator & fail-closed drift verifier (#14561).
 *
 * Exports the full Action Bus catalog (`/api/v1/catalog/export?mode=all`) from the
 * built server (`apps/web/dist/server/index.js`), generates zero-dependency
 * TypeScript and Python 3.11+ SDKs via `apps/web/public/oa-pro.cjs sdk generate`,
 * and validates both with `tsc --noEmit --strict` and `python3 -m py_compile`.
 *
 * Usage:
 *   node scripts/generate-workspace-sdk.mjs          # Export catalog & regenerate SDKs
 *   node scripts/generate-workspace-sdk.mjs --check  # Fail closed on any catalog/SDK drift
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const webRoot = path.resolve(scriptDir, "..")
const repoRoot = path.resolve(webRoot, "../..")
const sdkRoot = path.join(repoRoot, "packages/workspace-sdk")
const genRoot = path.join(sdkRoot, "Generated")
const catalogOutPath = path.join(genRoot, "catalog.json")
const tsOutDir = path.join(genRoot, "ts")
const pyOutDir = path.join(genRoot, "py")
const oaProCjs = path.join(webRoot, "public/oa-pro.cjs")
const builtServerEntry = path.join(webRoot, "dist/server/index.js")
const tscBin = path.join(repoRoot, "node_modules/.bin/tsc")

const args = new Set(process.argv.slice(2))
const checkOnly = args.has("--check")

const stableSortJson = (value) => {
  if (Array.isArray(value)) return value.map(stableSortJson)
  if (value && typeof value === "object") {
    const out = {}
    for (const k of Object.keys(value).sort()) {
      out[k] = stableSortJson(value[k])
    }
    return out
  }
  return value
}

const exportLiveCatalogJson = async () => {
  if (!fs.existsSync(builtServerEntry)) {
    throw new Error(
      `Missing built server bundle at ${path.relative(repoRoot, builtServerEntry)}. Run 'pnpm --dir apps/web build' first.`
    )
  }
  const mod = await import(pathToFileURL(builtServerEntry).href)
  try {
    const res = await mod.handler(
      new Request("http://127.0.0.1/api/v1/catalog/export?mode=all", {
        method: "GET",
        headers: { accept: "application/json" }
      })
    )
    if (res.status !== 200) {
      const bodyText = await res.text()
      throw new Error(`Catalog export failed with HTTP ${res.status}: ${bodyText.slice(0, 240)}`)
    }
    const payload = await res.json()
    const rawActions = Array.isArray(payload?.actions) ? payload.actions : []
    if (rawActions.length < 200) {
      throw new Error(
        `Unexpectedly small catalog export (${rawActions.length} actions); expected 262+ actions.`
      )
    }
    const sortedActions = [...rawActions]
      .map(stableSortJson)
      .sort((a, b) => {
        const na = String(a?.name ?? "")
        const nb = String(b?.name ?? "")
        if (na !== nb) return na < nb ? -1 : 1
        return Number(a?.version ?? 1) - Number(b?.version ?? 1)
      })
    const canonical = {
      catalogMode: "all",
      count: sortedActions.length,
      actions: sortedActions
    }
    return {
      count: sortedActions.length,
      jsonText: `${JSON.stringify(canonical, null, 2)}\n`
    }
  } finally {
    if (typeof mod.dispose === "function") {
      await mod.dispose()
    }
  }
}

const runOaProSdk = (lang, catalogPath, outDir, isCheck) => {
  if (!fs.existsSync(oaProCjs)) {
    throw new Error(
      `Missing standalone CLI at ${path.relative(repoRoot, oaProCjs)}. Run 'pnpm --dir apps/web build:standalone' first.`
    )
  }
  const cliArgs = [
    oaProCjs,
    "sdk",
    "generate",
    "--lang",
    lang,
    "--catalog",
    catalogPath,
    "--out",
    outDir,
    ...(isCheck ? ["--check"] : [])
  ]
  execFileSync(process.execPath, cliArgs, {
    cwd: repoRoot,
    stdio: "pipe",
    encoding: "utf8",
    timeout: 60_000
  })
}

const main = async () => {
  const exported = await exportLiveCatalogJson()

  if (checkOnly) {
    if (!fs.existsSync(catalogOutPath)) {
      throw new Error(
        `SDK drift: missing committed catalog at ${path.relative(repoRoot, catalogOutPath)}. Run 'pnpm --dir apps/web generate:sdk'.`
      )
    }
    const committedCatalog = fs.readFileSync(catalogOutPath, "utf8")
    if (committedCatalog !== exported.jsonText) {
      throw new Error(
        `Catalog drift detected (${exported.count} live actions vs committed ${path.relative(repoRoot, catalogOutPath)}). Run 'pnpm --dir apps/web generate:sdk' and commit the updated SDK.`
      )
    }
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-sdk-check-"))
    const tmpCatalog = path.join(tmpDir, "catalog.json")
    try {
      fs.writeFileSync(tmpCatalog, exported.jsonText, "utf8")
      runOaProSdk("ts", tmpCatalog, tsOutDir, true)
      runOaProSdk("py", tmpCatalog, pyOutDir, true)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  } else {
    fs.mkdirSync(tsOutDir, { recursive: true })
    fs.mkdirSync(pyOutDir, { recursive: true })
    fs.writeFileSync(catalogOutPath, exported.jsonText, "utf8")
    runOaProSdk("ts", catalogOutPath, tsOutDir, false)
    runOaProSdk("py", catalogOutPath, pyOutDir, false)
  }

  // Strict compile validation for both generated zero-dep SDKs
  execFileSync(tscBin, ["--noEmit", "-p", path.join(sdkRoot, "tsconfig.json")], {
    cwd: repoRoot,
    stdio: "pipe",
    encoding: "utf8",
    timeout: 60_000
  })
  execFileSync("python3", ["-m", "py_compile", path.join(pyOutDir, "workspace_client.py")], {
    cwd: repoRoot,
    stdio: "pipe",
    encoding: "utf8",
    timeout: 30_000
  })
  fs.rmSync(path.join(pyOutDir, "__pycache__"), { recursive: true, force: true })

  const modeLabel = checkOnly ? "check:sdk passed" : "generate:sdk completed"
  process.stdout.write(
    `${modeLabel} (${exported.count} actions; ts strict tsc + python3 py_compile clean)\n`
  )
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    process.stderr.write(`generate-workspace-sdk error: ${err instanceof Error ? err.message : String(err)}\n`)
    process.exit(1)
  })
