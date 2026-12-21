// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 module — Terminal-Bench task catalog discovery, task.toml parser & canary-safe instruction loader).
import { spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Data, Effect, FileSystem, Option, Path } from "effect"
import type {
  ResolveTBenchTaskInput,
  TBenchCatalogOptions,
  TBenchCh247SplitId,
  TBenchProgressCallbacks,
  TBenchSplitsManifest,
  TBenchSuiteId,
  TBenchTaskDescriptor
} from "./tbenchTypes.ts"
import {
  detectComposeVncEndpoint,
  parseDockerComposeServices,
  parseHarborTaskArtifacts,
  parseHarborTaskToml,
  parseHarborVerifierCollect,
  stripTBenchCanaryComments,
  type ParsedDockerComposeManifest,
  type ParsedDockerComposeServiceMeta,
  type ParsedDockerComposeVncEndpoint
} from "./tbenchCatalogParsers.ts"

export {
  detectComposeVncEndpoint,
  parseDockerComposeServices,
  parseHarborTaskArtifacts,
  parseHarborTaskToml,
  parseHarborVerifierCollect,
  stripTBenchCanaryComments,
  type ParsedDockerComposeManifest,
  type ParsedDockerComposeServiceMeta,
  type ParsedDockerComposeVncEndpoint
}

export class TBenchCatalogError extends Data.TaggedError("TBenchCatalogError")<{
  readonly message: string
}> {}

const fsExists = (fileSys: FileSystem.FileSystem, p: string): Effect.Effect<boolean> =>
  fileSys.exists(p).pipe(Effect.orElseSucceed(() => false))

const syncStatOrNull = (p: string): fs.Stats | null => {
  try {
    return fs.statSync(p)
  } catch {
    return null
  }
}

export const DEFAULT_TBENCH_UPSTREAM_REPO_URL =
  "https://github.com/harbor-framework/terminal-bench.git"
export const DEFAULT_TBENCH_UPSTREAM_REF = "main"

export const isSealedTBenchSplit = (split: TBenchCh247SplitId | undefined): boolean =>
  split === "tb41_confirm" || split === "tb41_vault" || split === "tb2_vault10_holdout"

export const classifyTBenchTaskSplit = (
  slug: string,
  suite: TBenchSuiteId,
  manifest: TBenchSplitsManifest | null
): TBenchCh247SplitId => {
  if (!manifest) return "unassigned"
  const norm = slug.trim().toLowerCase()
  if (suite !== "tb2") {
    const taskMeta = manifest.tasks[norm]
    if (taskMeta) return taskMeta.split
    if (manifest.splits.tb41_confirm.includes(norm)) return "tb41_confirm"
    if (manifest.splits.tb41_vault.includes(norm)) return "tb41_vault"
    if (manifest.splits.tb41_dev.includes(norm)) return "tb41_dev"
  }
  if (suite !== "tb4") {
    if (manifest.splits.tb2_vault10_holdout.includes(norm)) return "tb2_vault10_holdout"
    if (manifest.splits.tb2_anchor12_dev.includes(norm)) return "tb2_anchor12_dev"
  }
  return "unassigned"
}

const MODULE_REPO_SPLITS_CANDIDATES: ReadonlyArray<string> = (() => {
  try {
    const dir = path.dirname(fileURLToPath(import.meta.url))
    return [
      path.resolve(dir, "..", "..", "..", "evals", "terminal-bench", "splits", "tb41-splits.json"),
      path.resolve(
        dir,
        "..",
        "..",
        "..",
        "..",
        "evals",
        "terminal-bench",
        "splits",
        "tb41-splits.json"
      ),
      path.resolve(
        dir,
        "..",
        "..",
        "..",
        "..",
        "..",
        "evals",
        "terminal-bench",
        "splits",
        "tb41-splits.json"
      )
    ]
  } catch {
    return []
  }
})()

const resolveDefaultSplitsFilePath = (opts?: TBenchCatalogOptions): string | null => {
  const env = opts?.env ?? process.env
  const candidates = [
    opts?.splitsFilePath?.trim(),
    env["TBENCH_SPLITS_FILE"]?.trim(),
    path.resolve(process.cwd(), "evals", "terminal-bench", "splits", "tb41-splits.json"),
    path.resolve(
      process.cwd(),
      "..",
      "..",
      "evals",
      "terminal-bench",
      "splits",
      "tb41-splits.json"
    ),
    ...MODULE_REPO_SPLITS_CANDIDATES,
    path.join(resolveOpenAgentsHomeDir(opts), "tbench", "tb41-splits.json")
  ].filter((p): p is string => Boolean(p && p.length > 0))
  for (const cand of candidates) {
    if (syncStatOrNull(cand)?.isFile()) return cand
  }
  return null
}

export const loadTBenchSplitsManifest = (
  opts?: TBenchCatalogOptions
): TBenchSplitsManifest | null => {
  const filePath = resolveDefaultSplitsFilePath(opts)
  if (!filePath) return null
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    const parsed = JSON.parse(raw) as TBenchSplitsManifest
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof parsed.splits === "object" &&
      parsed.splits !== null &&
      typeof parsed.tasks === "object" &&
      parsed.tasks !== null
    ) {
      return parsed
    }
    return null
  } catch {
    return null
  }
}

export const resolveOpenAgentsHomeDir = (opts?: TBenchCatalogOptions): string => {
  const env = opts?.env ?? process.env
  const home = opts?.homeDir ?? os.homedir()
  const explicit = env["OPENAGENTS_HOME"]?.trim()
  return explicit && explicit.length > 0 ? path.resolve(explicit) : path.join(home, ".openagents")
}

export const resolveManagedTBenchRepoDir = (opts?: TBenchCatalogOptions): string =>
  path.join(resolveOpenAgentsHomeDir(opts), "tbench", "terminal-bench")

export const resolveExecutableOnSystem = (
  binaryName: string,
  env: NodeJS.ProcessEnv = process.env,
  extraDirs: ReadonlyArray<string> = []
): string | null => {
  const pathDirs = (env["PATH"] ?? "")
    .split(path.delimiter)
    .map((s) => s.trim())
    .filter(Boolean)
  const home = os.homedir()
  const fallbackDirs = [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/home/linuxbrew/.linuxbrew/bin",
    path.join(home, ".nix-profile", "bin"),
    "/run/current-system/sw/bin",
    "/snap/bin",
    "/usr/bin",
    "/bin",
    path.join(home, ".local", "bin"),
    ...extraDirs
  ]
  const seen = new Set<string>()
  for (const dir of [...pathDirs, ...fallbackDirs]) {
    if (seen.has(dir)) continue
    seen.add(dir)
    const candidate = path.join(dir, binaryName)
    try {
      const st = syncStatOrNull(candidate)
      if (st?.isFile()) {
        fs.accessSync(candidate, fs.constants.X_OK)
        return candidate
      }
    } catch {
      // ignore non-executable or inaccessible candidate
    }
  }
  return null
}

interface TBenchSuiteRoot {
  readonly suite: TBenchSuiteId
  readonly suiteLabel: string
  readonly dir: string
}

export const resolveTBenchSuiteRootsEffect = (
  opts?: TBenchCatalogOptions
): Effect.Effect<ReadonlyArray<TBenchSuiteRoot>, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const env = opts?.env ?? process.env
    const candidates: Array<TBenchSuiteRoot> = []
    const seen = new Set<string>()

    const pushCandidate = (
      suite: TBenchSuiteId,
      suiteLabel: string,
      rawDir: string | undefined
    ): Effect.Effect<void, never> =>
      Effect.gen(function* () {
        if (!rawDir || rawDir.trim().length === 0) return
        const resolved = pathSvc.resolve(rawDir.trim())
        if (seen.has(resolved)) return
        const stOpt = yield* fileSys.stat(resolved).pipe(Effect.option)
        if (Option.isSome(stOpt) && stOpt.value.type === "Directory") {
          seen.add(resolved)
          candidates.push({ suite, suiteLabel, dir: resolved })
        }
      })

    for (const extra of opts?.extraRoots ?? []) {
      yield* pushCandidate(extra.suite, extra.suiteLabel, extra.dir)
    }

    const explicitRoot = env["TBENCH_DIR"]?.trim()
    if (explicitRoot && explicitRoot.length > 0) {
      const resolvedRoot = pathSvc.resolve(explicitRoot)
      const tasksSub = pathSvc.join(resolvedRoot, "tasks")
      const legacySub = pathSvc.join(resolvedRoot, "legacy")
      const hadStandardSubdirs =
        (yield* fsExists(fileSys, tasksSub)) || (yield* fsExists(fileSys, legacySub))
      if (hadStandardSubdirs) {
        yield* pushCandidate("tb4", "TB 4.1", tasksSub)
        yield* pushCandidate("tb2", "TB 2.0", legacySub)
      } else {
        yield* pushCandidate("custom", "TB Custom", resolvedRoot)
      }
    }

    yield* pushCandidate("tb4", "TB 4.1", env["TB41_TASKS_DIR"])
    yield* pushCandidate("tb4", "TB 4.1", env["TB_TASKS_DIR"])
    yield* pushCandidate("tb2", "TB 2.0", env["TB2_TASKS_DIR"])

    const managedRepoDir = resolveManagedTBenchRepoDir(opts)
    yield* pushCandidate("tb4", "TB 4.1", pathSvc.join(managedRepoDir, "tasks"))
    yield* pushCandidate("tb2", "TB 2.0", pathSvc.join(managedRepoDir, "legacy"))
    yield* pushCandidate(
      "custom",
      "Local TB",
      pathSvc.join(resolveOpenAgentsHomeDir(opts), "tbench", "tasks")
    )

    return candidates
  })

export const resolveTBenchSuiteRoots = (
  opts?: TBenchCatalogOptions
): ReadonlyArray<TBenchSuiteRoot> => {
  const env = opts?.env ?? process.env
  const candidates: Array<TBenchSuiteRoot> = []
  const seen = new Set<string>()

  const pushCandidate = (
    suite: TBenchSuiteId,
    suiteLabel: string,
    rawDir: string | undefined
  ): void => {
    if (!rawDir || rawDir.trim().length === 0) return
    const resolved = path.resolve(rawDir.trim())
    if (seen.has(resolved)) return
    const st = syncStatOrNull(resolved)
    if (st?.isDirectory()) {
      seen.add(resolved)
      candidates.push({ suite, suiteLabel, dir: resolved })
    }
  }

  for (const extra of opts?.extraRoots ?? []) {
    pushCandidate(extra.suite, extra.suiteLabel, extra.dir)
  }

  const explicitRoot = env["TBENCH_DIR"]?.trim()
  if (explicitRoot && explicitRoot.length > 0) {
    const resolvedRoot = path.resolve(explicitRoot)
    const tasksSub = path.join(resolvedRoot, "tasks")
    const legacySub = path.join(resolvedRoot, "legacy")
    if (fs.existsSync(tasksSub) || fs.existsSync(legacySub)) {
      pushCandidate("tb4", "TB 4.1", tasksSub)
      pushCandidate("tb2", "TB 2.0", legacySub)
    } else {
      pushCandidate("custom", "TB Custom", resolvedRoot)
    }
  }

  pushCandidate("tb4", "TB 4.1", env["TB41_TASKS_DIR"])
  pushCandidate("tb4", "TB 4.1", env["TB_TASKS_DIR"])
  pushCandidate("tb2", "TB 2.0", env["TB2_TASKS_DIR"])

  const managedRepoDir = resolveManagedTBenchRepoDir(opts)
  pushCandidate("tb4", "TB 4.1", path.join(managedRepoDir, "tasks"))
  pushCandidate("tb2", "TB 2.0", path.join(managedRepoDir, "legacy"))
  pushCandidate("custom", "Local TB", path.join(resolveOpenAgentsHomeDir(opts), "tbench", "tasks"))

  return candidates
}

const buildTBenchTaskDescriptorFromFiles = (params: {
  readonly resolvedDir: string
  readonly slug: string
  readonly suite: TBenchSuiteId
  readonly suiteLabel: string
  readonly rawToml: string
  readonly rawInstruction: string
  readonly hasEnvironmentDockerfile: boolean
  readonly composeFilePath: string | undefined
  readonly composeText: string | undefined
  readonly hasSeparateVerifierDockerfile: boolean
  readonly hasVerifyScript: boolean
  readonly splitsManifest?: TBenchSplitsManifest | null | undefined
}): TBenchTaskDescriptor | null => {
  const parsed = parseHarborTaskToml(params.rawToml)
  const rootSec = parsed["root"] ?? {}
  const taskSec = parsed["task"] ?? {}
  const metaSec = parsed["metadata"] ?? {}
  const envSec = parsed["environment"] ?? {}
  const agentSec = parsed["agent"] ?? {}
  const verSec = parsed["verifier"] ?? {}

  const str = (v: unknown, fallback = ""): string =>
    typeof v === "string" && v.trim().length > 0 ? v.trim() : fallback
  const num = (v: unknown, fallback: number): number =>
    typeof v === "number" && Number.isFinite(v) && v > 0 ? v : fallback
  const arr = (v: unknown): ReadonlyArray<string> =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length > 0) : []

  const name = str(taskSec["name"], `terminal-bench/${params.slug}`)
  const version = str(taskSec["version"], str(rootSec["schema_version"], "1.0"))
  const description = str(taskSec["description"], "")
  const category = str(metaSec["category"], "general")
  const subcategory = str(metaSec["subcategory"], "")
  const difficulty = str(metaSec["difficulty"], params.suite === "tb4" ? "tb4.1" : "medium")
  const tags = arr(metaSec["tags"]).length > 0 ? arr(metaSec["tags"]) : arr(taskSec["keywords"])
  const parsedArtifacts = parseHarborTaskArtifacts(params.rawToml)
  const artifacts =
    parsedArtifacts.plainPaths.length > 0
      ? parsedArtifacts.plainPaths
      : parsedArtifacts.specs.length > 0
        ? []
        : arr(rootSec["artifacts"])
  const serviceArtifacts = parsedArtifacts.specs.some((s) => Boolean(s.service || s.target))
    ? parsedArtifacts.specs
    : undefined
  const verEnvSec = parsed["verifier.env"] ?? {}
  const verifierEnvEntries = Object.entries(verEnvSec)
    .filter((entry): entry is [string, string | number | boolean] => !Array.isArray(entry[1]))
    .map(([k, v]) => [k, String(v)] as const)
  const verifierEnv =
    verifierEnvEntries.length > 0 ? Object.fromEntries(verifierEnvEntries) : undefined
  const verifierCollectParsed = parseHarborVerifierCollect(params.rawToml)
  const verifierCollect = verifierCollectParsed.length > 0 ? verifierCollectParsed : undefined
  const dockerImageRaw = str(envSec["docker_image"], "")

  let composeServices: ReadonlyArray<string> | undefined
  let primaryService: string | undefined
  if (params.composeText !== undefined) {
    const parsedCompose = parseDockerComposeServices(params.composeText)
    if (parsedCompose.services.length > 0) {
      composeServices = parsedCompose.services
      primaryService = parsedCompose.primaryService
    }
  }

  const verifierEnvironmentMode =
    str(verSec["environment_mode"], "same").toLowerCase() === "separate" &&
    params.hasSeparateVerifierDockerfile
      ? ("separate" as const)
      : ("same" as const)

  const instruction = stripTBenchCanaryComments(params.rawInstruction)
  if (instruction.length === 0) return null

  const rawGpus = envSec["gpus"]
  const gpus =
    typeof rawGpus === "number" && Number.isFinite(rawGpus) && rawGpus > 0
      ? Math.min(8, Math.round(rawGpus))
      : 0
  const gpuTypes = arr(envSec["gpu_types"])
  const resolvedManifest =
    params.splitsManifest !== undefined ? params.splitsManifest : loadTBenchSplitsManifest()
  const ch247Split = classifyTBenchTaskSplit(params.slug, params.suite, resolvedManifest)

  return {
    id: `${params.suite}/${params.slug}`,
    slug: params.slug,
    suite: params.suite,
    suiteLabel: params.suiteLabel,
    taskDir: params.resolvedDir,
    name,
    version,
    description,
    category,
    subcategory,
    difficulty,
    tags,
    artifacts,
    ...(serviceArtifacts ? { serviceArtifacts } : {}),
    ...(verifierEnv ? { verifierEnv } : {}),
    ...(verifierCollect ? { verifierCollect } : {}),
    dockerImage: dockerImageRaw.length > 0 ? dockerImageRaw : null,
    hasEnvironmentDockerfile: params.hasEnvironmentDockerfile,
    ...(params.composeFilePath ? { composeFilePath: params.composeFilePath } : {}),
    ...(composeServices ? { composeServices } : {}),
    ...(primaryService ? { primaryService } : {}),
    verifierEnvironmentMode,
    hasSeparateVerifierDockerfile: params.hasSeparateVerifierDockerfile,
    hasVerifyScript: params.hasVerifyScript,
    cpus: Math.max(1, Math.min(16, Math.round(num(envSec["cpus"], 2)))),
    gpus,
    gpuTypes,
    memoryMb: Math.max(512, Math.min(32_768, Math.round(num(envSec["memory_mb"], 4096)))),
    buildTimeoutSec: Math.max(60, Math.round(num(envSec["build_timeout_sec"], 600))),
    agentTimeoutSec: Math.max(60, Math.round(num(agentSec["timeout_sec"], 900))),
    verifierTimeoutSec: Math.max(60, Math.round(num(verSec["timeout_sec"], 600))),
    ...(ch247Split !== "unassigned" ? { ch247Split } : {}),
    instruction
  }
}

export const loadTBenchTaskFromDirectoryEffect = (
  taskDir: string,
  suite: TBenchSuiteId = "custom",
  suiteLabel = "Custom TB",
  splitsManifest?: TBenchSplitsManifest | null
): Effect.Effect<TBenchTaskDescriptor | null, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const resolvedDir = pathSvc.resolve(taskDir)
    const rawTomlOpt = yield* fileSys
      .readFileString(pathSvc.join(resolvedDir, "task.toml"))
      .pipe(Effect.option)
    if (Option.isNone(rawTomlOpt)) return null
    const rawInstructionOpt = yield* fileSys
      .readFileString(pathSvc.join(resolvedDir, "instruction.md"))
      .pipe(Effect.option)
    if (Option.isNone(rawInstructionOpt)) return null

    const envDir = pathSvc.join(resolvedDir, "environment")
    const hasEnvironmentDockerfile = yield* fsExists(fileSys, pathSvc.join(envDir, "Dockerfile"))
    const composeYamlPath = pathSvc.join(envDir, "docker-compose.yaml")
    const composeYmlPath = pathSvc.join(envDir, "docker-compose.yml")
    const composeFilePath = (yield* fsExists(fileSys, composeYamlPath))
      ? composeYamlPath
      : (yield* fsExists(fileSys, composeYmlPath))
        ? composeYmlPath
        : undefined
    const composeTextOpt = composeFilePath
      ? yield* fileSys.readFileString(composeFilePath).pipe(Effect.option)
      : Option.none<string>()
    const hasSeparateVerifierDockerfile = yield* fsExists(
      fileSys,
      pathSvc.join(resolvedDir, "tests", "Dockerfile")
    )
    const hasVerifyScript = yield* fsExists(fileSys, pathSvc.join(resolvedDir, "tests", "test.sh"))

    return buildTBenchTaskDescriptorFromFiles({
      resolvedDir,
      slug: pathSvc.basename(resolvedDir),
      suite,
      suiteLabel,
      rawToml: rawTomlOpt.value,
      rawInstruction: rawInstructionOpt.value,
      hasEnvironmentDockerfile,
      composeFilePath,
      composeText: Option.getOrUndefined(composeTextOpt),
      hasSeparateVerifierDockerfile,
      hasVerifyScript,
      splitsManifest
    })
  })

export const loadTBenchTaskFromDirectory = (
  taskDir: string,
  suite: TBenchSuiteId = "custom",
  suiteLabel = "Custom TB",
  splitsManifest?: TBenchSplitsManifest | null
): TBenchTaskDescriptor | null => {
  const resolvedDir = path.resolve(taskDir)
  let rawToml: string
  let rawInstruction: string
  try {
    rawToml = fs.readFileSync(path.join(resolvedDir, "task.toml"), "utf8")
    rawInstruction = fs.readFileSync(path.join(resolvedDir, "instruction.md"), "utf8")
  } catch {
    return null
  }
  const envDir = path.join(resolvedDir, "environment")
  const composeYamlPath = path.join(envDir, "docker-compose.yaml")
  const composeYmlPath = path.join(envDir, "docker-compose.yml")
  const composeFilePath = fs.existsSync(composeYamlPath)
    ? composeYamlPath
    : fs.existsSync(composeYmlPath)
      ? composeYmlPath
      : undefined
  let composeText: string | undefined
  if (composeFilePath) {
    try {
      composeText = fs.readFileSync(composeFilePath, "utf8")
    } catch {
      composeText = undefined
    }
  }
  return buildTBenchTaskDescriptorFromFiles({
    resolvedDir,
    slug: path.basename(resolvedDir),
    suite,
    suiteLabel,
    rawToml,
    rawInstruction,
    hasEnvironmentDockerfile: fs.existsSync(path.join(envDir, "Dockerfile")),
    composeFilePath,
    composeText,
    hasSeparateVerifierDockerfile: fs.existsSync(path.join(resolvedDir, "tests", "Dockerfile")),
    hasVerifyScript: fs.existsSync(path.join(resolvedDir, "tests", "test.sh")),
    splitsManifest
  })
}

export const discoverTBenchCatalogEffect = (
  opts?: TBenchCatalogOptions
): Effect.Effect<ReadonlyArray<TBenchTaskDescriptor>, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const roots = yield* resolveTBenchSuiteRootsEffect(opts)
    const splitsManifest = loadTBenchSplitsManifest(opts)
    const tasks: Array<TBenchTaskDescriptor> = []
    const seenDirs = new Set<string>()

    for (const root of roots) {
      const namesOpt = yield* fileSys.readDirectory(root.dir).pipe(Effect.option)
      if (Option.isNone(namesOpt)) continue
      const names = [...namesOpt.value].sort((a, b) => a.localeCompare(b))
      for (const name of names) {
        if (name.startsWith(".")) continue
        const taskDir = pathSvc.join(root.dir, name)
        if (seenDirs.has(taskDir)) continue
        const stOpt = yield* fileSys.stat(taskDir).pipe(Effect.option)
        if (Option.isNone(stOpt) || stOpt.value.type !== "Directory") continue
        const loaded = yield* loadTBenchTaskFromDirectoryEffect(
          taskDir,
          root.suite,
          root.suiteLabel,
          splitsManifest
        )
        if (loaded) {
          seenDirs.add(taskDir)
          tasks.push(loaded)
        }
      }
    }
    return tasks
  })

export const discoverTBenchCatalog = (
  opts?: TBenchCatalogOptions
): ReadonlyArray<TBenchTaskDescriptor> => {
  const roots = resolveTBenchSuiteRoots(opts)
  const splitsManifest = loadTBenchSplitsManifest(opts)
  const tasks: Array<TBenchTaskDescriptor> = []
  const seenDirs = new Set<string>()

  for (const root of roots) {
    let names: Array<string>
    try {
      names = fs.readdirSync(root.dir).sort((a, b) => a.localeCompare(b))
    } catch {
      continue
    }
    for (const name of names) {
      if (name.startsWith(".")) continue
      const taskDir = path.join(root.dir, name)
      if (seenDirs.has(taskDir)) continue
      const st = syncStatOrNull(taskDir)
      if (!st?.isDirectory()) continue
      const loaded = loadTBenchTaskFromDirectory(
        taskDir,
        root.suite,
        root.suiteLabel,
        splitsManifest
      )
      if (loaded) {
        seenDirs.add(taskDir)
        tasks.push(loaded)
      }
    }
  }
  return tasks
}

export const filterTBenchTasks = (
  catalog: ReadonlyArray<TBenchTaskDescriptor>,
  options: {
    readonly suite?: "auto" | "tb4" | "tb2" | undefined
    readonly filter?: string | undefined
    readonly includeSealedHoldouts?: boolean | undefined
  }
): ReadonlyArray<TBenchTaskDescriptor> => {
  const suiteFilter = options.suite ?? "auto"
  const rawFilter = (options.filter ?? "").trim().toLowerCase()
  const tokens = rawFilter.split(/\s+/).filter(Boolean)

  return catalog.filter((t) => {
    if (options.includeSealedHoldouts === false && isSealedTBenchSplit(t.ch247Split)) {
      return false
    }
    if (suiteFilter !== "auto" && t.suite !== suiteFilter) {
      return false
    }
    if (tokens.length === 0) return true
    const haystack = [
      t.id,
      t.slug,
      t.name,
      t.suite,
      t.suiteLabel,
      t.category,
      t.subcategory,
      t.difficulty,
      t.description,
      ...t.tags
    ]
      .join(" ")
      .toLowerCase()
    return tokens.every((tok) => haystack.includes(tok))
  })
}

const selectTBenchTaskFromCatalog = (
  catalog: ReadonlyArray<TBenchTaskDescriptor>,
  input: ResolveTBenchTaskInput
): {
  readonly task: TBenchTaskDescriptor | null
  readonly candidates: ReadonlyArray<TBenchTaskDescriptor>
  readonly error?: string | undefined
} => {
  const rawQuery = input.query.trim()
  if (catalog.length === 0) {
    return {
      task: null,
      candidates: [],
      error:
        "No Terminal-Bench tasks found in `~/.openagents/tbench/`. Run `/tbench sync` (or check internet connectivity for initial Harbor catalog download) or place custom tasks in `~/.openagents/tbench/tasks`."
    }
  }

  if (input.random) {
    const matching = filterTBenchTasks(catalog, {
      suite: input.suite,
      filter: rawQuery,
      includeSealedHoldouts: input.includeSealedHoldouts === true
    })
    if (matching.length === 0) {
      return {
        task: null,
        candidates: [],
        error: `No Terminal-Bench tasks matched filter "${rawQuery || input.suite || "all"}".`
      }
    }
    const idx = Math.floor(Math.random() * matching.length)
    return { task: matching[idx]!, candidates: matching }
  }

  let effectiveSuite = input.suite ?? "auto"
  let cleanSlug = rawQuery.replace(/^terminal-bench\//i, "").trim()
  if (/^(?:tb4|tasks)\//i.test(cleanSlug)) {
    effectiveSuite = "tb4"
    cleanSlug = cleanSlug.replace(/^(?:tb4|tasks)\//i, "")
  } else if (/^(?:tb2|legacy)\//i.test(cleanSlug)) {
    effectiveSuite = "tb2"
    cleanSlug = cleanSlug.replace(/^(?:tb2|legacy)\//i, "")
  }
  const lowerSlug = cleanSlug.toLowerCase()

  const scoped =
    effectiveSuite === "auto" ? catalog : catalog.filter((t) => t.suite === effectiveSuite)

  const exact = scoped.find(
    (t) =>
      t.slug.toLowerCase() === lowerSlug ||
      t.id.toLowerCase() === rawQuery.toLowerCase() ||
      t.name.toLowerCase() === rawQuery.toLowerCase()
  )
  if (exact) return { task: exact, candidates: [exact] }

  const prefixMatches = scoped.filter((t) => t.slug.toLowerCase().startsWith(lowerSlug))
  if (prefixMatches.length === 1) return { task: prefixMatches[0]!, candidates: prefixMatches }

  const substringMatches = filterTBenchTasks(catalog, {
    suite: effectiveSuite,
    filter: cleanSlug
  })
  if (substringMatches.length >= 1) {
    return { task: substringMatches[0]!, candidates: substringMatches }
  }

  return {
    task: null,
    candidates: [],
    error: `Unknown Terminal-Bench task "${rawQuery}". Run \`/tbench list\` or \`/tbench list ${cleanSlug}\` to browse ${catalog.length} available tasks.`
  }
}

export const resolveTBenchTaskEffect = (
  input: ResolveTBenchTaskInput
): Effect.Effect<
  {
    readonly task: TBenchTaskDescriptor | null
    readonly candidates: ReadonlyArray<TBenchTaskDescriptor>
    readonly error?: string | undefined
  },
  never,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    const pathSvc = yield* Path.Path
    const rawQuery = input.query.trim()

    if (!input.random && (rawQuery.includes(pathSvc.sep) || rawQuery.startsWith("."))) {
      const directCandidate = pathSvc.resolve(rawQuery)
      const directLoaded = yield* loadTBenchTaskFromDirectoryEffect(
        directCandidate,
        "custom",
        "Custom TB"
      )
      if (directLoaded) {
        return { task: directLoaded, candidates: [directLoaded] }
      }
    }

    const catalog = yield* discoverTBenchCatalogEffect(input.catalogOptions)
    return selectTBenchTaskFromCatalog(catalog, input)
  })

export const resolveTBenchTask = (
  input: ResolveTBenchTaskInput
): {
  readonly task: TBenchTaskDescriptor | null
  readonly candidates: ReadonlyArray<TBenchTaskDescriptor>
  readonly error?: string | undefined
} => {
  const rawQuery = input.query.trim()
  if (!input.random && (rawQuery.includes(path.sep) || rawQuery.startsWith("."))) {
    const directLoaded = loadTBenchTaskFromDirectory(path.resolve(rawQuery), "custom", "Custom TB")
    if (directLoaded) {
      return { task: directLoaded, candidates: [directLoaded] }
    }
  }
  const catalog = discoverTBenchCatalog(input.catalogOptions)
  return selectTBenchTaskFromCatalog(catalog, input)
}

export interface TBenchCatalogSyncResult {
  readonly ok: boolean
  readonly action: "already_present" | "cloned" | "updated" | "disabled"
  readonly repoDir: string
  readonly tasks: ReadonlyArray<TBenchTaskDescriptor>
  readonly error?: string | undefined
}

const inFlightSyncByDir = new Map<string, Promise<TBenchCatalogSyncResult>>()

const runGitSubprocess = (options: {
  readonly gitBin: string
  readonly args: ReadonlyArray<string>
  readonly env: NodeJS.ProcessEnv
  readonly timeoutMs: number
  readonly onLine?: ((line: string) => void) | undefined
}): Promise<{ readonly exitCode: number; readonly timedOut: boolean; readonly output: string }> =>
  new Promise((resolve) => {
    let output = ""
    let lineBuf = ""
    let timedOut = false
    let settled = false

    const flush = (chunk: string) => {
      output = (output + chunk).slice(-16_000)
      if (!options.onLine) return
      lineBuf += chunk
      const parts = lineBuf.split(/\r?\n|\r/)
      lineBuf = parts.pop() ?? ""
      for (const p of parts) {
        const clean = p.trim()
        if (clean.length > 0) options.onLine(clean)
      }
    }

    let child: ReturnType<typeof spawn>
    try {
      child = spawn(options.gitBin, [...options.args], {
        env: { ...options.env, GIT_TERMINAL_PROMPT: "0" },
        stdio: ["ignore", "pipe", "pipe"]
      })
    } catch (err) {
      resolve({
        exitCode: 127,
        timedOut: false,
        output: err instanceof Error ? err.message : String(err)
      })
      return
    }

    const timer = setTimeout(() => {
      timedOut = true
      try {
        child.kill("SIGTERM")
      } catch {
        // ignore
      }
      setTimeout(() => {
        try {
          child.kill("SIGKILL")
        } catch {
          // ignore
        }
      }, 1_500).unref()
    }, options.timeoutMs)
    timer.unref?.()

    child.stdout?.on("data", (b: Buffer) => flush(b.toString("utf8")))
    child.stderr?.on("data", (b: Buffer) => flush(b.toString("utf8")))

    const finish = (code: number) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (lineBuf.trim().length > 0) options.onLine?.(lineBuf.trim())
      resolve({ exitCode: code, timedOut, output: output.trim() })
    }
    child.on("error", (err) => {
      flush(`\n${err.message}`)
      finish(127)
    })
    child.on("close", (code) => finish(typeof code === "number" ? code : timedOut ? 124 : 1))
  })

export const ensureTBenchCatalogSyncedEffect = (options?: {
  readonly catalogOptions?: TBenchCatalogOptions | undefined
  readonly forceUpdate?: boolean | undefined
  readonly progress?: TBenchProgressCallbacks | undefined
}): Effect.Effect<TBenchCatalogSyncResult, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const catalogOpts = options?.catalogOptions
    const env = catalogOpts?.env ?? process.env
    const repoDir = resolveManagedTBenchRepoDir(catalogOpts)

    if (!options?.forceUpdate) {
      const existing = yield* discoverTBenchCatalogEffect(catalogOpts)
      if (existing.length > 0) {
        return {
          ok: true,
          action: "already_present" as const,
          repoDir,
          tasks: existing
        }
      }
      if (env["TBENCH_NO_AUTO_SYNC"] === "1") {
        return {
          ok: false,
          action: "disabled" as const,
          repoDir,
          tasks: [],
          error: "TBENCH_NO_AUTO_SYNC=1 disabled automatic Terminal-Bench catalog sync."
        }
      }
    }

    const gitBin = resolveExecutableOnSystem("git", env)
    if (!gitBin) {
      const existing = yield* discoverTBenchCatalogEffect(catalogOpts)
      return {
        ok: existing.length > 0,
        action: "disabled" as const,
        repoDir,
        tasks: existing,
        error:
          "git CLI not found on PATH; cannot sync Terminal-Bench catalog into ~/.openagents/tbench."
      }
    }

    const repoUrl = env["TBENCH_REPO_URL"]?.trim() || DEFAULT_TBENCH_UPSTREAM_REPO_URL
    const repoRef = env["TBENCH_REPO_REF"]?.trim() || DEFAULT_TBENCH_UPSTREAM_REF
    const parentDir = pathSvc.dirname(repoDir)
    yield* fileSys.makeDirectory(parentDir, { recursive: true }).pipe(Effect.ignore)

    const stepId = "tbench-catalog-sync"
    const hasGitCheckout = yield* fsExists(fileSys, pathSvc.join(repoDir, ".git"))

    if (hasGitCheckout && options?.forceUpdate) {
      const label = `[tbench sync] Update Terminal-Bench catalog (${repoRef})`
      options?.progress?.onStatus?.("Updating Terminal-Bench catalog…", repoDir)
      options?.progress?.onStepStart?.(stepId, label)
      const fetchRes = yield* Effect.promise(() =>
        runGitSubprocess({
          gitBin,
          args: ["-C", repoDir, "fetch", "--depth", "1", "origin", repoRef],
          env,
          timeoutMs: 120_000,
          onLine: (line) => options?.progress?.onStepOutput?.(stepId, line)
        })
      )
      if (fetchRes.exitCode === 0) {
        const resetRes = yield* Effect.promise(() =>
          runGitSubprocess({
            gitBin,
            args: ["-C", repoDir, "reset", "--hard", "FETCH_HEAD"],
            env,
            timeoutMs: 30_000
          })
        )
        const updatedTasks = yield* discoverTBenchCatalogEffect(catalogOpts)
        options?.progress?.onStepFinish?.(stepId, {
          commandLabel: label,
          exitCode: resetRes.exitCode,
          output: `Updated ${repoDir} (${updatedTasks.length} tasks)\n${resetRes.output}`
        })
        if (resetRes.exitCode === 0) {
          return {
            ok: true,
            action: "updated" as const,
            repoDir,
            tasks: updatedTasks
          }
        }
      }
    }

    const stageDir = `${repoDir}.tmp-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`
    const cloneLabel = `[tbench sync] Download Terminal-Bench 4.1 + 2.0 catalog into ~/.openagents/tbench`
    options?.progress?.onStatus?.(
      "Downloading Terminal-Bench tasks…",
      `${repoUrl} -> ~/.openagents/tbench/terminal-bench`
    )
    options?.progress?.onStepStart?.(stepId, cloneLabel)

    const cloneRes = yield* Effect.promise(() =>
      runGitSubprocess({
        gitBin,
        args: [
          "clone",
          "--depth",
          "1",
          "--branch",
          repoRef,
          "--single-branch",
          "--progress",
          repoUrl,
          stageDir
        ],
        env,
        timeoutMs: 180_000,
        onLine: (line) => {
          options?.progress?.onStepOutput?.(stepId, line)
          options?.progress?.onStatus?.("Downloading Terminal-Bench tasks…", line.slice(0, 100))
        }
      })
    )

    if (cloneRes.exitCode !== 0) {
      yield* fileSys.remove(stageDir, { recursive: true, force: true }).pipe(Effect.ignore)
      options?.progress?.onStepFinish?.(stepId, {
        commandLabel: cloneLabel,
        exitCode: cloneRes.exitCode || 1,
        timedOut: cloneRes.timedOut,
        output: cloneRes.output
      })
      const fallback = yield* discoverTBenchCatalogEffect(catalogOpts)
      return {
        ok: fallback.length > 0,
        action: "cloned" as const,
        repoDir,
        tasks: fallback,
        error: `Failed to clone ${repoUrl} (exit ${cloneRes.exitCode}): ${cloneRes.output.slice(-600)}`
      }
    }

    const swapRes = yield* Effect.gen(function* () {
      if (yield* fsExists(fileSys, repoDir)) {
        const backupDir = `${repoDir}.bak-${Date.now()}`
        yield* fileSys.rename(repoDir, backupDir)
        const moveStage = yield* fileSys.rename(stageDir, repoDir).pipe(Effect.option)
        if (Option.isNone(moveStage)) {
          yield* fileSys.rename(backupDir, repoDir).pipe(Effect.ignore)
          return yield* Effect.fail(
            new TBenchCatalogError({ message: `Failed to activate staged catalog at ${repoDir}` })
          )
        }
        yield* fileSys.remove(backupDir, { recursive: true, force: true }).pipe(Effect.ignore)
      } else {
        yield* fileSys.rename(stageDir, repoDir)
      }
      return undefined
    }).pipe(
      Effect.match({
        onFailure: (err) => ({ ok: false as const, message: err.message }),
        onSuccess: () => ({ ok: true as const })
      })
    )

    if (!swapRes.ok) {
      yield* fileSys.remove(stageDir, { recursive: true, force: true }).pipe(Effect.ignore)
      options?.progress?.onStepFinish?.(stepId, {
        commandLabel: cloneLabel,
        exitCode: 1,
        output: swapRes.message
      })
      return {
        ok: false,
        action: "cloned" as const,
        repoDir,
        tasks: yield* discoverTBenchCatalogEffect(catalogOpts),
        error: swapRes.message
      }
    }

    const syncedTasks = yield* discoverTBenchCatalogEffect(catalogOpts)
    options?.progress?.onStepFinish?.(stepId, {
      commandLabel: cloneLabel,
      exitCode: 0,
      output: `Synced ${syncedTasks.length} Terminal-Bench tasks into ${repoDir}`
    })
    return {
      ok: syncedTasks.length > 0,
      action: "cloned" as const,
      repoDir,
      tasks: syncedTasks
    }
  })

/**
 * Ensures the Terminal-Bench task catalog (`TB 4.1` + `TB 2.0`) is present under
 * `~/.openagents/tbench/terminal-bench` by performing an atomic shallow clone from
 * `https://github.com/harbor-framework/terminal-bench.git` (or updating when `forceUpdate` is set).
 */
const syncTBenchCatalogImpl = async (options?: {
  readonly catalogOptions?: TBenchCatalogOptions | undefined
  readonly forceUpdate?: boolean | undefined
  readonly progress?: TBenchProgressCallbacks | undefined
}): Promise<TBenchCatalogSyncResult> => {
  const catalogOpts = options?.catalogOptions
  const env = catalogOpts?.env ?? process.env
  const repoDir = resolveManagedTBenchRepoDir(catalogOpts)

  if (!options?.forceUpdate) {
    const existing = discoverTBenchCatalog(catalogOpts)
    if (existing.length > 0) {
      return { ok: true, action: "already_present", repoDir, tasks: existing }
    }
    if (env["TBENCH_NO_AUTO_SYNC"] === "1") {
      return {
        ok: false,
        action: "disabled",
        repoDir,
        tasks: [],
        error: "TBENCH_NO_AUTO_SYNC=1 disabled automatic Terminal-Bench catalog sync."
      }
    }
  }

  const gitBin = resolveExecutableOnSystem("git", env)
  if (!gitBin) {
    const existing = discoverTBenchCatalog(catalogOpts)
    return {
      ok: existing.length > 0,
      action: "disabled",
      repoDir,
      tasks: existing,
      error:
        "git CLI not found on PATH; cannot sync Terminal-Bench catalog into ~/.openagents/tbench."
    }
  }

  const repoUrl = env["TBENCH_REPO_URL"]?.trim() || DEFAULT_TBENCH_UPSTREAM_REPO_URL
  const repoRef = env["TBENCH_REPO_REF"]?.trim() || DEFAULT_TBENCH_UPSTREAM_REF
  await fsp.mkdir(path.dirname(repoDir), { recursive: true }).catch(() => undefined)

  const stepId = "tbench-catalog-sync"
  if (fs.existsSync(path.join(repoDir, ".git")) && options?.forceUpdate) {
    const label = `[tbench sync] Update Terminal-Bench catalog (${repoRef})`
    options?.progress?.onStatus?.("Updating Terminal-Bench catalog…", repoDir)
    options?.progress?.onStepStart?.(stepId, label)
    const fetchRes = await runGitSubprocess({
      gitBin,
      args: ["-C", repoDir, "fetch", "--depth", "1", "origin", repoRef],
      env,
      timeoutMs: 120_000,
      onLine: (line) => options?.progress?.onStepOutput?.(stepId, line)
    })
    if (fetchRes.exitCode === 0) {
      const resetRes = await runGitSubprocess({
        gitBin,
        args: ["-C", repoDir, "reset", "--hard", "FETCH_HEAD"],
        env,
        timeoutMs: 30_000
      })
      const updatedTasks = discoverTBenchCatalog(catalogOpts)
      options?.progress?.onStepFinish?.(stepId, {
        commandLabel: label,
        exitCode: resetRes.exitCode,
        output: `Updated ${repoDir} (${updatedTasks.length} tasks)\n${resetRes.output}`
      })
      if (resetRes.exitCode === 0) {
        return { ok: true, action: "updated", repoDir, tasks: updatedTasks }
      }
    }
  }

  const stageDir = `${repoDir}.tmp-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`
  const cloneLabel = `[tbench sync] Download Terminal-Bench 4.1 + 2.0 catalog into ~/.openagents/tbench`
  options?.progress?.onStatus?.(
    "Downloading Terminal-Bench tasks…",
    `${repoUrl} -> ~/.openagents/tbench/terminal-bench`
  )
  options?.progress?.onStepStart?.(stepId, cloneLabel)

  const cloneRes = await runGitSubprocess({
    gitBin,
    args: [
      "clone",
      "--depth",
      "1",
      "--branch",
      repoRef,
      "--single-branch",
      "--progress",
      repoUrl,
      stageDir
    ],
    env,
    timeoutMs: 180_000,
    onLine: (line) => {
      options?.progress?.onStepOutput?.(stepId, line)
      options?.progress?.onStatus?.("Downloading Terminal-Bench tasks…", line.slice(0, 100))
    }
  })

  if (cloneRes.exitCode !== 0) {
    await fsp.rm(stageDir, { recursive: true, force: true }).catch(() => undefined)
    options?.progress?.onStepFinish?.(stepId, {
      commandLabel: cloneLabel,
      exitCode: cloneRes.exitCode || 1,
      timedOut: cloneRes.timedOut,
      output: cloneRes.output
    })
    const fallback = discoverTBenchCatalog(catalogOpts)
    return {
      ok: fallback.length > 0,
      action: "cloned",
      repoDir,
      tasks: fallback,
      error: `Failed to clone ${repoUrl} (exit ${cloneRes.exitCode}): ${cloneRes.output.slice(-600)}`
    }
  }

  try {
    if (fs.existsSync(repoDir)) {
      const backupDir = `${repoDir}.bak-${Date.now()}`
      await fsp.rename(repoDir, backupDir)
      try {
        await fsp.rename(stageDir, repoDir)
      } catch {
        await fsp.rename(backupDir, repoDir).catch(() => undefined)
        throw new TBenchCatalogError({ message: `Failed to activate staged catalog at ${repoDir}` })
      }
      await fsp.rm(backupDir, { recursive: true, force: true }).catch(() => undefined)
    } else {
      await fsp.rename(stageDir, repoDir)
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    await fsp.rm(stageDir, { recursive: true, force: true }).catch(() => undefined)
    options?.progress?.onStepFinish?.(stepId, {
      commandLabel: cloneLabel,
      exitCode: 1,
      output: message
    })
    return {
      ok: false,
      action: "cloned",
      repoDir,
      tasks: discoverTBenchCatalog(catalogOpts),
      error: message
    }
  }

  const syncedTasks = discoverTBenchCatalog(catalogOpts)
  options?.progress?.onStepFinish?.(stepId, {
    commandLabel: cloneLabel,
    exitCode: 0,
    output: `Synced ${syncedTasks.length} Terminal-Bench tasks into ${repoDir}`
  })
  return {
    ok: syncedTasks.length > 0,
    action: "cloned",
    repoDir,
    tasks: syncedTasks
  }
}

export const ensureTBenchCatalogSynced = async (options?: {
  readonly catalogOptions?: TBenchCatalogOptions | undefined
  readonly forceUpdate?: boolean | undefined
  readonly progress?: TBenchProgressCallbacks | undefined
}): Promise<TBenchCatalogSyncResult> => {
  const repoDir = resolveManagedTBenchRepoDir(options?.catalogOptions)
  const active = inFlightSyncByDir.get(repoDir)
  if (active) return active

  const promise = syncTBenchCatalogImpl(options)

  inFlightSyncByDir.set(repoDir, promise)
  try {
    return await promise
  } finally {
    inFlightSyncByDir.delete(repoDir)
  }
}
