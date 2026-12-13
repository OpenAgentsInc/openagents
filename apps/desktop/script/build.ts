// Firm reason: 5 (thin Electron build script wrapping electron-vite main/preload build and copying apps/web/dist/app offline fallback snapshot).
import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { cp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { stagePsionic } from "./stage-psionic.ts"
import {
  resolveDesktopVersion,
  resolveGitCommitSha,
  resolveIsDevBuild
} from "./utils.ts"
import { buildDesktopRendererCsp } from "../src/main/windows/csp.ts"

const PRODUCTION_RENDERER_CSP_META = buildDesktopRendererCsp({ forMeta: true })

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const webDir = path.resolve(dir, "../web")
const repoRoot = path.resolve(dir, "../..")
process.chdir(dir)

// 0. Ensure dist-exporting workspace packages are built on clean clones/worktrees before Rolldown bundles Desktop.
const pnpmCmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm"
for (const [pkgName, markerRel] of [
  ["effect-3d", path.join("dist", "sim.js")],
  ["effect-acp", path.join("dist", "index.js")],
  ["voice", path.join("dist", "index.js")]
] as const) {
  const pkgDir = path.join(repoRoot, "packages", pkgName)
  if (existsSync(path.join(pkgDir, "package.json")) && !existsSync(path.join(pkgDir, markerRel))) {
    execFileSync(pnpmCmd, ["--dir", pkgDir, "build"], { stdio: "inherit" })
  }
}

// 1. Build Electron main + preload bundles via electron-vite (no duplicate Vite/Tailwind renderer build).
const bin = path.join(dir, "node_modules", "electron-vite", "bin", "electron-vite.js")
execFileSync(process.execPath, [bin, "build"], { stdio: "inherit" })

// 2. Build canonical apps/web/dist/app bundle and copy into apps/desktop/out/renderer/ as offline fallback.
const rawChannel = process.env.OA_CHANNEL ?? "prod"
const channel =
  rawChannel === "local" || rawChannel === "dev" || rawChannel === "beta" || rawChannel === "prod"
    ? rawChannel
    : "prod"
const version = resolveDesktopVersion(dir)
const commit = resolveGitCommitSha(dir)
const isDevBuild = resolveIsDevBuild({ channel, command: "build", cwd: dir })
const vpBinName = process.platform === "win32" ? "vp.cmd" : "vp"
const vpCandidates = [
  path.join(webDir, "node_modules", ".bin", vpBinName),
  path.join(repoRoot, "node_modules", ".bin", vpBinName)
]
const vpBin = vpCandidates.find((candidate) => existsSync(candidate))
const viteBin = path.join(webDir, "node_modules", "vite", "bin", "vite.js")
const appEnv: NodeJS.ProcessEnv = {
  ...process.env,
  VITE_OA_CHANNEL: channel,
  VITE_OA_BUILD_VERSION: version,
  VITE_OA_BUILD_COMMIT: commit,
  VITE_OA_BUILD_CHANNEL: isDevBuild ? "dev" : "production",
  VITE_OA_IS_DEV_BUILD: isDevBuild ? "true" : "false"
}
if (vpBin) {
  execFileSync(vpBin, ["build", "--config", "vite.app.config.ts"], {
    cwd: webDir,
    env: appEnv,
    stdio: "inherit"
  })
} else {
  execFileSync(process.execPath, [viteBin, "build", "--config", "vite.app.config.ts"], {
    cwd: webDir,
    env: appEnv,
    stdio: "inherit"
  })
}
execFileSync(process.execPath, ["scripts/build-app.mjs"], {
  cwd: webDir,
  env: appEnv,
  stdio: "inherit"
})

const appDistDir = path.join(webDir, "dist", "app")
const outRendererDir = path.join(dir, "out", "renderer")
await rm(outRendererDir, { recursive: true, force: true })
await mkdir(outRendererDir, { recursive: true })
await cp(appDistDir, outRendererDir, { recursive: true })

// Inject strict production CSP meta into offline fallback index.html if not already present.
const rendererIndexPath = path.join(outRendererDir, "index.html")
const rawHtml = await readFile(rendererIndexPath, "utf8")
if (!rawHtml.includes('http-equiv="Content-Security-Policy"')) {
  const withCsp = rawHtml.replace(
    "<head>",
    `<head>\n    <meta http-equiv="Content-Security-Policy" content="${PRODUCTION_RENDERER_CSP_META}" />`
  )
  await writeFile(rendererIndexPath, withCsp, "utf8")
}

// Copy Service Worker script alongside offline snapshot if present.
const swSrc = path.join(webDir, "public", "sw.js")
try {
  await stat(swSrc)
  await cp(swSrc, path.join(outRendererDir, "sw.js"))
} catch {
  // optional
}

// Copy built GameBuilder web bundle into out/renderer/gamebuilder/ when present.
const gameBuilderDistDir = path.join(repoRoot, "apps", "gamebuilder", "dist", "web")
if (existsSync(path.join(gameBuilderDistDir, "index.html"))) {
  const outGameBuilderDir = path.join(outRendererDir, "gamebuilder")
  await rm(outGameBuilderDir, { recursive: true, force: true })
  await mkdir(outGameBuilderDir, { recursive: true })
  await cp(gameBuilderDistDir, outGameBuilderDir, { recursive: true })
}

for (const rel of ["out/main/index.js", "out/preload/index.cjs", "out/renderer/index.html"]) {
  const full = path.join(dir, rel)
  const info = await stat(full)
  if (!info.isFile() || info.size === 0) {
    throw new Error(`Expected non-empty Electron bundle output at ${full}`)
  }
}

// 3. Stage platform-appropriate Psionic sidecar binaries & kernels into resources/psionic/<os>-<cpu>/
// (skipped cleanly when OA_SKIP_PSIONIC=1 for fast UI-only iteration).
stagePsionic({ desktopDir: dir })

console.log(`Built OpenAgents Electron bundles into ${path.join(dir, "out")}`)
