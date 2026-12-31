#!/usr/bin/env node
/**
 * Offline Coalesce, Effuse & UI documentation path resolver (`#15084`).
 *
 * Pure Node (`node:fs`, `node:path`, `node:module`, `node:url`) with zero
 * third-party dependencies and zero network access.
 *
 * Usage:
 *   node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs
 *   node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs architecture
 *   node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --effuse
 *   node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --effuse routing
 *   node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --ui
 *   node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --ui gpu-canvas
 *   node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --list
 */

import fs from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

function isBoundaryDirectory(dir) {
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

function collectAnchorDirs(startDir) {
  const anchors = []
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

function isExistingDir(candidate) {
  try {
    return fs.statSync(candidate).isDirectory()
  } catch {
    return false
  }
}

function readPackageName(dir) {
  const pkgJsonPath = path.join(dir, "package.json")
  try {
    const raw = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"))
    return typeof raw?.name === "string" ? raw.name : null
  } catch {
    return null
  }
}

function resolveTargetPackageInfo(options) {
  if (options.ui) {
    return {
      pkgName: "@openagentsinc/ui",
      shortFolder: "ui",
      envKey: "UI_DOCS_ROOT"
    }
  }
  if (options.effuse) {
    return {
      pkgName: "@openagentsinc/server-core",
      shortFolder: "effuse",
      envKey: "EFFUSE_DOCS_ROOT"
    }
  }
  return {
    pkgName: "@openagentsinc/coalesce",
    shortFolder: "coalesce",
    envKey: "COALESCE_DOCS_ROOT"
  }
}

function candidateDirsForAnchor(anchor, pkgName, shortFolder) {
  const monorepoSubdir = path.join("packages", shortFolder, "docs")
  const candidates = []

  const pkgJson = path.join(anchor, "package.json")
  if (fs.existsSync(pkgJson)) {
    try {
      const req = createRequire(pkgJson)
      const resolvedPkg = req.resolve(`${pkgName}/package.json`)
      candidates.push(path.join(path.dirname(resolvedPkg), "docs"))
    } catch {
      // Fall through to direct filesystem checks when node_modules is not linked yet.
    }
  }

  candidates.push(path.join(anchor, "node_modules", ...pkgName.split("/"), "docs"))
  candidates.push(path.join(anchor, monorepoSubdir))

  const anchorPkgName = readPackageName(anchor)
  if (anchorPkgName === pkgName) {
    candidates.push(path.join(anchor, "docs"))
  } else if (
    anchorPkgName === "@openagentsinc/coalesce" ||
    anchorPkgName === "@openagentsinc/server-core" ||
    anchorPkgName === "@openagentsinc/ui" ||
    anchorPkgName === "@openagentsinc/coalesce-cli" ||
    anchorPkgName === "@openagentsinc/server-core-cli"
  ) {
    candidates.push(path.resolve(anchor, "..", shortFolder, "docs"))
  }

  return candidates
}

export function resolveCoalesceDocsDir(options = {}) {
  const { pkgName, shortFolder, envKey } = resolveTargetPackageInfo(options)
  const cwd = options.cwd ? path.resolve(options.cwd) : process.cwd()
  const explicitRoot = options.root
    ? path.resolve(options.root)
    : process.env[envKey]
      ? path.resolve(process.env[envKey])
      : process.env["COALESCE_DOCS_ROOT"]
        ? path.resolve(process.env["COALESCE_DOCS_ROOT"])
        : null

  const searched = []
  const pushAndCheck = (candidate) => {
    const resolved = path.resolve(candidate)
    if (!searched.includes(resolved)) searched.push(resolved)
    return isExistingDir(resolved) ? resolved : null
  }

  if (explicitRoot) {
    for (const candidate of candidateDirsForAnchor(explicitRoot, pkgName, shortFolder)) {
      const hit = pushAndCheck(candidate)
      if (hit) return { docsDir: hit, searched }
    }
    if (isExistingDir(explicitRoot) && fs.existsSync(path.join(explicitRoot, "documentation.md"))) {
      return { docsDir: explicitRoot, searched }
    }
    return { docsDir: null, searched }
  }

  const anchors = [...collectAnchorDirs(cwd), ...collectAnchorDirs(__dirname)]
  const seenAnchors = new Set()
  for (const anchor of anchors) {
    if (seenAnchors.has(anchor)) continue
    seenAnchors.add(anchor)
    for (const candidate of candidateDirsForAnchor(anchor, pkgName, shortFolder)) {
      const hit = pushAndCheck(candidate)
      if (hit) return { docsDir: hit, searched }
    }
  }

  return { docsDir: null, searched }
}

function parseCliArgs(argv) {
  let ui = false
  let effuse = false
  let list = false
  let help = false
  let root = null
  let topic = null

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--ui") {
      ui = true
    } else if (arg === "--effuse") {
      effuse = true
    } else if (arg === "--list") {
      list = true
    } else if (arg === "--help" || arg === "-h") {
      help = true
    } else if (arg === "--root") {
      const val = argv[++i]
      if (!val) {
        return { error: "Missing directory argument after --root." }
      }
      root = val
    } else if (arg.startsWith("-")) {
      return { error: `Unknown flag: ${arg}` }
    } else if (topic === null) {
      topic = arg
    } else {
      return { error: `Unexpected extra positional argument: ${arg}` }
    }
  }

  if (ui && effuse) {
    return { error: "Cannot combine --ui and --effuse in the same invocation." }
  }

  return { ui, effuse, list, help, root, topic, error: null }
}

function printUsage(stream) {
  stream.write(
    [
      "Usage: node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs [--effuse | --ui] [--list] [--root <dir>] [topic]",
      "",
      "Examples:",
      "  node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs",
      "  node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs architecture",
      "  node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --effuse routing",
      "  node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --ui gpu-canvas",
      "  node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --list"
    ].join("\n") + "\n"
  )
}

function main() {
  const parsed = parseCliArgs(process.argv.slice(2))
  if (parsed.error) {
    process.stderr.write(`docs-path error: ${parsed.error}\n`)
    printUsage(process.stderr)
    process.exit(1)
  }
  if (parsed.help) {
    printUsage(process.stdout)
    process.exit(0)
  }

  const { pkgName } = resolveTargetPackageInfo(parsed)
  const { docsDir, searched } = resolveCoalesceDocsDir({
    ui: parsed.ui,
    effuse: parsed.effuse,
    root: parsed.root
  })

  if (!docsDir) {
    process.stderr.write(
      [
        `docs-path error: Could not locate offline docs/ directory for ${pkgName}.`,
        `Install ${pkgName} (pnpm install) or run inside a Coalesce workspace.`,
        `Searched:`,
        ...searched.map((p) => `  - ${p}`)
      ].join("\n") + "\n"
    )
    process.exit(1)
  }

  if (parsed.list) {
    const files = fs
      .readdirSync(docsDir)
      .filter((f) => f.endsWith(".md"))
      .sort((a, b) => a.localeCompare(b))
    for (const file of files) {
      process.stdout.write(`${path.join(docsDir, file)}\n`)
    }
    process.exit(0)
  }

  if (parsed.topic !== null) {
    const slug = parsed.topic.replace(/\.md$/i, "")
    if (!/^[a-z0-9][a-z0-9-]*$/i.test(slug)) {
      process.stderr.write(
        `docs-path error: Invalid topic slug "${parsed.topic}". Expected an alphanumeric/kebab-case guide name such as "architecture" or "psionic-ai".\n`
      )
      process.exit(1)
    }
    const targetFile = path.join(docsDir, `${slug}.md`)
    if (!fs.existsSync(targetFile)) {
      const available = fs
        .readdirSync(docsDir)
        .filter((f) => f.endsWith(".md"))
        .map((f) => f.replace(/\.md$/i, ""))
        .sort((a, b) => a.localeCompare(b))
      const lines = [
        `docs-path error: Guide "${slug}.md" was not found in ${docsDir}.`,
        available.length > 0 ? `Available guides: ${available.join(", ")}` : "No Markdown guides found in directory."
      ]
      if (!parsed.effuse && !parsed.ui) {
        const effuseLookup = resolveCoalesceDocsDir({ effuse: true, root: parsed.root })
        if (effuseLookup.docsDir && fs.existsSync(path.join(effuseLookup.docsDir, `${slug}.md`))) {
          lines.push(`Tip: "${slug}.md" belongs to @openagentsinc/server-core — re-run with --effuse.`)
        }
      }
      process.stderr.write(lines.join("\n") + "\n")
      process.exit(1)
    }
    process.stdout.write(`${path.resolve(targetFile)}\n`)
    process.exit(0)
  }

  process.stdout.write(`${path.resolve(docsDir)}\n`)
}

function isDirectExecution() {
  if (!process.argv[1]) return false
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename)
  } catch {
    return path.resolve(process.argv[1]) === __filename
  }
}

if (isDirectExecution()) {
  main()
}
