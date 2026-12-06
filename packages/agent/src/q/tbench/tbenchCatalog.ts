// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 module — Terminal-Bench task catalog discovery, task.toml parser & canary-safe instruction loader).
import { spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type {
  ResolveTBenchTaskInput,
  TBenchCatalogOptions,
  TBenchProgressCallbacks,
  TBenchSuiteId,
  TBenchTaskDescriptor
} from "./tbenchTypes.ts"

export const DEFAULT_TBENCH_UPSTREAM_REPO_URL =
  "https://github.com/harbor-framework/terminal-bench.git"
export const DEFAULT_TBENCH_UPSTREAM_REF = "main"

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
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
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

const CANARY_LINE_RE =
  /^\s*(?:#|<!--).*?(?:BENCHMARK DATA SHOULD NEVER APPEAR|harbor-canary|terminal-bench-canary).*?(?:-->)?\s*$/gim

export const stripTBenchCanaryComments = (raw: string): string =>
  raw.replace(CANARY_LINE_RE, "").trim()

const unquoteTomlString = (raw: string): string => {
  const trimmed = raw.trim()
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed
      .slice(1, -1)
      .replace(/\\n/g, "\n")
      .replace(/\\t/g, "\t")
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, "\\")
  }
  return trimmed
}

const parseTomlStringArray = (raw: string): Array<string> => {
  const inner = raw.trim()
  if (!inner.startsWith("[") || !inner.endsWith("]")) return []
  const body = inner.slice(1, -1).trim()
  if (body.length === 0) return []
  const out: Array<string> = []
  const re = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'/g
  let m: RegExpExecArray | null
  while ((m = re.exec(body)) !== null) {
    const val = (m[1] ?? m[2] ?? "").trim()
    if (val.length > 0) out.push(val)
  }
  return out
}

/**
 * Lightweight, zero-dependency parser for Harbor / Terminal-Bench `task.toml` files
 * supporting top-level keys, `[task]`, `[metadata]`, `[environment]`, `[agent]`, and `[verifier]`,
 * including multiline `artifacts = [\n ... \n]` arrays.
 */
export const parseHarborTaskToml = (
  tomlText: string
): Record<string, Record<string, string | number | boolean | ReadonlyArray<string>>> => {
  const result: Record<string, Record<string, string | number | boolean | ReadonlyArray<string>>> = {
    root: {}
  }
  let section = "root"
  const lines = tomlText.split(/\r?\n/)

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i]!
    const hashIdx = (() => {
      let inDouble = false
      let inSingle = false
      for (let c = 0; c < rawLine.length; c += 1) {
        const ch = rawLine[c]!
        if (ch === '"' && !inSingle && rawLine[c - 1] !== "\\") inDouble = !inDouble
        else if (ch === "'" && !inDouble) inSingle = !inSingle
        else if (ch === "#" && !inDouble && !inSingle) return c
      }
      return -1
    })()
    const clean = (hashIdx >= 0 ? rawLine.slice(0, hashIdx) : rawLine).trim()
    if (clean.length === 0) continue

    if (clean.startsWith("[[") && clean.endsWith("]]")) {
      section = clean.slice(2, -2).trim()
      if (!result[section]) result[section] = {}
      continue
    }
    if (clean.startsWith("[") && clean.endsWith("]")) {
      section = clean.slice(1, -1).trim()
      if (!result[section]) result[section] = {}
      continue
    }

    const eqIdx = clean.indexOf("=")
    if (eqIdx <= 0) continue
    const key = clean.slice(0, eqIdx).trim()
    let valText = clean.slice(eqIdx + 1).trim()

    if (valText.startsWith("[") && !valText.endsWith("]")) {
      const parts = [valText]
      while (i + 1 < lines.length) {
        i += 1
        const nextLine = lines[i]!
        const nextClean = nextLine.replace(/#.*$/, "").trim()
        parts.push(nextClean)
        if (nextClean.endsWith("]")) break
      }
      valText = parts.join(" ")
    }

    const bucket = (result[section] ??= {})
    if (valText.startsWith("[") && valText.endsWith("]")) {
      bucket[key] = parseTomlStringArray(valText)
    } else if (valText === "true" || valText === "false") {
      bucket[key] = valText === "true"
    } else if (/^-?\d+(?:\.\d+)?$/.test(valText)) {
      bucket[key] = Number(valText)
    } else {
      bucket[key] = unquoteTomlString(valText)
    }
  }

  return result
}

export const resolveTBenchSuiteRoots = (
  opts?: TBenchCatalogOptions
): ReadonlyArray<TBenchSuiteRoot> => {
  const env = opts?.env ?? process.env
  const candidates: Array<TBenchSuiteRoot> = []
  const seen = new Set<string>()

  const pushCandidate = (suite: TBenchSuiteId, suiteLabel: string, rawDir: string | undefined): void => {
    if (!rawDir || rawDir.trim().length === 0) return
    const resolved = path.resolve(rawDir.trim())
    if (seen.has(resolved)) return
    try {
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
        seen.add(resolved)
        candidates.push({ suite, suiteLabel, dir: resolved })
      }
    } catch {
      // ignore inaccessible candidate path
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
    const hadStandardSubdirs = fs.existsSync(tasksSub) || fs.existsSync(legacySub)
    if (hadStandardSubdirs) {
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
  pushCandidate(
    "custom",
    "Local TB",
    path.join(resolveOpenAgentsHomeDir(opts), "tbench", "tasks")
  )

  return candidates
}

export const loadTBenchTaskFromDirectory = (
  taskDir: string,
  suite: TBenchSuiteId = "custom",
  suiteLabel = "Custom TB"
): TBenchTaskDescriptor | null => {
  const resolvedDir = path.resolve(taskDir)
  const taskTomlPath = path.join(resolvedDir, "task.toml")
  const instructionPath = path.join(resolvedDir, "instruction.md")
  try {
    if (!fs.existsSync(taskTomlPath) || !fs.existsSync(instructionPath)) {
      return null
    }
    const rawToml = fs.readFileSync(taskTomlPath, "utf8")
    const rawInstruction = fs.readFileSync(instructionPath, "utf8")
    const parsed = parseHarborTaskToml(rawToml)
    const rootSec = parsed["root"] ?? {}
    const taskSec = parsed["task"] ?? {}
    const metaSec = parsed["metadata"] ?? {}
    const envSec = parsed["environment"] ?? {}
    const agentSec = parsed["agent"] ?? {}
    const verSec = parsed["verifier"] ?? {}

    const slug = path.basename(resolvedDir)
    const str = (v: unknown, fallback = ""): string =>
      typeof v === "string" && v.trim().length > 0 ? v.trim() : fallback
    const num = (v: unknown, fallback: number): number =>
      typeof v === "number" && Number.isFinite(v) && v > 0 ? v : fallback
    const arr = (v: unknown): ReadonlyArray<string> =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length > 0) : []

    const name = str(taskSec["name"], `terminal-bench/${slug}`)
    const version = str(taskSec["version"], str(rootSec["schema_version"], "1.0"))
    const description = str(taskSec["description"], "")
    const category = str(metaSec["category"], "general")
    const subcategory = str(metaSec["subcategory"], "")
    const difficulty = str(metaSec["difficulty"], suite === "tb4" ? "tb4.1" : "medium")
    const tags = arr(metaSec["tags"]).length > 0 ? arr(metaSec["tags"]) : arr(taskSec["keywords"])
    const artifacts = arr(rootSec["artifacts"])
    const dockerImageRaw = str(envSec["docker_image"], "")
    const hasEnvironmentDockerfile = fs.existsSync(path.join(resolvedDir, "environment", "Dockerfile"))
    const hasSeparateVerifierDockerfile = fs.existsSync(path.join(resolvedDir, "tests", "Dockerfile"))
    const hasVerifyScript = fs.existsSync(path.join(resolvedDir, "tests", "test.sh"))
    const verifierEnvironmentMode =
      str(verSec["environment_mode"], "same").toLowerCase() === "separate" &&
      hasSeparateVerifierDockerfile
        ? ("separate" as const)
        : ("same" as const)

    const instruction = stripTBenchCanaryComments(rawInstruction)
    if (instruction.length === 0) return null

    return {
      id: `${suite}/${slug}`,
      slug,
      suite,
      suiteLabel,
      taskDir: resolvedDir,
      name,
      version,
      description,
      category,
      subcategory,
      difficulty,
      tags,
      artifacts,
      dockerImage: dockerImageRaw.length > 0 ? dockerImageRaw : null,
      hasEnvironmentDockerfile,
      verifierEnvironmentMode,
      hasSeparateVerifierDockerfile,
      hasVerifyScript,
      cpus: Math.max(1, Math.min(8, Math.round(num(envSec["cpus"], 2)))),
      memoryMb: Math.max(512, Math.min(16_384, Math.round(num(envSec["memory_mb"], 4096)))),
      buildTimeoutSec: Math.max(60, Math.round(num(envSec["build_timeout_sec"], 600))),
      agentTimeoutSec: Math.max(60, Math.round(num(agentSec["timeout_sec"], 900))),
      verifierTimeoutSec: Math.max(60, Math.round(num(verSec["timeout_sec"], 600))),
      instruction
    }
  } catch {
    return null
  }
}

export const discoverTBenchCatalog = (
  opts?: TBenchCatalogOptions
): ReadonlyArray<TBenchTaskDescriptor> => {
  const roots = resolveTBenchSuiteRoots(opts)
  const tasks: Array<TBenchTaskDescriptor> = []
  const seenDirs = new Set<string>()

  for (const root of roots) {
    let entries: Array<fs.Dirent> = []
    try {
      entries = fs.readdirSync(root.dir, { withFileTypes: true })
    } catch {
      continue
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue
      const taskDir = path.join(root.dir, entry.name)
      if (seenDirs.has(taskDir)) continue
      const loaded = loadTBenchTaskFromDirectory(taskDir, root.suite, root.suiteLabel)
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
  }
): ReadonlyArray<TBenchTaskDescriptor> => {
  const suiteFilter = options.suite ?? "auto"
  const rawFilter = (options.filter ?? "").trim().toLowerCase()
  const tokens = rawFilter.split(/\s+/).filter(Boolean)

  return catalog.filter((t) => {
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

export const resolveTBenchTask = (
  input: ResolveTBenchTaskInput
): {
  readonly task: TBenchTaskDescriptor | null
  readonly candidates: ReadonlyArray<TBenchTaskDescriptor>
  readonly error?: string | undefined
} => {
  const rawQuery = input.query.trim()

  // Allow passing an explicit local task directory path (`/tbench /path/to/my-task`).
  if (!input.random && (rawQuery.includes(path.sep) || rawQuery.startsWith("."))) {
    const directCandidate = path.resolve(rawQuery)
    const directLoaded = loadTBenchTaskFromDirectory(directCandidate, "custom", "Custom TB")
    if (directLoaded) {
      return { task: directLoaded, candidates: [directLoaded] }
    }
  }

  const catalog = discoverTBenchCatalog(input.catalogOptions)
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
      filter: rawQuery
    })
    if (matching.length === 0) {
      return {
        task: null,
        candidates: [],
        error: `No Terminal-Bench tasks matched filter "${rawQuery || input.suite || "all"}".`
      }
    }
    // Prefer tasks with cached prebuilt images or lightweight Dockerfiles first when unfiltered,
    // while still sampling uniformly across the filtered pool.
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
  if (exact) {
    return { task: exact, candidates: [exact] }
  }

  const prefixMatches = scoped.filter((t) => t.slug.toLowerCase().startsWith(lowerSlug))
  if (prefixMatches.length === 1) {
    return { task: prefixMatches[0]!, candidates: prefixMatches }
  }

  const substringMatches = filterTBenchTasks(catalog, {
    suite: effectiveSuite,
    filter: cleanSlug
  })
  if (substringMatches.length === 1) {
    return { task: substringMatches[0]!, candidates: substringMatches }
  }

  if (substringMatches.length > 1) {
    return {
      task: substringMatches[0]!,
      candidates: substringMatches
    }
  }

  return {
    task: null,
    candidates: [],
    error: `Unknown Terminal-Bench task "${rawQuery}". Run \`/tbench list\` or \`/tbench list ${cleanSlug}\` to browse ${catalog.length} available tasks.`
  }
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

/**
 * Ensures the Terminal-Bench task catalog (`TB 4.1` + `TB 2.0`) is present under
 * `~/.openagents/tbench/terminal-bench` by performing an atomic shallow clone from
 * `https://github.com/harbor-framework/terminal-bench.git` (or updating when `forceUpdate` is set).
 */
export const ensureTBenchCatalogSynced = async (options?: {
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
      return {
        ok: true,
        action: "already_present",
        repoDir,
        tasks: existing
      }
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

  const active = inFlightSyncByDir.get(repoDir)
  if (active) return active

  const promise = (async (): Promise<TBenchCatalogSyncResult> => {
    const gitBin = resolveExecutableOnSystem("git", env)
    if (!gitBin) {
      const existing = discoverTBenchCatalog(catalogOpts)
      return {
        ok: existing.length > 0,
        action: "disabled",
        repoDir,
        tasks: existing,
        error: "git CLI not found on PATH; cannot sync Terminal-Bench catalog into ~/.openagents/tbench."
      }
    }

    const repoUrl = env["TBENCH_REPO_URL"]?.trim() || DEFAULT_TBENCH_UPSTREAM_REPO_URL
    const repoRef = env["TBENCH_REPO_REF"]?.trim() || DEFAULT_TBENCH_UPSTREAM_REF
    const parentDir = path.dirname(repoDir)
    fs.mkdirSync(parentDir, { recursive: true })

    const stepId = "tbench-catalog-sync"
    const hasGitCheckout = fs.existsSync(path.join(repoDir, ".git"))

    if (hasGitCheckout && options?.forceUpdate) {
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
          return {
            ok: true,
            action: "updated",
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

    try {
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
        fs.rmSync(stageDir, { recursive: true, force: true })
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

      if (fs.existsSync(repoDir)) {
        const backupDir = `${repoDir}.bak-${Date.now()}`
        fs.renameSync(repoDir, backupDir)
        try {
          fs.renameSync(stageDir, repoDir)
          fs.rmSync(backupDir, { recursive: true, force: true })
        } catch (err) {
          fs.renameSync(backupDir, repoDir)
          throw err
        }
      } else {
        fs.renameSync(stageDir, repoDir)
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
    } catch (err) {
      fs.rmSync(stageDir, { recursive: true, force: true })
      const msg = err instanceof Error ? err.message : String(err)
      options?.progress?.onStepFinish?.(stepId, {
        commandLabel: cloneLabel,
        exitCode: 1,
        output: msg
      })
      return {
        ok: false,
        action: "cloned",
        repoDir,
        tasks: discoverTBenchCatalog(catalogOpts),
        error: msg
      }
    }
  })()

  inFlightSyncByDir.set(repoDir, promise)
  try {
    return await promise
  } finally {
    inFlightSyncByDir.delete(repoDir)
  }
}
