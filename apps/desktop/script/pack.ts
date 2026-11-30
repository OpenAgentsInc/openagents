// Firm reason: 5 (thin Electron packaging script wrapping electron-builder modeled on OpenCode packages/desktop/script/pack.ts).
import { execFileSync } from "node:child_process"
import { access, cp, mkdir, readdir, rm } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { getCurrentTarget } from "./utils.ts"

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const out = path.resolve(dir, "build")
const target = getCurrentTarget()
const osFlag = target.os === "darwin" ? "mac" : target.os === "win32" ? "win" : "linux"
const createInstaller = process.argv.includes("--installer")

process.chdir(dir)

// Run electron-builder's JS entry with this Node rather than the node_modules/.bin shim: on Windows the
// shim is a .cmd, which Node refuses to spawn without a shell (EINVAL since the CVE-2024-27980 fix).
const builderCli = path.join(dir, "node_modules", "electron-builder", "cli.js")
const runBuilder = (args: ReadonlyArray<string>): void => {
  execFileSync(process.execPath, [builderCli, ...args], { stdio: "inherit" })
}

const flags = [`--${osFlag}`, `--${target.cpu}`, "--publish", "never", "--config", "electron-builder.config.ts"]

await rm("dist", { recursive: true, force: true })
await mkdir(out, { recursive: true })

// `electron-builder.config.ts` embeds `app-update.yml` during `afterPack` (BEFORE macOS codesign
// and BEFORE DMG/ZIP/NSIS/AppImage/deb packaging). Only verify its presence here so signed bundles
// are never mutated post-sign.
async function assertUpdateConfigPresent(resourcesDir: string): Promise<void> {
  const updateConfigPath = path.join(resourcesDir, "app-update.yml")
  try {
    await access(updateConfigPath)
  } catch {
    throw new Error(
      `Expected electron-builder afterPack to embed app-update.yml at ${updateConfigPath}, but it was missing.`
    )
  }
}

if (osFlag === "mac") {
  const args = createInstaller ? flags : [...flags, "--dir", "-c.mac.identity=null"]
  runBuilder(args)
  const parent = path.join(dir, "dist", target.cpu === "arm64" ? "mac-arm64" : "mac")
  const bundles = (await readdir(parent)).filter((f) => f.endsWith(".app"))
  if (bundles.length !== 1) {
    throw new Error(`Expected one .app bundle in ${parent}, found: ${bundles.join(", ")}`)
  }
  const srcApp = path.join(parent, bundles[0]!)
  await assertUpdateConfigPresent(path.join(srcApp, "Contents", "Resources"))
  const destApp = path.join(out, bundles[0]!)
  await rm(destApp, { recursive: true, force: true })
  await cp(srcApp, destApp, { recursive: true, verbatimSymlinks: true })
  console.log(`Packaged macOS Electron app: ${destApp}`)
} else if (osFlag === "win") {
  const args = createInstaller ? flags : [...flags, "--dir"]
  runBuilder(args)
  const unpacked = path.join(
    dir,
    "dist",
    target.cpu === "arm64" ? "win-arm64-unpacked" : "win-unpacked"
  )
  await assertUpdateConfigPresent(path.join(unpacked, "resources"))
  const destWin = path.join(out, `windows-${target.cpu}`)
  await rm(destWin, { recursive: true, force: true })
  await cp(unpacked, destWin, { recursive: true })
  console.log(`Packaged Windows Electron app: ${destWin}`)
} else {
  const args = createInstaller ? flags : [...flags, "--dir"]
  runBuilder(args)
  const distEntries = await readdir(path.join(dir, "dist"))
  const installers = distEntries.filter((f) => /\.(AppImage|deb|rpm)$/.test(f))
  for (const file of installers) {
    await cp(path.join(dir, "dist", file), path.join(out, file))
  }
  const unpacked = path.join(
    dir,
    "dist",
    target.cpu === "arm64" ? "linux-arm64-unpacked" : "linux-unpacked"
  )
  try {
    await assertUpdateConfigPresent(path.join(unpacked, "resources"))
    const destLinux = path.join(out, `linux-${target.cpu}`)
    await rm(destLinux, { recursive: true, force: true })
    await cp(unpacked, destLinux, { recursive: true })
    console.log(`Packaged Linux Electron app: ${destLinux}`)
  } catch (err) {
    if (installers.length === 0) throw err
    console.log(`Packaged Linux installers into ${out}: ${installers.join(", ")}`)
  }
}
