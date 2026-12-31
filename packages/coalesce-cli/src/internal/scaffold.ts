/**
 * `effuse new <name> [--fullstack | --api]` Scaffolder & Reusable Project Generator.
 *
 * Supports:
 *   1. Fetching `.tar.gz` starter archives from `EFFUSE_CLI_REPOSITORIES` (HTTP/HTTPS, JSON index,
 *      local `.tar.gz`, or local directory) via `tarGz.ts`, OR offline copy from bundled
 *      `packages/server-core/templates/starter/`.
 *   2. Interactive preset selection in human TTY mode (`EFFUSE_FORCE_TTY=1` or `stdin.isTTY`),
 *      while skipping 100% of interactive prompts in coding-agent / `--json` mode.
 *   3. Tailoring `package.json` (`effuse.preset`, scripts) for `fullstack` or `api`.
 *   4. Generating `.env` from `.env.example` with a fresh cryptographic `APP_KEY=base64:<32 random bytes>`.
 *   5. Ensuring `AGENTS.md`, `CLAUDE.md` symlink, and all 9 `.agents/skills/*` (`docs-path.mjs`),
 *      linking/installing dependencies, and running an initial `tsc --noEmit` + boot validation pass.
 */
import { execFileSync } from "node:child_process"
import * as crypto from "node:crypto"
import * as fs from "node:fs"
import { createRequire } from "node:module"
import * as path from "node:path"
import * as readline from "node:readline"
import { fileURLToPath } from "node:url"
import { decodeSingleAppKey } from "@openagentsinc/server-core/server"
import type { CliSession } from "./agentMode.ts"
import { resolveOfflineDocsDir } from "./docsCmd.ts"
import { loadEffuseProjectApp } from "./runner.ts"
import { extractTarGzBuffer } from "./tarGz.ts"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

export const EFFUSE_PRESETS = ["fullstack", "api"] as const
export type EffusePreset = (typeof EFFUSE_PRESETS)[number]

export const REQUIRED_EFFUSE_SKILLS = [
  "writing-effuse-apps",
  "effuse-pages-and-ssr",
  "effuse-services-and-layers",
  "effuse-ai-agents",
  "database-and-models",
  "validation-and-auth",
  "queues-and-workflows",
  "testing-effuse-apps",
  "upgrading-effuse"
] as const

export function isEffusePreset(value: string): value is EffusePreset {
  return (EFFUSE_PRESETS as ReadonlyArray<string>).includes(value)
}

export function generateFreshAppKey(): string {
  return `base64:${crypto.randomBytes(32).toString("base64")}`
}

function resolveBundledStarterDir(): string {
  const candidates: Array<string> = []
  const cliPkgPath = path.resolve(__dirname, "../package.json")
  if (fs.existsSync(cliPkgPath)) {
    try {
      const req = createRequire(cliPkgPath)
      const effusePkg = req.resolve("@openagentsinc/server-core/package.json")
      candidates.push(path.join(path.dirname(effusePkg), "templates", "starter"))
    } catch {
      // Fall through
    }
  }
  candidates.push(path.resolve(__dirname, "../../effuse/templates/starter"))

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "package.json"))) {
      return dir
    }
  }
  throw new Error(
    `Could not locate bundled Effuse starter template. Checked: ${candidates.join(", ")}`
  )
}

function copyDirectoryRecursive(srcDir: string, destDir: string): void {
  fs.mkdirSync(destDir, { recursive: true })
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git" || entry.name === ".DS_Store") {
      continue
    }
    const srcPath = path.join(srcDir, entry.name)
    const destPath = path.join(destDir, entry.name)
    if (entry.isSymbolicLink()) {
      const linkTarget = fs.readlinkSync(srcPath)
      if (!path.isAbsolute(linkTarget) && !linkTarget.includes("..")) {
        try {
          fs.rmSync(destPath, { force: true })
        } catch {
          // Ignore
        }
        fs.symlinkSync(linkTarget, destPath)
      }
    } else if (entry.isDirectory()) {
      copyDirectoryRecursive(srcPath, destPath)
    } else if (entry.isFile()) {
      const stat = fs.statSync(srcPath)
      fs.copyFileSync(srcPath, destPath)
      if ((stat.mode & 0o111) !== 0) {
        fs.chmodSync(destPath, 0o755)
      }
    }
  }
}

async function fetchStarterFromRepositorySource(
  source: string,
  preset: string,
  targetDir: string,
  onLog?: ((msg: string) => void) | undefined
): Promise<{
  readonly sourceKind: "http_tarball" | "local_tarball" | "local_dir"
  readonly sourceUrl: string
}> {
  const trimmed = source.trim()
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    const fetchBytes = async (url: string): Promise<Response> =>
      fetch(url, {
        redirect: "follow",
        signal: AbortSignal.timeout(15_000)
      })

    let activeUrl = trimmed
    let resp = await fetchBytes(activeUrl)
    if (resp.status === 404) {
      const parsed = new URL(activeUrl)
      if (parsed.pathname === "/" || parsed.pathname === "") {
        const fallbackUrl = `${activeUrl.replace(/\/+$/, "")}/starter.tar.gz`
        const retryResp = await fetchBytes(fallbackUrl)
        if (retryResp.ok) {
          activeUrl = fallbackUrl
          resp = retryResp
        }
      }
    }

    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} fetching starter repository from ${activeUrl}`)
    }

    const rawBytes = new Uint8Array(await resp.arrayBuffer())
    if (rawBytes.byteLength >= 2 && rawBytes[0] === 0x1f && rawBytes[1] === 0x8b) {
      onLog?.(`Extracting starter .tar.gz from ${activeUrl}`)
      extractTarGzBuffer(rawBytes, targetDir)
      return { sourceKind: "http_tarball", sourceUrl: activeUrl }
    }

    const text = new TextDecoder().decode(rawBytes).trim()
    if (text.startsWith("{")) {
      const indexJson = JSON.parse(text) as Record<string, unknown>
      const candidateUrl =
        (typeof indexJson[preset] === "string" ? (indexJson[preset] as string) : undefined) ??
        (typeof indexJson["starter"] === "string" ? (indexJson["starter"] as string) : undefined) ??
        (typeof indexJson["tarball"] === "string" ? (indexJson["tarball"] as string) : undefined) ??
        (typeof indexJson["url"] === "string" ? (indexJson["url"] as string) : undefined)
      if (!candidateUrl) {
        throw new Error(`Repository JSON index at ${activeUrl} did not include a tarball URL.`)
      }
      const resolvedTarUrl = new URL(candidateUrl, activeUrl).toString()
      const tarResp = await fetchBytes(resolvedTarUrl)
      if (!tarResp.ok) {
        throw new Error(`HTTP ${tarResp.status} fetching starter tarball ${resolvedTarUrl}`)
      }
      const tarBytes = new Uint8Array(await tarResp.arrayBuffer())
      extractTarGzBuffer(tarBytes, targetDir)
      return { sourceKind: "http_tarball", sourceUrl: resolvedTarUrl }
    }

    throw new Error(`Unsupported starter payload from ${activeUrl} (expected .tar.gz archive).`)
  }

  const resolvedLocal = path.resolve(trimmed)
  if (!fs.existsSync(resolvedLocal)) {
    throw new Error(`Starter repository path does not exist: ${resolvedLocal}`)
  }
  const stat = fs.statSync(resolvedLocal)
  if (stat.isFile()) {
    const bytes = fs.readFileSync(resolvedLocal)
    extractTarGzBuffer(bytes, targetDir)
    return { sourceKind: "local_tarball", sourceUrl: resolvedLocal }
  }
  copyDirectoryRecursive(resolvedLocal, targetDir)
  return { sourceKind: "local_dir", sourceUrl: resolvedLocal }
}

async function promptPresetInteractively(
  session: CliSession,
  stdin: NodeJS.ReadableStream = process.stdin
): Promise<EffusePreset> {
  session.stdout.write("Preset (fullstack, api) [fullstack]: ")
  return new Promise<EffusePreset>((resolve) => {
    let settled = false
    const finish = (choice: EffusePreset) => {
      if (settled) return
      settled = true
      clearTimeout(guardTimer)
      try {
        rl.close()
      } catch {
        // Ignore close errors
      }
      resolve(choice)
    }

    const rl = readline.createInterface({
      input: stdin,
      terminal: false
    })

    const guardTimer = setTimeout(() => {
      finish("fullstack")
    }, 5_000)
    guardTimer.unref?.()

    rl.once("line", (line) => {
      const cleaned = line.trim().toLowerCase()
      if (isEffusePreset(cleaned)) {
        finish(cleaned)
      } else {
        finish("fullstack")
      }
    })
    rl.once("close", () => finish("fullstack"))
    rl.once("error", () => finish("fullstack"))
  })
}

function toPackageSlug(rawName: string): string {
  const base = path.basename(rawName.trim())
  const slug = base
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
  return slug.length > 0 ? slug : "effuse-app"
}

function toDisplayAppName(slug: string): string {
  return slug
    .split(/[-_.]+/)
    .filter((s) => s.length > 0)
    .map((s) => s[0]!.toUpperCase() + s.slice(1))
    .join(" ")
}

function tailorEffuseAppFiles(params: {
  readonly targetDir: string
  readonly slug: string
  readonly appDisplayName: string
  readonly preset: EffusePreset
}): void {
  const { targetDir, slug, appDisplayName, preset } = params

  // Update default fallback name in bootstrap/app.ts
  const bootstrapPath = path.join(targetDir, "bootstrap", "app.ts")
  if (fs.existsSync(bootstrapPath)) {
    const rawBootstrap = fs.readFileSync(bootstrapPath, "utf8")
    const updatedBootstrap = rawBootstrap.replace(
      /process\.env\["APP_NAME"\] \?\? "[^"]*"/,
      `process.env["APP_NAME"] ?? ${JSON.stringify(appDisplayName)}`
    )
    fs.writeFileSync(bootstrapPath, updatedBootstrap, "utf8")
  }

  // If `--api` preset is chosen, switch `/` in web.ts to a JSON API root status endpoint while keeping `/api/v1/chirps`!
  if (preset === "api") {
    const webRoutesPath = path.join(targetDir, "src", "routes", "web.ts")
    fs.mkdirSync(path.dirname(webRoutesPath), { recursive: true })
    fs.writeFileSync(
      webRoutesPath,
      `import { EffuseResponse, type EffuseRouter } from "@openagentsinc/server-core/server"

export function registerWebRoutes(router: EffuseRouter): void {
  router.get("/", () =>
    EffuseResponse.json({
      ok: true,
      service: ${JSON.stringify(slug)},
      preset: "api"
    })
  )
}
`,
      "utf8"
    )
  }

  const pkgPath = path.join(targetDir, "package.json")
  const raw = fs.existsSync(pkgPath)
    ? (JSON.parse(fs.readFileSync(pkgPath, "utf8")) as Record<string, unknown>)
    : {}
  const existingScripts =
    typeof raw["scripts"] === "object" && raw["scripts"] !== null
      ? (raw["scripts"] as Record<string, string>)
      : {}

  const tailoredScripts: Record<string, string> = {
    ...existingScripts,
    dev: existingScripts["dev"] ?? "effuse dev",
    build: existingScripts["build"] ?? "effuse build",
    check: "tsc --noEmit -p tsconfig.json",
    test: "vitest run --config vitest.config.ts --maxWorkers=4",
    migrate: "effuse migrate",
    "docs:path": "node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs"
  }

  const nextPkg = {
    ...raw,
    name: slug,
    version: typeof raw["version"] === "string" ? raw["version"] : "0.1.0",
    private: true,
    type: "module",
    description: `Effuse ${preset} application powered by Effect 4.2.0 and @openagentsinc/effuse.`,
    effuse: {
      preset
    },
    scripts: tailoredScripts
  }

  fs.writeFileSync(pkgPath, `${JSON.stringify(nextPkg, null, 2)}\n`, "utf8")
}

function generateDotEnvFromExample(params: {
  readonly targetDir: string
  readonly appDisplayName: string
}): string {
  const examplePath = path.join(params.targetDir, ".env.example")
  const dotEnvPath = path.join(params.targetDir, ".env")
  const appKey = generateFreshAppKey()
  if (decodeSingleAppKey(appKey) === null) {
    throw new Error("Generated APP_KEY failed 32-byte key verification.")
  }

  const template = fs.existsSync(examplePath)
    ? fs.readFileSync(examplePath, "utf8")
    : `APP_NAME="Effuse Starter"\nAPP_ENV=local\nAPP_KEY=\nAPP_URL=http://localhost:3000\nDB_CONNECTION=sqlite\nDB_DATABASE=database/database.sqlite\nQUEUE_CONNECTION=database\nOPENAGENTS_API_BASE=https://openagents.com/api/v1\nOPENAGENTS_API_KEY=\n`

  let updated = template
    .replace(/^APP_NAME=.*$/m, `APP_NAME=${JSON.stringify(params.appDisplayName)}`)
    .replace(/^APP_KEY=.*$/m, `APP_KEY=${appKey}`)

  if (!/^APP_KEY=/m.test(updated)) {
    updated = `APP_KEY=${appKey}\n${updated}`
  }

  fs.writeFileSync(dotEnvPath, updated.endsWith("\n") ? updated : `${updated}\n`, "utf8")
  return appKey
}

function ensureSkillsAndDocsAssets(
  targetDir: string,
  bundledStarterDir: string,
  requiredSkills: ReadonlyArray<string>,
  docsSkillFolder: string
): number {
  for (const docFile of ["AGENTS.md", ".env.example"]) {
    const dest = path.join(targetDir, docFile)
    const src = path.join(bundledStarterDir, docFile)
    if (!fs.existsSync(dest) && fs.existsSync(src)) {
      fs.copyFileSync(src, dest)
    }
  }

  // Ensure CLAUDE.md is symlinked to AGENTS.md
  const claudeDest = path.join(targetDir, "CLAUDE.md")
  try {
    fs.rmSync(claudeDest, { force: true })
    fs.symlinkSync("AGENTS.md", claudeDest)
  } catch {
    const agentsDest = path.join(targetDir, "AGENTS.md")
    if (fs.existsSync(agentsDest)) {
      fs.copyFileSync(agentsDest, claudeDest)
    }
  }

  const skillsRoot = path.join(targetDir, ".agents", "skills")
  const bundledSkillsRoot = path.join(bundledStarterDir, ".agents", "skills")
  fs.mkdirSync(skillsRoot, { recursive: true })

  for (const skillName of requiredSkills) {
    const destSkillDir = path.join(skillsRoot, skillName)
    const srcSkillDir = path.join(bundledSkillsRoot, skillName)
    if (!fs.existsSync(path.join(destSkillDir, "SKILL.md")) && fs.existsSync(srcSkillDir)) {
      copyDirectoryRecursive(srcSkillDir, destSkillDir)
    }
  }

  const docsScript = path.join(skillsRoot, docsSkillFolder, "scripts", "docs-path.mjs")
  if (fs.existsSync(docsScript)) {
    fs.chmodSync(docsScript, 0o755)
  }

  const presentSkills = fs
    .readdirSync(skillsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(skillsRoot, d.name, "SKILL.md")))
  return presentSkills.length
}

function findMonorepoWorkspaceRoot(): string | null {
  const candidate = path.resolve(__dirname, "../../..")
  if (
    fs.existsSync(path.join(candidate, "pnpm-workspace.yaml")) &&
    fs.existsSync(path.join(candidate, "packages", "server-core", "package.json"))
  ) {
    return candidate
  }
  return null
}

function symlinkIfExists(targetPath: string, linkPath: string): boolean {
  if (!fs.existsSync(targetPath)) return false
  fs.mkdirSync(path.dirname(linkPath), { recursive: true })
  try {
    fs.rmSync(linkPath, { recursive: true, force: true })
  } catch {
    // Ignore
  }
  const realTarget = fs.realpathSync(targetPath)
  fs.symlinkSync(realTarget, linkPath, "dir")
  return true
}

function symlinkBinIfExists(binSource: string, binDest: string): void {
  if (!fs.existsSync(binSource)) return
  fs.mkdirSync(path.dirname(binDest), { recursive: true })
  try {
    fs.rmSync(binDest, { force: true })
  } catch {
    // Ignore
  }
  fs.symlinkSync(fs.realpathSync(binSource), binDest)
}

export function linkEffuseWorkspaceNodeModules(
  targetDir: string,
  workspaceRoot: string,
  extraWorkspacePackages: ReadonlyArray<{
    readonly pkgName: string
    readonly workspaceSubdir: string
  }> = []
): void {
  const nm = path.join(targetDir, "node_modules")
  fs.mkdirSync(nm, { recursive: true })

  symlinkIfExists(
    path.join(workspaceRoot, "packages", "server-core"),
    path.join(nm, "@openagentsinc", "server-core")
  )
  symlinkIfExists(
    path.join(workspaceRoot, "packages", "effuse-cli"),
    path.join(nm, "@openagentsinc", "effuse-cli")
  )
  for (const extra of extraWorkspacePackages) {
    symlinkIfExists(
      path.join(workspaceRoot, extra.workspaceSubdir),
      path.join(nm, ...extra.pkgName.split("/"))
    )
  }

  const depSearchBases = [
    path.join(workspaceRoot, "packages", "effuse-cli", "node_modules"),
    path.join(workspaceRoot, "packages", "server-core", "node_modules"),
    path.join(workspaceRoot, "node_modules")
  ]

  const thirdPartyDeps = [
    "effect",
    "@effect/vitest",
    "@anomaly/tear",
    "@types/node",
    "typescript",
    "vitest"
  ]

  for (const dep of thirdPartyDeps) {
    const dest = path.join(nm, ...dep.split("/"))
    for (const base of depSearchBases) {
      const candidate = path.join(base, ...dep.split("/"))
      if (symlinkIfExists(candidate, dest)) {
        break
      }
    }
  }

  for (const binName of ["tsc", "vitest", "vp"]) {
    for (const base of depSearchBases) {
      const binSrc = path.join(base, ".bin", binName)
      if (fs.existsSync(binSrc)) {
        symlinkBinIfExists(binSrc, path.join(nm, ".bin", binName))
        break
      }
    }
  }
  symlinkBinIfExists(
    path.resolve(__dirname, "../bin/effuse.mjs"),
    path.join(nm, ".bin", "effuse")
  )
}

export interface ScaffoldEffuseProjectOptions {
  readonly name: string
  readonly cwd: string
  readonly preset?: EffusePreset | undefined
  readonly noInstall?: boolean | undefined
  readonly force?: boolean | undefined
  readonly repositoriesEnvVar?: string | undefined
  readonly linkNodeModulesEnvVar?: string | undefined
  readonly forcePnpmInstallEnvVar?: string | undefined
  readonly bundledStarterDir?: string | undefined
  readonly requiredSkills?: ReadonlyArray<string> | undefined
  readonly docsSkillFolder?: string | undefined
  readonly docsPackageName?: string | undefined
  readonly docsEnvVarName?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly onLog?: ((message: string) => void) | undefined
  readonly onLogRaw?: ((chunk: string) => void) | undefined
  readonly customizeFiles?:
    | ((ctx: {
        readonly targetDir: string
        readonly slug: string
        readonly appDisplayName: string
        readonly preset: string
      }) => void)
    | undefined
  readonly linkNodeModules?:
    | ((targetDir: string, workspaceRoot: string) => void)
    | undefined
}

export interface ScaffoldEffuseProjectResult {
  readonly name: string
  readonly path: string
  readonly preset: string
  readonly appKey: string
  readonly skillsCount: number
  readonly installMode: "skipped" | "linked" | "pnpm"
  readonly typechecked: boolean
  readonly sourceKind: "bundled" | "http_tarball" | "local_tarball" | "local_dir"
  readonly source: string
  readonly docsPath: string | null
}

export async function scaffoldEffuseProject(
  options: ScaffoldEffuseProjectOptions
): Promise<ScaffoldEffuseProjectResult> {
  const env = options.env ?? process.env
  const preset = options.preset ?? "fullstack"
  const targetDir = path.resolve(options.cwd, options.name)

  if (fs.existsSync(targetDir)) {
    const entries = fs.readdirSync(targetDir)
    if (entries.length > 0 && !options.force) {
      throw new Error(`Target directory already exists and is not empty: ${targetDir}`)
    }
  }
  fs.mkdirSync(targetDir, { recursive: true })

  const bundledStarterDir = options.bundledStarterDir ?? resolveBundledStarterDir()
  const reposEnvKey = options.repositoriesEnvVar ?? "EFFUSE_CLI_REPOSITORIES"
  const rawRepos = env[reposEnvKey]?.trim() ?? ""
  let templateSource = bundledStarterDir
  let templateSourceKind: "bundled" | "http_tarball" | "local_tarball" | "local_dir" = "bundled"

  if (rawRepos.length > 0) {
    const repoCandidates = rawRepos
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
    let lastErr: unknown = null
    let fetched = false
    for (const candidate of repoCandidates) {
      try {
        const res = await fetchStarterFromRepositorySource(
          candidate,
          preset,
          targetDir,
          options.onLog
        )
        templateSource = res.sourceUrl
        templateSourceKind = res.sourceKind
        fetched = true
        break
      } catch (err) {
        lastErr = err
      }
    }
    if (!fetched) {
      throw lastErr instanceof Error
        ? lastErr
        : new Error(`Failed fetching starter template from ${reposEnvKey}="${rawRepos}"`)
    }
  } else {
    options.onLog?.(`Copying offline starter template from ${bundledStarterDir}`)
    copyDirectoryRecursive(bundledStarterDir, targetDir)
  }

  const slug = toPackageSlug(options.name)
  const appDisplayName = toDisplayAppName(slug)
  const requiredSkills = options.requiredSkills ?? REQUIRED_EFFUSE_SKILLS
  const docsSkillFolder = options.docsSkillFolder ?? "writing-effuse-apps"
  const skillsCount = ensureSkillsAndDocsAssets(
    targetDir,
    bundledStarterDir,
    requiredSkills,
    docsSkillFolder
  )

  if (options.customizeFiles) {
    options.customizeFiles({ targetDir, slug, appDisplayName, preset })
  } else {
    tailorEffuseAppFiles({ targetDir, slug, appDisplayName, preset })
  }

  const appKey = generateDotEnvFromExample({ targetDir, appDisplayName })

  let installMode: "skipped" | "linked" | "pnpm" = "skipped"
  let typechecked = false
  const linkEnvKey = options.linkNodeModulesEnvVar ?? "EFFUSE_CLI_LINK_NODE_MODULES"
  const forcePnpmKey = options.forcePnpmInstallEnvVar ?? "EFFUSE_CLI_FORCE_PNPM_INSTALL"
  const linkEnv = env[linkEnvKey]?.trim()
  const monorepoRoot = findMonorepoWorkspaceRoot()
  const doLink = options.linkNodeModules ?? linkEffuseWorkspaceNodeModules

  if (!options.noInstall) {
    if (linkEnv && linkEnv !== "0" && linkEnv !== "false") {
      const linkRoot =
        linkEnv === "1" || linkEnv === "true" || linkEnv === "auto"
          ? monorepoRoot
          : path.resolve(options.cwd, linkEnv)
      if (!linkRoot || !fs.existsSync(linkRoot)) {
        throw new Error(`${linkEnvKey}="${linkEnv}" could not resolve a valid workspace root.`)
      }
      options.onLog?.(`Linking workspace node_modules from ${linkRoot}`)
      doLink(targetDir, linkRoot)
      installMode = "linked"
    } else if (monorepoRoot !== null && env[forcePnpmKey] !== "1") {
      options.onLog?.(`Linking local workspace node_modules from ${monorepoRoot}`)
      doLink(targetDir, monorepoRoot)
      installMode = "linked"
    } else {
      options.onLog?.("Installing dependencies with pnpm install --prefer-offline")
      const installOut = execFileSync("pnpm", ["install", "--prefer-offline"], {
        cwd: targetDir,
        encoding: "utf8",
        timeout: 120_000
      })
      if (installOut) options.onLogRaw?.(installOut)
      installMode = "pnpm"
    }

    const tscBin = path.join(targetDir, "node_modules", ".bin", "tsc")
    const resolvedTsc = fs.existsSync(tscBin)
      ? tscBin
      : path.resolve(__dirname, "../node_modules/.bin/tsc")
    if (fs.existsSync(resolvedTsc)) {
      options.onLog?.("Running initial TypeScript verification (tsc --noEmit)")
      try {
        const tscOut = execFileSync(
          resolvedTsc,
          ["--noEmit", "-p", path.join(targetDir, "tsconfig.json")],
          {
            cwd: targetDir,
            encoding: "utf8",
            timeout: 60_000
          }
        )
        if (tscOut) options.onLogRaw?.(tscOut)
      } catch (tscErr) {
        const execErr = tscErr as { readonly stdout?: string; readonly stderr?: string }
        if (execErr.stdout) options.onLogRaw?.(execErr.stdout)
        if (execErr.stderr) options.onLogRaw?.(execErr.stderr)
        throw new Error(
          `Initial TypeScript check failed:\n${(execErr.stdout ?? execErr.stderr ?? String(tscErr)).trim()}`
        )
      }
      typechecked = true
    }

    const loadedApp = await loadEffuseProjectApp(targetDir, env)
    const bootIssues = loadedApp.validateBoot()
    if (bootIssues.length > 0) {
      throw new Error(
        `Scaffolded app failed boot validation: ${bootIssues.map((i) => `${i.path}: ${i.message}`).join("; ")}`
      )
    }
  }

  const { docsDir } = resolveOfflineDocsDir({
    packageName: options.docsPackageName ?? "@openagentsinc/server-core",
    envVarName: options.docsEnvVarName ?? "EFFUSE_DOCS_ROOT",
    cwd: targetDir,
    env
  })

  return {
    name: slug,
    path: targetDir,
    preset,
    appKey,
    skillsCount,
    installMode,
    typechecked,
    sourceKind: templateSourceKind,
    source: templateSource,
    docsPath: docsDir
  }
}

export interface ParsedNewCommandArgs {
  readonly name: string | null
  readonly presetFromFlags: EffusePreset | undefined
  readonly noInstall: boolean
  readonly force: boolean
}

export function parseNewCommandArgs(argv: ReadonlyArray<string>): ParsedNewCommandArgs {
  let name: string | null = null
  let presetFromFlags: EffusePreset | undefined
  let noInstall = false
  let force = false

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === "--fullstack") {
      presetFromFlags = "fullstack"
    } else if (arg === "--api") {
      presetFromFlags = "api"
    } else if (arg === "--preset") {
      const val = (argv[++i] ?? "").trim().toLowerCase()
      if (!isEffusePreset(val)) {
        throw new Error(
          `Invalid --preset "${val}". Expected one of: ${EFFUSE_PRESETS.join(", ")}.`
        )
      }
      presetFromFlags = val
    } else if (arg === "--no-install") {
      noInstall = true
    } else if (arg === "--force") {
      force = true
    } else if (
      arg === "--json" ||
      arg === "--agent" ||
      arg === "--no-json" ||
      arg === "--human"
    ) {
      continue
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown effuse new flag: ${arg}`)
    } else if (name === null) {
      name = arg
    } else {
      throw new Error(`Unexpected extra argument: ${arg}`)
    }
  }

  return { name, presetFromFlags, noInstall, force }
}

export async function runNewCommand(params: {
  readonly argv: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly session: CliSession
  readonly stdin?: NodeJS.ReadableStream | undefined
}): Promise<number> {
  const { argv, cwd, env, session } = params
  try {
    const parsed = parseNewCommandArgs(argv)
    if (!parsed.name || parsed.name.trim().length === 0) {
      throw new Error("Missing project name. Usage: effuse new <name> [--fullstack|--api]")
    }

    let preset: EffusePreset
    if (parsed.presetFromFlags !== undefined) {
      preset = parsed.presetFromFlags
    } else if (!session.agentMode && session.interactiveTTY) {
      preset = await promptPresetInteractively(session, params.stdin)
    } else {
      preset = "fullstack"
    }

    const result = await scaffoldEffuseProject({
      name: parsed.name,
      cwd,
      preset,
      noInstall: parsed.noInstall,
      force: parsed.force,
      env,
      onLog: session.log,
      onLogRaw: session.logRaw
    })

    if (session.jsonOutput) {
      session.emitSuccess({
        name: result.name,
        path: result.path,
        preset: result.preset,
        skillsCount: result.skillsCount,
        installMode: result.installMode,
        typechecked: result.typechecked,
        sourceKind: result.sourceKind,
        source: result.source,
        ...(result.docsPath ? { docsPath: result.docsPath } : {})
      })
    } else {
      session.printHuman(
        [
          `Created ${result.name} (${result.preset}) at ${result.path}`,
          `  Skills: ${result.skillsCount} bundled in .agents/skills/`,
          ...(result.docsPath ? [`  Docs:   ${result.docsPath}`] : []),
          `  Next:   cd ${parsed.name} && effuse dev`
        ].join("\n")
      )
    }
    return 0
  } catch (err) {
    session.emitError(err, { path: path.resolve(cwd) })
    return 1
  }
}
