/**
 * Zeratul v0 Programmatic Repo & Log Slicer (`rlmRuntime.ts`).
 *
 * Chunks large tool outputs and repository candidates (`> 2K` tokens) into bounded
 * `< 1.5K`-token slices (`<= 5,200` chars — safely below the `2,048`-token multi-chunk
 * boundary) and fans them across bounded-concurrency packed `Zealot` calls so raw
 * `50 KB` build/test logs never pollute `PQ4A`'s crafted context.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import type { DecisionEndpoint } from "../../providers/systemOneDecision.ts"
import {
  pruneLogChunkEffect,
  rankEvidenceCandidatesBatchEffect,
  type CandidateFileInput
} from "./systemOneClient.ts"
import {
  hasExtensionInSet,
  isNoisyBuildOrErrorLogCommand as isNoisyBuildOrErrorLogCommandImpl,
  normalizeSlashes,
  splitLines,
  stripLeadingDotSlash
} from "./textAndShellSyntax.ts"
import {
  buildCompactSymbolSkeleton,
  type ZeratulEvidenceEntry
} from "./workingMemory.ts"

export const MAX_RLM_CHUNK_CHARS = 5_000
export const MAX_RLM_CHUNK_LINES = 80
export const MAX_RLM_CHUNKS_PER_SWEEP = 8
export const RLM_PRUNE_THRESHOLD_CHARS = 1_800

export interface RlmTextChunk {
  readonly index: number
  readonly startLine: number
  readonly endLine: number
  readonly lines: ReadonlyArray<string>
}

export function chunkLinesForZealot(
  rawText: string,
  maxLines = MAX_RLM_CHUNK_LINES,
  maxChars = MAX_RLM_CHUNK_CHARS
): ReadonlyArray<RlmTextChunk> {
  const allLines = splitLines(rawText)
  if (allLines.length === 0) return []

  const chunks: Array<RlmTextChunk> = []
  let curLines: Array<string> = []
  let curChars = 0
  let chunkStartLine = 1

  for (let i = 0; i < allLines.length; i += 1) {
    const line = allLines[i]!.slice(0, 500)
    const nextChars = curChars + line.length + 1
    if (curLines.length > 0 && (curLines.length >= maxLines || nextChars > maxChars)) {
      chunks.push({
        index: chunks.length,
        startLine: chunkStartLine,
        endLine: chunkStartLine + curLines.length - 1,
        lines: curLines
      })
      curLines = []
      curChars = 0
      chunkStartLine = i + 1
    }
    curLines.push(line)
    curChars += line.length + 1
  }

  if (curLines.length > 0) {
    chunks.push({
      index: chunks.length,
      startLine: chunkStartLine,
      endLine: chunkStartLine + curLines.length - 1,
      lines: curLines
    })
  }

  if (chunks.length <= MAX_RLM_CHUNKS_PER_SWEEP) {
    return chunks
  }

  // Keep first 2 chunks (command startup / compiler header) + last (MAX - 2) chunks (errors & summary)
  const headCount = 2
  const tailCount = MAX_RLM_CHUNKS_PER_SWEEP - headCount
  return [...chunks.slice(0, headCount), ...chunks.slice(chunks.length - tailCount)]
}

export interface PrunedToolOutputResult {
  readonly prunedText: string
  readonly rawLineCount: number
  readonly keptLineCount: number
  readonly latencyMs: number
  readonly wasPruned: boolean
}

export function isNoisyBuildOrErrorLogCommand(command: string): boolean {
  return isNoisyBuildOrErrorLogCommandImpl(command)
}

export function pruneToolOutputWithRlmEffect(input: {
  readonly rawOutput: string
  readonly toolName: string
  readonly command?: string | undefined
  readonly ok?: boolean | undefined
  readonly maxOutputChars?: number | undefined
  readonly endpoint?: DecisionEndpoint | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Effect.Effect<PrunedToolOutputResult> {
  return Effect.gen(function* () {
    const maxChars = input.maxOutputChars ?? 2_400
    const allLines = splitLines(input.rawOutput)
    const lowerTool = input.toolName.trim().toLowerCase()
    const isShell = lowerTool === "bash" || lowerTool === "shell"
    const isErrorOrNoisyLog =
      input.ok === false || (isShell && isNoisyBuildOrErrorLogCommand(input.command ?? ""))

    // Clean inspection / data / script stdout (`cat`, `sed`, `strings`, `dd`, `python3`, `find`, `grep`, `git`):
    // NEVER apply error-log filtering ("keep only error/stack-trace lines"), which strips normal source/data lines!
    if (!isErrorOrNoisyLog) {
      if (input.rawOutput.length <= maxChars) {
        return {
          prunedText: input.rawOutput,
          rawLineCount: allLines.length,
          keptLineCount: allLines.length,
          latencyMs: 0,
          wasPruned: false
        }
      }
      const headBudget = Math.floor((maxChars - 96) * 0.72)
      const tailBudget = Math.max(120, maxChars - 96 - headBudget)
      const headLines: Array<string> = []
      let headUsed = 0
      for (let i = 0; i < allLines.length; i += 1) {
        const line = allLines[i]!.slice(0, 500)
        if (headLines.length > 0 && headUsed + line.length + 1 > headBudget) break
        headLines.push(line)
        headUsed += line.length + 1
      }
      const tailLines: Array<string> = []
      let tailUsed = 0
      for (let i = allLines.length - 1; i >= headLines.length; i -= 1) {
        const line = allLines[i]!.slice(0, 500)
        if (tailLines.length > 0 && tailUsed + line.length + 1 > tailBudget) break
        tailLines.unshift(line)
        tailUsed += line.length + 1
      }
      const omitted = Math.max(0, allLines.length - headLines.length - tailLines.length)
      const windowed =
        omitted > 0
          ? `${headLines.join("\n")}\n... [${omitted} middle lines omitted; inspect target range with sed -n '${headLines.length + 1},${Math.min(allLines.length, headLines.length + 120)}p'] ...\n${tailLines.join("\n")}`
          : headLines.join("\n")
      return {
        prunedText: windowed.slice(0, maxChars),
        rawLineCount: allLines.length,
        keptLineCount: headLines.length + tailLines.length,
        latencyMs: 0,
        wasPruned: omitted > 0
      }
    }

    if (input.rawOutput.length <= RLM_PRUNE_THRESHOLD_CHARS && allLines.length <= 36) {
      return {
        prunedText: input.rawOutput.slice(0, maxChars),
        rawLineCount: allLines.length,
        keptLineCount: allLines.length,
        latencyMs: 0,
        wasPruned: false
      }
    }

    const chunks = chunkLinesForZealot(input.rawOutput)
    const results = yield* Effect.forEach(
      chunks,
      (chunk) =>
        pruneLogChunkEffect({
          lines: chunk.lines,
          endpoint: input.endpoint,
          fetchImpl: input.fetchImpl
        }),
      { concurrency: 4 }
    )

    let totalLatencyMs = 0
    const mergedLines: Array<string> = []
    for (const r of results) {
      totalLatencyMs += r.latencyMs
      mergedLines.push(...r.prunedLines)
    }

    const deduped: Array<string> = []
    for (const line of mergedLines) {
      if (deduped.length > 0 && deduped[deduped.length - 1] === line) continue
      deduped.push(line)
    }

    let joined = deduped.join("\n")
    if (joined.length > maxChars) {
      const half = Math.floor((maxChars - 48) / 2)
      joined = `${joined.slice(0, half)}\n... [Zealot-MetaAttn capped middle] ...\n${joined.slice(joined.length - half)}`
    }

    return {
      prunedText: joined,
      rawLineCount: allLines.length,
      keptLineCount: deduped.length,
      latencyMs: Number(totalLatencyMs.toFixed(3)),
      wasPruned: true
    }
  })
}

const IGNORED_SCAN_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".turbo",
  "coverage",
  "vendor"
])

const CODE_FILE_EXTS = new Set([
  "ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs",
  "py", "rs", "go", "c", "cc", "cpp", "h", "hpp",
  "coax", "json", "toml", "yaml", "yml", "sh"
])

const PROJECT_ROOT_MARKERS = [
  ".git",
  "package.json",
  "Cargo.toml",
  "pyproject.toml",
  "go.mod",
  "coax.toml",
  "Makefile",
  "CMakeLists.txt",
  "WORKSPACE",
  "MODULE.bazel"
] as const

function isBroadNonProjectRootDir(resolvedRoot: string): boolean {
  const norm = path.resolve(resolvedRoot)
  const home = path.resolve(os.homedir())
  if (
    norm === path.parse(norm).root ||
    norm === "/Users" ||
    norm === "/home" ||
    norm === "/Volumes" ||
    norm === home ||
    norm === path.join(home, "Desktop") ||
    norm === path.join(home, "Documents") ||
    norm === path.join(home, "Downloads") ||
    norm === path.join(home, "Library")
  ) {
    return true
  }
  return !PROJECT_ROOT_MARKERS.some((marker) => {
    try {
      return fs.existsSync(path.join(norm, marker))
    } catch {
      return false
    }
  })
}

/**
 * Bounded shallow workspace candidate collector (`<= 48` files, scoped strictly inside `cwd`)
 * feeding symbol skeletons to `oa.zealot.evidence.v2` without walking global directories.
 */
export function discoverWorkspaceCandidateSkeletons(
  cwd: string,
  hintPaths: ReadonlyArray<string> = [],
  maxFiles = 32
): ReadonlyArray<CandidateFileInput> {
  const seen = new Set<string>()
  const out: Array<CandidateFileInput> = []
  const resolvedRoot = path.resolve(cwd)

  const tryAddFile = (relPath: string): void => {
    const cleanRel = stripLeadingDotSlash(normalizeSlashes(relPath))
    if (seen.has(cleanRel) || out.length >= maxFiles) return
    const full = path.resolve(resolvedRoot, cleanRel)
    if (!full.startsWith(resolvedRoot)) return
    try {
      const st = fs.statSync(full)
      if (!st.isFile() || st.size <= 0 || st.size > 256 * 1024) return
      seen.add(cleanRel)
      const content = fs.readFileSync(full, "utf8")
      out.push({
        path: cleanRel,
        symbolSkeleton: buildCompactSymbolSkeleton(content, 20)
      })
    } catch {
      // ignore unreadable candidate
    }
  }

  for (const hint of hintPaths) {
    tryAddFile(hint)
  }

  // Never walk $HOME, /, or non-project directories (prevents leaking unrelated directories like ~/emsdk-ue and macOS TCC walks).
  if (isBroadNonProjectRootDir(resolvedRoot)) {
    return out
  }

  const walkBounded = (dir: string, depth: number): void => {
    if (depth > 3 || out.length >= maxFiles) return
    let entries: Array<fs.Dirent> = []
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (out.length >= maxFiles) break
      if (entry.name.startsWith(".") && entry.name !== ".agents") continue
      if (IGNORED_SCAN_DIRS.has(entry.name)) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walkBounded(full, depth + 1)
      } else if (entry.isFile() && hasExtensionInSet(entry.name, CODE_FILE_EXTS)) {
        const rel = path.relative(resolvedRoot, full)
        tryAddFile(rel)
      }
    }
  }

  walkBounded(resolvedRoot, 0)
  return out
}

export function rankWorkspaceFilesWithRlmEffect(input: {
  readonly goal: string
  readonly candidates: ReadonlyArray<CandidateFileInput>
  readonly endpoint?: DecisionEndpoint | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Effect.Effect<{
  readonly entries: ReadonlyArray<ZeratulEvidenceEntry>
  readonly latencyMs: number
}> {
  return Effect.gen(function* () {
    if (input.candidates.length === 0) {
      return { entries: [], latencyMs: 0 }
    }
    const batches: Array<ReadonlyArray<CandidateFileInput>> = []
    for (let i = 0; i < Math.min(input.candidates.length, 32); i += 8) {
      batches.push(input.candidates.slice(i, i + 8))
    }
    const batchResults = yield* Effect.forEach(
      batches,
      (batch) =>
        rankEvidenceCandidatesBatchEffect({
          goal: input.goal,
          candidates: batch,
          endpoint: input.endpoint,
          fetchImpl: input.fetchImpl
        }),
      { concurrency: 4 }
    )
    let latencyMs = 0
    const all: Array<ZeratulEvidenceEntry> = []
    for (const res of batchResults) {
      latencyMs += res.latencyMs
      all.push(...res.entries)
    }
    all.sort((a, b) => b.score - a.score)
    return {
      entries: all.slice(0, 12),
      latencyMs: Number(latencyMs.toFixed(3))
    }
  })
}
