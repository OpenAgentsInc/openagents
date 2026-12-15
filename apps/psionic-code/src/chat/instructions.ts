/**
 * Layer 2 — Workspace instructions discovery (`AGENTS.md`, `CLAUDE.md`, `.openagents/instructions.md`)
 * and `@path` prompt file-mention expansion (OpenCode & Coder Book ch006 parity).
 */
import fs from "node:fs"
import path from "node:path"
import { resolveWorkspacePath } from "../tools/workspaceTools.ts"

const INSTRUCTION_FILENAMES = [
  "AGENTS.md",
  "CLAUDE.md",
  path.join(".openagents", "instructions.md")
] as const

const MAX_INSTRUCTION_CHARS = 8_000
const MAX_MENTION_FILES = 5
const MAX_MENTION_FILE_BYTES = 6_000

export interface DiscoveredInstructionFile {
  readonly filePath: string
  readonly relativePath: string
  readonly content: string
}

export interface ExpandedFileMentions {
  readonly promptForModel: string
  readonly attachedPaths: ReadonlyArray<string>
}

function findRepoRoot(startDir: string): string {
  let current = path.resolve(startDir)
  for (let depth = 0; depth < 12; depth += 1) {
    if (fs.existsSync(path.join(current, ".git"))) {
      return current
    }
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return path.resolve(startDir)
}

/**
 * Discovers project instruction files (`AGENTS.md`, `CLAUDE.md`, `.openagents/instructions.md`)
 * strictly inside the active workspace / git repository (never walking outside repo root).
 */
export function discoverWorkspaceInstructions(
  cwd: string
): ReadonlyArray<DiscoveredInstructionFile> {
  const resolvedCwd = path.resolve(cwd)
  const repoRoot = findRepoRoot(resolvedCwd)
  const dirsToCheck: Array<string> = []

  let cursor = resolvedCwd
  while (true) {
    dirsToCheck.push(cursor)
    if (cursor === repoRoot) break
    const parent = path.dirname(cursor)
    if (parent === cursor || !parent.startsWith(repoRoot)) break
    cursor = parent
  }
  // Root-first order so closer subdirectory instructions override/supplement root rules
  dirsToCheck.reverse()

  const seen = new Set<string>()
  const found: Array<DiscoveredInstructionFile> = []
  let remainingChars = MAX_INSTRUCTION_CHARS

  for (const dir of dirsToCheck) {
    for (const relName of INSTRUCTION_FILENAMES) {
      if (remainingChars <= 120) break
      const fullPath = path.join(dir, relName)
      if (seen.has(fullPath)) continue
      if (!fs.existsSync(fullPath)) continue
      try {
        const stat = fs.statSync(fullPath)
        if (!stat.isFile()) continue
        const raw = fs.readFileSync(fullPath, "utf8").trim()
        if (raw.length === 0) continue
        seen.add(fullPath)
        const clipped =
          raw.length > remainingChars
            ? `${raw.slice(0, remainingChars)}\n…[truncated workspace instructions]`
            : raw
        remainingChars -= clipped.length
        found.push({
          filePath: fullPath,
          relativePath: path.relative(resolvedCwd, fullPath) || relName,
          content: clipped
        })
      } catch {
        // Ignore unreadable files
      }
    }
  }

  return found
}

export function formatWorkspaceInstructionsBlock(
  files: ReadonlyArray<DiscoveredInstructionFile>
): string {
  if (files.length === 0) return ""
  const blocks = files.map(
    (file) =>
      `<workspace_instructions path="${file.relativePath}">\n${file.content}\n</workspace_instructions>`
  )
  return blocks.join("\n\n")
}

/**
 * Expands `@relative/file.ts` mentions in a user prompt into inline `<attached_file>` context
 * blocks while validating strict workspace confinement. Ignores email addresses (`user@host`).
 */
export function expandPromptFileMentions(prompt: string, cwd: string): ExpandedFileMentions {
  const mentionRegex = /(?:^|[\s([{"'])@([A-Za-z0-9._/\-~]+)/g
  const candidates: Array<string> = []
  const seen = new Set<string>()

  let match = mentionRegex.exec(prompt)
  while (match !== null) {
    const rawRel = (match[1] ?? "").replace(/[.,;:!?)\]}"']+$/, "")
    if (rawRel.length > 0 && !seen.has(rawRel)) {
      seen.add(rawRel)
      candidates.push(rawRel)
    }
    match = mentionRegex.exec(prompt)
  }

  if (candidates.length === 0) {
    return { promptForModel: prompt, attachedPaths: [] }
  }

  const attachedPaths: Array<string> = []
  const blocks: Array<string> = []
  let rootReal = path.resolve(cwd)
  try {
    rootReal = fs.realpathSync(rootReal)
  } catch {
    // Keep resolved path
  }

  for (const rel of candidates) {
    if (attachedPaths.length >= MAX_MENTION_FILES) break
    try {
      const resolved = resolveWorkspacePath(cwd, rel)
      if (!resolved) continue
      const stat = fs.statSync(resolved)
      if (!stat.isFile()) continue
      const buf = fs.readFileSync(resolved)
      const slice = buf.subarray(0, MAX_MENTION_FILE_BYTES)
      // Skip likely binary files containing NUL bytes
      if (slice.includes(0)) continue
      const text = slice.toString("utf8")
      const truncatedNote =
        buf.byteLength > MAX_MENTION_FILE_BYTES
          ? `\n…[truncated ${buf.byteLength - MAX_MENTION_FILE_BYTES} bytes]`
          : ""
      const displayRel = path.relative(rootReal, resolved) || rel
      attachedPaths.push(displayRel)
      blocks.push(`<attached_file path="${displayRel}">\n${text}${truncatedNote}\n</attached_file>`)
    } catch {
      // Non-existent mention token (e.g. `@scope/pkg` or handle) — leave prompt untouched
    }
  }

  if (blocks.length === 0) {
    return { promptForModel: prompt, attachedPaths: [] }
  }

  return {
    promptForModel: `${prompt}\n\n${blocks.join("\n\n")}`,
    attachedPaths
  }
}
