#!/usr/bin/env node
/**
 * Code-to-Doc Change Coupling Gate (#14703).
 *
 * Inspects changed files in a git range (default: `origin/main...HEAD` or staged+unstaged diff)
 * against `docs/documentation/surface-map.json`. When a mapped public CLI, route, MCP, SDK, or
 * model surface changes, verifies that either:
 *   1. At least one mapped generated artifact or public `/docs` page was updated in the same range, OR
 *   2. A commit in the range carries an explicit `Docs-Impact: generated-only` or
 *      `Docs-Impact: none (<reason>)` trailer.
 *
 * Usage:
 *   node scripts/check-docs-coupling.mjs [--base origin/main] [--warn-only]
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(scriptDir, "..")
const args = process.argv.slice(2)

const warnOnly = args.includes("--warn-only")
const baseIdx = args.indexOf("--base")
const baseRef = baseIdx >= 0 && args[baseIdx + 1] ? args[baseIdx + 1] : "origin/main"

const mapPath = path.join(repoRoot, "docs/documentation/surface-map.json")
const surfaceMap = JSON.parse(fs.readFileSync(mapPath, "utf8"))

const git = (gitArgs) => {
  try {
    return execFileSync("git", gitArgs, { cwd: repoRoot, encoding: "utf8" }).trim()
  } catch {
    return ""
  }
}

const changedSet = new Set()
const commitDiff = git(["diff", "--name-only", `${baseRef}...HEAD`])
for (const line of commitDiff.split("\n")) {
  if (line.trim()) changedSet.add(line.trim())
}
const worktreeDiff = git(["diff", "--name-only", "HEAD"])
for (const line of worktreeDiff.split("\n")) {
  if (line.trim()) changedSet.add(line.trim())
}

const changedFiles = [...changedSet]
if (changedFiles.length === 0) {
  process.stdout.write("[check:docs:coupling] OK — no changed files relative to base.\n")
  process.exit(0)
}

const commitMessages = git(["log", "--format=%B", `${baseRef}..HEAD`])
const hasDocsImpactTrailer = /^Docs-Impact:\s*(?:generated-only|none\s*\(.+\))/im.test(
  commitMessages
)

const matchesPrefix = (file, prefix) =>
  prefix.endsWith("/") ? file.startsWith(prefix) : file === prefix

const uncoupled = []
for (const surface of surfaceMap.surfaces) {
  const touchedCode = changedFiles.filter(
    (f) =>
      !f.endsWith(".test.ts") &&
      !f.endsWith(".spec.ts") &&
      surface.codePrefixes.some((p) => matchesPrefix(f, p))
  )
  if (touchedCode.length === 0) continue

  const allowedDocTargets = new Set([
    ...surface.generatedArtifacts,
    ...surface.docPages
  ])
  const touchedDocs = changedFiles.filter((f) => allowedDocTargets.has(f))
  if (touchedDocs.length === 0 && !hasDocsImpactTrailer) {
    uncoupled.push({
      id: surface.id,
      touchedCode,
      expectedDocs: [...allowedDocTargets]
    })
  }
}

if (uncoupled.length === 0) {
  process.stdout.write("[check:docs:coupling] OK — all touched public surfaces are coupled to docs/artifacts.\n")
  process.exit(0)
}

const lines = [
  "[check:docs:coupling] Public surface changes detected without coupled /docs or generated artifact updates:"
]
for (const item of uncoupled) {
  lines.push(`  - Surface "${item.id}":`)
  lines.push(`      Changed code: ${item.touchedCode.slice(0, 5).join(", ")}`)
  lines.push(`      Update one of: ${item.expectedDocs.join(", ")}`)
}
lines.push(
  "Run `pnpm --dir apps/web generate:docs` and update the mapped `/docs` guide, or add a commit trailer:",
  "  Docs-Impact: generated-only",
  "  Docs-Impact: none (<short reason>)"
)
const message = `${lines.join("\n")}\n`

if (warnOnly) {
  process.stderr.write(message)
  process.exit(0)
}
process.stderr.write(message)
process.exit(1)
