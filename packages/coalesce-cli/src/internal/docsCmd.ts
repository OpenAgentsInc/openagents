/**
 * Offline Effuse Documentation Resolver (`effuse docs`).
 *
 * Pure offline resolution of `@openagentsinc/effuse/docs` (or a caller-specified
 * package docs directory) with zero network calls.
 */
import * as fs from "node:fs"
import { createRequire } from "node:module"
import * as path from "node:path"
import { fileURLToPath } from "node:url"
import type { CliSession } from "./agentMode.ts"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

function isBoundaryDirectory(dir: string): boolean {
  const normalized = path.resolve(dir)
  const parent = path.dirname(normalized)
  if (parent === normalized) return true
  if (
    normalized === "/Users" ||
    normalized === "/home" ||
    normalized === "/Volumes" ||
    normalized === "/tmp" ||
    normalized === "/private/tmp" ||
    normalized === "/var/folders"
  ) {
    return true
  }
  if (parent === "/Users" || parent === "/home" || parent === "/Volumes") {
    return true
  }
  return false
}

function collectAnchorDirs(startDir: string): Array<string> {
  const anchors: Array<string> = []
  let current = path.resolve(startDir)
  for (let depth = 0; depth < 12; depth++) {
    if (isBoundaryDirectory(current)) break
    anchors.push(current)
    if (
      fs.existsSync(path.join(current, ".git")) ||
      fs.existsSync(path.join(current, "pnpm-workspace.yaml"))
    ) {
      break
    }
    const next = path.dirname(current)
    if (next === current) break
    current = next
  }
  return anchors
}

function isExistingDir(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isDirectory()
  } catch {
    return false
  }
}

function readPackageName(dir: string): string | null {
  const pkgJsonPath = path.join(dir, "package.json")
  try {
    const raw = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8")) as { readonly name?: unknown }
    return typeof raw.name === "string" ? raw.name : null
  } catch {
    return null
  }
}

function candidateDirsForAnchor(
  anchor: string,
  pkgName: string,
  monorepoSubdir: string
): Array<string> {
  const candidates: Array<string> = []

  const pkgJson = path.join(anchor, "package.json")
  if (fs.existsSync(pkgJson)) {
    try {
      const req = createRequire(pkgJson)
      const resolvedPkg = req.resolve(`${pkgName}/package.json`)
      candidates.push(path.join(path.dirname(resolvedPkg), "docs"))
    } catch {
      // Fall through to filesystem checks
    }
  }

  candidates.push(path.join(anchor, "node_modules", ...pkgName.split("/"), "docs"))
  candidates.push(path.join(anchor, monorepoSubdir))

  const anchorPkgName = readPackageName(anchor)
  const shortPkgFolder = pkgName.includes("/") ? pkgName.split("/")[1]! : pkgName
  if (anchorPkgName === pkgName) {
    candidates.push(path.join(anchor, "docs"))
  } else if (anchorPkgName?.endsWith("-cli")) {
    candidates.push(path.resolve(anchor, "..", shortPkgFolder, "docs"))
  }

  return candidates
}

export interface ResolveOfflineDocsOptions {
  readonly packageName?: string | undefined
  readonly monorepoSubdir?: string | undefined
  readonly envVarName?: string | undefined
  readonly cwd?: string | undefined
  readonly root?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}

export interface ResolvedOfflineDocsDir {
  readonly docsDir: string | null
  readonly searched: ReadonlyArray<string>
}

export function resolveOfflineDocsDir(
  options: ResolveOfflineDocsOptions = {}
): ResolvedOfflineDocsDir {
  const pkgName = options.packageName ?? "@openagentsinc/server-core"
  const shortFolder = pkgName.includes("/") ? pkgName.split("/")[1]! : pkgName
  const monorepoSubdir = options.monorepoSubdir ?? path.join("packages", shortFolder, "docs")
  const envVarName = options.envVarName ?? "EFFUSE_DOCS_ROOT"
  const cwd = options.cwd ? path.resolve(options.cwd) : process.cwd()
  const env = options.env ?? process.env
  const explicitRoot = options.root
    ? path.resolve(options.root)
    : env[envVarName]
      ? path.resolve(env[envVarName]!)
      : null

  const searched: Array<string> = []
  const pushAndCheck = (candidate: string): string | null => {
    const resolved = path.resolve(candidate)
    if (!searched.includes(resolved)) searched.push(resolved)
    return isExistingDir(resolved) ? resolved : null
  }

  if (explicitRoot) {
    for (const candidate of candidateDirsForAnchor(explicitRoot, pkgName, monorepoSubdir)) {
      const hit = pushAndCheck(candidate)
      if (hit) return { docsDir: hit, searched }
    }
    if (isExistingDir(explicitRoot) && fs.existsSync(path.join(explicitRoot, "documentation.md"))) {
      return { docsDir: explicitRoot, searched }
    }
    return { docsDir: null, searched }
  }

  const anchors = [...collectAnchorDirs(cwd), ...collectAnchorDirs(__dirname)]
  const seenAnchors = new Set<string>()
  for (const anchor of anchors) {
    if (seenAnchors.has(anchor)) continue
    seenAnchors.add(anchor)
    for (const candidate of candidateDirsForAnchor(anchor, pkgName, monorepoSubdir)) {
      const hit = pushAndCheck(candidate)
      if (hit) return { docsDir: hit, searched }
    }
  }

  return { docsDir: null, searched }
}

export const resolveEffuseDocsDir = resolveOfflineDocsDir

export interface DocsCommandParsed {
  readonly topic: string | null
  readonly pathOnly: boolean
  readonly list: boolean
  readonly root?: string | undefined
}

export function parseDocsArgs(argv: ReadonlyArray<string>): DocsCommandParsed {
  let topic: string | null = null
  let pathOnly = false
  let list = false
  let root: string | undefined

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === "--path") {
      pathOnly = true
    } else if (arg === "--list") {
      list = true
    } else if (arg === "--root") {
      const next = argv[++i]
      if (!next) throw new Error("Missing directory argument after --root.")
      root = next
    } else if (
      arg === "--json" ||
      arg === "--agent" ||
      arg === "--no-json" ||
      arg === "--human"
    ) {
      continue
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown docs flag: ${arg}`)
    } else if (topic === null) {
      topic = arg
    } else {
      throw new Error(`Unexpected extra positional argument: ${arg}`)
    }
  }

  return {
    topic,
    pathOnly,
    list,
    ...(root !== undefined ? { root } : {})
  }
}

export function runDocsCommand(params: {
  readonly argv: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly session: CliSession
  readonly packageName?: string | undefined
  readonly envVarName?: string | undefined
}): number {
  const { argv, cwd, env, session } = params
  try {
    const parsed = parseDocsArgs(argv)
    const pkgName = params.packageName ?? "@openagentsinc/server-core"
    const { docsDir, searched } = resolveOfflineDocsDir({
      packageName: pkgName,
      envVarName: params.envVarName,
      cwd,
      root: parsed.root,
      env
    })

    if (!docsDir) {
      throw new Error(
        `Could not locate offline docs directory for ${pkgName}. Searched: ${searched.join(", ")}`
      )
    }

    const availableFiles = fs
      .readdirSync(docsDir)
      .filter((f) => f.endsWith(".md"))
      .sort((a, b) => a.localeCompare(b))
    const topics = availableFiles.map((f) => f.replace(/\.md$/i, ""))

    if (parsed.list) {
      const files = availableFiles.map((f) => path.resolve(docsDir, f))
      if (session.jsonOutput) {
        session.emitSuccess({
          package: pkgName,
          docsPath: path.resolve(docsDir),
          topics,
          files
        })
      } else {
        session.printHuman(files.join("\n"))
      }
      return 0
    }

    if (parsed.topic !== null) {
      const slug = parsed.topic.replace(/\.md$/i, "")
      if (!/^[a-z0-9][a-z0-9-]*$/i.test(slug)) {
        throw new Error(
          `Invalid topic slug "${parsed.topic}". Expected an alphanumeric/kebab-case guide name such as "routing" or "workflows".`
        )
      }
      const targetFile = path.resolve(docsDir, `${slug}.md`)
      if (!fs.existsSync(targetFile)) {
        throw new Error(
          `Guide "${slug}.md" not found in ${docsDir}. Available guides: ${topics.join(", ")}`
        )
      }

      const content = fs.readFileSync(targetFile, "utf8")
      if (session.jsonOutput) {
        session.emitSuccess({
          package: pkgName,
          topic: slug,
          docsPath: targetFile,
          ...(parsed.pathOnly ? {} : { content })
        })
      } else if (parsed.pathOnly) {
        session.printHuman(targetFile)
      } else {
        session.printHuman(content)
      }
      return 0
    }

    const resolvedDir = path.resolve(docsDir)
    if (session.jsonOutput) {
      session.emitSuccess({
        package: pkgName,
        docsPath: resolvedDir,
        topics
      })
    } else {
      session.printHuman(resolvedDir)
    }
    return 0
  } catch (err) {
    session.emitError(err)
    return 1
  }
}
