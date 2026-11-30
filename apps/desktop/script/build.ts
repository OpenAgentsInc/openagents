// Firm reason: 5 (thin Electron build script wrapping electron-vite build and bundle verification).
import { execFileSync } from "node:child_process"
import { stat } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { stagePsionic } from "./stage-psionic.ts"

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
process.chdir(dir)

// Run electron-vite's JS entry with this Node rather than the node_modules/.bin shim: on Windows the
// shim is a .cmd, which Node refuses to spawn without a shell (EINVAL since the CVE-2024-27980 fix).
const bin = path.join(dir, "node_modules", "electron-vite", "bin", "electron-vite.js")

execFileSync(process.execPath, [bin, "build"], { stdio: "inherit" })

for (const rel of ["out/main/index.js", "out/preload/index.cjs", "out/renderer/index.html"]) {
  const full = path.join(dir, rel)
  const info = await stat(full)
  if (!info.isFile() || info.size === 0) {
    throw new Error(`Expected non-empty Electron bundle output at ${full}`)
  }
}

// Stage platform-appropriate Psionic sidecar binaries & kernels into resources/psionic/<os>-<cpu>/
// (skipped cleanly when OA_SKIP_PSIONIC=1 for fast UI-only iteration).
stagePsionic({ desktopDir: dir })

console.log(`Built OpenAgents Electron bundles into ${path.join(dir, "out")}`)
