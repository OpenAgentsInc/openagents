/**
 * `coalesce new <name> [--web | --mobile | --desktop | --fullstack]` Scaffolder.
 *
 * Delegates `.tar.gz` archive extraction, `.env` `APP_KEY` generation, skill/symlink setup,
 * dependency linking, and initial `tsc --noEmit` + boot validation to `scaffoldEffuseProject`
 * from `@openagentsinc/server-core-cli`, while tailoring Coalesce's 2-layer dependencies, capability
 * grants, and Coax/Psionic/Mobile/Desktop shell descriptors.
 */
import * as fs from "node:fs"
import { createRequire } from "node:module"
import * as path from "node:path"
import * as readline from "node:readline"
import { fileURLToPath } from "node:url"
import {
  type CliSession,
  type EffusePreset,
  generateFreshAppKey,
  linkEffuseWorkspaceNodeModules,
  scaffoldEffuseProject
} from "./internal/index.ts"

export { generateFreshAppKey }

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

export const COALESCE_PRESETS = ["web", "mobile", "desktop", "fullstack"] as const
export type CoalescePreset = (typeof COALESCE_PRESETS)[number]

export const REQUIRED_STARTER_SKILLS = [
  "writing-coalesce-apps",
  "coalesce-ui-and-gpu",
  "coax-authority-and-shaders",
  "psionic-3tier-ml",
  "database-and-models",
  "validation-and-auth",
  "queues-and-workflows",
  "testing-coalesce-apps",
  "upgrading-coalesce"
] as const

export function isCoalescePreset(value: string): value is CoalescePreset {
  return (COALESCE_PRESETS as ReadonlyArray<string>).includes(value)
}

function resolveBundledStarterDir(): string {
  const candidates: Array<string> = []
  const cliPkgPath = path.resolve(__dirname, "../package.json")
  if (fs.existsSync(cliPkgPath)) {
    try {
      const req = createRequire(cliPkgPath)
      const coalescePkg = req.resolve("@openagentsinc/coalesce/package.json")
      candidates.push(path.join(path.dirname(coalescePkg), "templates", "starter"))
    } catch {
      // Fall through
    }
  }
  candidates.push(path.resolve(__dirname, "../../coalesce/templates/starter"))

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "package.json"))) {
      return dir
    }
  }
  throw new Error(
    `Could not locate bundled Coalesce starter template. Checked: ${candidates.join(", ")}`
  )
}

async function promptPresetInteractively(
  session: CliSession,
  stdin: NodeJS.ReadableStream = process.stdin
): Promise<CoalescePreset> {
  session.stdout.write("Preset (fullstack, web, mobile, desktop) [fullstack]: ")
  return new Promise<CoalescePreset>((resolve) => {
    let settled = false
    const finish = (choice: CoalescePreset) => {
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
      if (isCoalescePreset(cleaned)) {
        finish(cleaned)
      } else {
        finish("fullstack")
      }
    })
    rl.once("close", () => finish("fullstack"))
    rl.once("error", () => finish("fullstack"))
  })
}

function presetTargets(preset: CoalescePreset): ReadonlyArray<string> {
  switch (preset) {
    case "web":
      return ["web"]
    case "mobile":
      return ["ios", "android"]
    case "desktop":
      return ["desktop"]
    case "fullstack":
      return ["web", "ios", "android", "desktop"]
  }
}

function presetCapabilities(preset: CoalescePreset): ReadonlyArray<string> {
  switch (preset) {
    case "web":
      return ["transport.request", "zealot.probe"]
    case "mobile":
      return [
        "transport.request",
        "zealot.probe",
        "device.haptic",
        "ota.getStatus",
        "gpu.surface.set"
      ]
    case "desktop":
      return ["transport.request", "zealot.probe", "gpu.surface.set", "ota.getStatus"]
    case "fullstack":
      return ["transport.request", "zealot.probe", "gpu.surface.set", "ota.getStatus"]
  }
}

function presetShellDescriptors(preset: CoalescePreset): Readonly<Record<string, unknown>> {
  const includeMobile = preset === "mobile" || preset === "fullstack"
  const includeDesktop = preset === "desktop" || preset === "fullstack"
  return {
    coaxAuthority: "runtime/local/coalesce",
    psionicTiers: ["LocalOnDevice", "PairedHost", "OpenAgentsCloud"],
    ...(includeMobile
      ? {
          ios: { bridge: "Swift 6 WKURLSchemeHandler (psionic://shm/)", ota: "PMU1" },
          android: { bridge: "Kotlin 2 JNI WebViewAssetLoader (/__shm/)", ota: "PMU1" }
        }
      : {}),
    ...(includeDesktop
      ? {
          desktop: { bridge: "Electron IPC readBinarySlot (CSHM)", gpu: "WebGPU + Metal/Vulkan" }
        }
      : {})
  }
}

function customizeCoalesceStarterFiles(params: {
  readonly targetDir: string
  readonly slug: string
  readonly appDisplayName: string
  readonly preset: CoalescePreset
}): void {
  const { targetDir, slug, appDisplayName, preset } = params

  const bootstrapPath = path.join(targetDir, "bootstrap", "app.ts")
  if (fs.existsSync(bootstrapPath)) {
    const rawBootstrap = fs.readFileSync(bootstrapPath, "utf8")
    const updatedBootstrap = rawBootstrap
      .replace(
        /process\.env\["APP_NAME"\] \?\? "[^"]*"/,
        `process.env["APP_NAME"] ?? ${JSON.stringify(appDisplayName)}`
      )
      .replace(
        /capabilities:\s*\[[^\]]*\]/,
        `capabilities: ${JSON.stringify(presetCapabilities(preset))}`
      )
    fs.writeFileSync(bootstrapPath, updatedBootstrap, "utf8")
  }

  const homePagePath = path.join(targetDir, "src", "surfaces", "HomePage.ts")
  if (fs.existsSync(homePagePath)) {
    const rawHome = fs.readFileSync(homePagePath, "utf8")
    const updatedHome = rawHome.replace(
      /muted:\s*"[^"]*"/,
      `muted: ${JSON.stringify(preset)}`
    )
    fs.writeFileSync(homePagePath, updatedHome, "utf8")
  }

  const pkgPath = path.join(targetDir, "package.json")
  const raw = fs.existsSync(pkgPath)
    ? (JSON.parse(fs.readFileSync(pkgPath, "utf8")) as Record<string, unknown>)
    : {}
  const existingScripts =
    typeof raw["scripts"] === "object" && raw["scripts"] !== null
      ? (raw["scripts"] as Record<string, string>)
      : {}
  const existingDeps =
    typeof raw["dependencies"] === "object" && raw["dependencies"] !== null
      ? (raw["dependencies"] as Record<string, string>)
      : {}

  const tailoredScripts: Record<string, string> = {
    ...existingScripts,
    dev: "coalesce dev",
    build: "coalesce build",
    check: "tsc --noEmit -p tsconfig.json",
    test: "vitest run --config vitest.config.ts --maxWorkers=4",
    migrate: "coalesce migrate",
    "bridge:check": "coalesce bridge:check",
    "docs:path": "node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs"
  }
  if (preset !== "web") {
    tailoredScripts["ota:sign"] = "coalesce ota:sign"
  } else {
    delete tailoredScripts["ota:sign"]
  }

  const nextPkg = {
    ...raw,
    name: slug,
    version: typeof raw["version"] === "string" ? raw["version"] : "0.2.0",
    private: true,
    type: "module",
    description: `Coalesce ${preset} application powered by Effect 4.2.0, @openagentsinc/server-core, @openagentsinc/coalesce, and @openagentsinc/ui.`,
    coalesce: {
      preset,
      layer: "@openagentsinc/coalesce -> @openagentsinc/server-core",
      targets: presetTargets(preset),
      bridge: preset !== "web",
      shells: presetShellDescriptors(preset)
    },
    dependencies: {
      "@openagentsinc/coalesce": existingDeps["@openagentsinc/coalesce"] ?? "^0.2.0",
      "@openagentsinc/server-core": existingDeps["@openagentsinc/server-core"] ?? "^0.1.0",
      "@openagentsinc/shared": existingDeps["@openagentsinc/shared"] ?? "^0.1.0",
      "@openagentsinc/ui": existingDeps["@openagentsinc/ui"] ?? "^0.1.0",
      effect: existingDeps["effect"] ?? "^4.2.0",
      ...existingDeps
    },
    scripts: tailoredScripts
  }

  fs.writeFileSync(pkgPath, `${JSON.stringify(nextPkg, null, 2)}\n`, "utf8")
}

function symlinkIfExists(targetPath: string, linkPath: string): boolean {
  if (!fs.existsSync(targetPath)) return false
  fs.mkdirSync(path.dirname(linkPath), { recursive: true })
  try {
    fs.rmSync(linkPath, { recursive: true, force: true })
  } catch {
    // Ignore
  }
  fs.symlinkSync(fs.realpathSync(targetPath), linkPath, "dir")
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

export function linkWorkspaceNodeModules(targetDir: string, workspaceRoot: string): void {
  linkEffuseWorkspaceNodeModules(targetDir, workspaceRoot, [
    { pkgName: "@openagentsinc/coalesce", workspaceSubdir: "packages/coalesce" },
    { pkgName: "@openagentsinc/coalesce-cli", workspaceSubdir: "packages/coalesce-cli" },
    { pkgName: "@openagentsinc/shared", workspaceSubdir: "packages/shared" },
    { pkgName: "@openagentsinc/ui", workspaceSubdir: "packages/ui" }
  ])

  const nm = path.join(targetDir, "node_modules")
  const extraSearchBases = [
    path.join(workspaceRoot, "packages", "coalesce-cli", "node_modules"),
    path.join(workspaceRoot, "packages", "coalesce", "node_modules"),
    path.join(workspaceRoot, "packages", "ui", "node_modules"),
    path.join(workspaceRoot, "apps", "web", "node_modules"),
    path.join(workspaceRoot, "node_modules")
  ]

  for (const dep of ["vite", "vite-plus", "@tailwindcss/vite", "tailwindcss"]) {
    const dest = path.join(nm, ...dep.split("/"))
    for (const base of extraSearchBases) {
      const candidate = path.join(base, ...dep.split("/"))
      if (symlinkIfExists(candidate, dest)) {
        break
      }
    }
  }

  symlinkBinIfExists(
    path.resolve(__dirname, "../bin/coalesce.mjs"),
    path.join(nm, ".bin", "coalesce")
  )
}

export interface ParsedNewCommandArgs {
  readonly name: string | null
  readonly presetFromFlags: CoalescePreset | undefined
  readonly noInstall: boolean
  readonly force: boolean
}

export function parseNewCommandArgs(argv: ReadonlyArray<string>): ParsedNewCommandArgs {
  let name: string | null = null
  let presetFromFlags: CoalescePreset | undefined
  let noInstall = false
  let force = false

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === "--web") {
      presetFromFlags = "web"
    } else if (arg === "--mobile") {
      presetFromFlags = "mobile"
    } else if (arg === "--desktop") {
      presetFromFlags = "desktop"
    } else if (arg === "--fullstack") {
      presetFromFlags = "fullstack"
    } else if (arg === "--preset") {
      const val = (argv[++i] ?? "").trim().toLowerCase()
      if (!isCoalescePreset(val)) {
        throw new Error(
          `Invalid --preset "${val}". Expected one of: ${COALESCE_PRESETS.join(", ")}.`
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
      throw new Error(`Unknown coalesce new flag: ${arg}`)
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
      throw new Error(
        "Missing project name. Usage: coalesce new <name> [--web|--mobile|--desktop|--fullstack]"
      )
    }

    let preset: CoalescePreset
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
      preset: preset as unknown as EffusePreset,
      noInstall: parsed.noInstall,
      force: parsed.force,
      repositoriesEnvVar: "COALESCE_CLI_REPOSITORIES",
      linkNodeModulesEnvVar: "COALESCE_CLI_LINK_NODE_MODULES",
      forcePnpmInstallEnvVar: "COALESCE_CLI_FORCE_PNPM_INSTALL",
      bundledStarterDir: resolveBundledStarterDir(),
      requiredSkills: REQUIRED_STARTER_SKILLS,
      docsSkillFolder: "writing-coalesce-apps",
      docsPackageName: "@openagentsinc/coalesce",
      docsEnvVarName: "COALESCE_DOCS_ROOT",
      env,
      onLog: session.log,
      onLogRaw: session.logRaw,
      customizeFiles: ({ targetDir, slug, appDisplayName }) => {
        customizeCoalesceStarterFiles({
          targetDir,
          slug,
          appDisplayName,
          preset
        })
      },
      linkNodeModules: linkWorkspaceNodeModules
    })

    if (session.jsonOutput) {
      session.emitSuccess({
        name: result.name,
        path: result.path,
        preset,
        targets: presetTargets(preset),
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
          `Created ${result.name} (${preset}) at ${result.path}`,
          `  Skills: ${result.skillsCount} bundled in .agents/skills/`,
          ...(result.docsPath ? [`  Docs:   ${result.docsPath}`] : []),
          `  Next:   cd ${parsed.name} && coalesce dev`
        ].join("\n")
      )
    }
    return 0
  } catch (err) {
    session.emitError(err, { path: path.resolve(cwd) })
    return 1
  }
}
