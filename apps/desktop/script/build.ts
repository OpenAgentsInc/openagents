// Firm reason: 5 (thin Electron build script wrapping electron-vite build and bundle verification).
import { execFileSync } from "node:child_process"
import { stat } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
process.chdir(dir)

const bin = path.join(
  dir,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "electron-vite.cmd" : "electron-vite"
)

execFileSync(bin, ["build"], { stdio: "inherit" })

for (const rel of ["out/main/index.js", "out/preload/index.cjs", "out/renderer/index.html"]) {
  const full = path.join(dir, rel)
  const info = await stat(full)
  if (!info.isFile() || info.size === 0) {
    throw new Error(`Expected non-empty Electron bundle output at ${full}`)
  }
}

console.log(`Built OpenAgents Electron bundles into ${path.join(dir, "out")}`)
