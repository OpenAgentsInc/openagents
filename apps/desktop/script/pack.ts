// Firm reason: 5 (thin Electron packaging script wrapping electron-builder modeled on OpenCode packages/desktop/script/pack.ts).
import { execFileSync } from "node:child_process"
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { getConfig } from "../electron-builder.config.ts"
import { getCurrentTarget } from "./utils.ts"

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const out = path.resolve(dir, "build")
const target = getCurrentTarget()
const osFlag = target.os === "darwin" ? "mac" : target.os === "win32" ? "win" : "linux"
const createInstaller = process.argv.includes("--installer")

process.chdir(dir)

const builderBin = path.join(
  dir,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "electron-builder.cmd" : "electron-builder"
)

const flags = [`--${osFlag}`, `--${target.cpu}`, "--publish", "never", "--config", "electron-builder.config.ts"]

await rm("dist", { recursive: true, force: true })
await mkdir(out, { recursive: true })

async function writeUpdateConfig(resourcesDir: string): Promise<void> {
  const cfg = getConfig()
  const publish = cfg.publish as { provider: string; url: string; channel: string }
  const pkg = JSON.parse(await readFile(path.join(dir, "package.json"), "utf8")) as { name: string }
  const cacheDirName = `${pkg.name.replace(/[/\\:*?"<>|]/g, "").toLowerCase()}-updater`
  await writeFile(
    path.join(resourcesDir, "app-update.yml"),
    [
      `provider: ${publish.provider}`,
      `url: ${publish.url}`,
      `channel: ${publish.channel}`,
      `updaterCacheDirName: '${cacheDirName}'`
    ].join("\n") + "\n",
    "utf8"
  )
}

if (osFlag === "mac") {
  const args = createInstaller ? flags : [...flags, "--dir", "-c.mac.identity=null"]
  execFileSync(builderBin, args, { stdio: "inherit" })
  const parent = path.join(dir, "dist", target.cpu === "arm64" ? "mac-arm64" : "mac")
  const bundles = (await readdir(parent)).filter((f) => f.endsWith(".app"))
  if (bundles.length !== 1) {
    throw new Error(`Expected one .app bundle in ${parent}, found: ${bundles.join(", ")}`)
  }
  const srcApp = path.join(parent, bundles[0]!)
  await writeUpdateConfig(path.join(srcApp, "Contents", "Resources"))
  const destApp = path.join(out, bundles[0]!)
  await rm(destApp, { recursive: true, force: true })
  await cp(srcApp, destApp, { recursive: true, verbatimSymlinks: true })
  console.log(`Packaged macOS Electron app: ${destApp}`)
} else if (osFlag === "win") {
  const args = createInstaller ? flags : [...flags, "--dir"]
  execFileSync(builderBin, args, { stdio: "inherit" })
  const unpacked = path.join(
    dir,
    "dist",
    target.cpu === "arm64" ? "win-arm64-unpacked" : "win-unpacked"
  )
  await writeUpdateConfig(path.join(unpacked, "resources"))
  const destWin = path.join(out, `windows-${target.cpu}`)
  await rm(destWin, { recursive: true, force: true })
  await cp(unpacked, destWin, { recursive: true })
  console.log(`Packaged Windows Electron app: ${destWin}`)
} else {
  const args = createInstaller ? flags : [...flags, "--dir"]
  execFileSync(builderBin, args, { stdio: "inherit" })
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
    await writeUpdateConfig(path.join(unpacked, "resources"))
    const destLinux = path.join(out, `linux-${target.cpu}`)
    await rm(destLinux, { recursive: true, force: true })
    await cp(unpacked, destLinux, { recursive: true })
    console.log(`Packaged Linux Electron app: ${destLinux}`)
  } catch {
    console.log(`Packaged Linux installers into ${out}: ${installers.join(", ")}`)
  }
}
