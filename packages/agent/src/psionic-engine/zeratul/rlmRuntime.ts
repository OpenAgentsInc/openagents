/**
 * Zeratul v0 Programmatic Repo & Log Slicer (`rlmRuntime.ts`).
 *
 * Chunks large tool outputs and repository candidates (`> 2K` tokens) into bounded
 * `< 1.5K`-token slices (`<= 5,200` chars — safely below the `2,048`-token multi-chunk
 * boundary) and fans them across bounded-concurrency packed `Zealot` calls so raw
 * `50 KB` build/test logs never pollute `PQ4A`'s crafted context.
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import type { DecisionEndpoint } from "../../providers/systemOneDecision.ts"
import { compactToolOutputWithDragoon } from "./dragoonClient.ts"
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
import { computeFileContentHash, type FileStateCache } from "../../tools/fileStateCache.ts"
import {
  buildCompactSymbolSkeleton,
  isHomogeneousBinaryOrDataAssetPath,
  type ZeratulEvidenceEntry,
  type ZeratulWorkingMemory
} from "./workingMemory.ts"

export const MAX_RLM_CHUNK_CHARS = 5_000
export const MAX_RLM_CHUNK_LINES = 80
export const MAX_RLM_CHUNKS_PER_SWEEP = 8
export const RLM_PRUNE_THRESHOLD_CHARS = 1_800
export const DRAGOON_INLINE_COMPACT_MIN_BYTES = 1_200

const TRACKED_FILES_CACHE_TTL_MS = 30_000
const trackedFilesCache = new Map<
  string,
  { readonly files: ReadonlyArray<string>; readonly cachedAtMs: number }
>()

export function clearTrackedWorkspaceFilesCacheForTests(): void {
  trackedFilesCache.clear()
}

const SOURCE_TREE_PREFIXES = ["apps/", "packages/", "scripts/", "runtime/", "src/"] as const
const LOW_PRIORITY_TREE_PREFIXES = ["evals/", "docs/", "vendor/"] as const
const TRACKED_SKIP_EXTS = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "ico", "svg", "pdf", "woff", "woff2", "ttf", "otf",
  "wasm", "bin", "dat", "lock", "jsonl", "zip", "tar", "gz", "zst", "mp3", "wav", "mp4",
  "sqlite", "sqlite3", "db", "o", "a", "so", "dylib", "dll"
])
const TRACKED_QUERY_STOP_WORDS = new Set([
  "the", "and", "for", "with", "this", "that", "from", "your", "into", "what", "find",
  "tell", "read", "code", "repo", "repository", "how", "does", "work", "works", "about",
  "summarize", "summary", "explain", "show", "list", "please", "file", "files", "check",
  "inspect", "look", "subsystems", "subsystem", "workspace", "version", "name"
])

export function listTrackedWorkspaceFiles(cwd: string): ReadonlyArray<string> | undefined {
  const root = path.resolve(cwd)
  if (isBroadNonProjectRootDir(root)) return undefined
  const now = Date.now()
  const hit = trackedFilesCache.get(root)
  if (hit && now - hit.cachedAtMs < TRACKED_FILES_CACHE_TTL_MS) {
    return hit.files
  }
  try {
    const out = execFileSync("git", ["ls-files"], {
      cwd: root,
      timeout: 1_500,
      maxBuffer: 8 * 1024 * 1024,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    })
    const files = out.split("\n").filter((f) => f.length > 0)
    if (files.length > 0) {
      trackedFilesCache.set(root, { files, cachedAtMs: now })
      if (trackedFilesCache.size > 16) {
        const oldest = trackedFilesCache.keys().next().value
        if (oldest !== undefined) trackedFilesCache.delete(oldest)
      }
      return files
    }
  } catch {
    // Non-git directory or git unavailable — fall back cleanly
  }
  return undefined
}

function isGrepStyleLine(line: string): boolean {
  const trimmed = line.trim()
  if (trimmed.length === 0) return false
  const firstColon = trimmed.indexOf(":")
  if (firstColon <= 1) return false
  const filePart = trimmed.slice(0, firstColon)
  if (filePart.includes(" ") || filePart.startsWith("http")) return false
  return filePart.includes("/") || filePart.includes(".")
}

function preserveGrepFileLineHits(rawOutput: string, maxChars: number): string {
  const lines = splitLines(rawOutput).filter((l) => l.trim().length > 0)
  const header = lines[0]?.startsWith("Matches for ") ? lines[0] : undefined
  const body = header ? lines.slice(1) : lines
  const sourceFirst = [...body].sort((a, b) => {
    const rank = (s: string): number => {
      if (SOURCE_TREE_PREFIXES.some((p) => s.startsWith(p))) return 0
      if (LOW_PRIORITY_TREE_PREFIXES.some((p) => s.startsWith(p)) || s.includes(".lock") || s.includes(".jsonl")) return 2
      return 1
    }
    return rank(a) - rank(b)
  })
  const kept: Array<string> = header ? [header] : []
  let used = header ? header.length + 1 : 0
  for (const line of sourceFirst) {
    const clipped = line.length > 150 ? `${line.slice(0, 147)}…` : line
    if (kept.length >= 36 || used + clipped.length + 1 > maxChars) break
    kept.push(clipped)
    used += clipped.length + 1
  }
  return kept.join("\n")
}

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
  readonly goal?: string | undefined
  readonly command?: string | undefined
  readonly ok?: boolean | undefined
  readonly exitCode?: number | undefined
  readonly maxOutputChars?: number | undefined
  readonly endpoint?: DecisionEndpoint | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly enableDragoonCompact?: boolean | undefined
}): Effect.Effect<PrunedToolOutputResult> {
  return Effect.gen(function* () {
    const maxChars = input.maxOutputChars ?? 2_400
    const allLines = splitLines(input.rawOutput)
    const lowerTool = input.toolName.trim().toLowerCase()
    const isShell = lowerTool === "bash" || lowerTool === "shell"
    const isGrepTool = lowerTool === "grep" || lowerTool === "rg"
    const rawBytes = Buffer.byteLength(input.rawOutput, "utf8")
    const isErrorOrNoisyLog =
      input.ok === false || (isShell && isNoisyBuildOrErrorLogCommand(input.command ?? ""))

    // Inline Dragoon-Compact (`:8095`) on large tool outputs (`>= 1,200 B`) while preserving exact
    // `grep` `file:line` hits so raw multi-KB dumps never bloat bounded S1 Working Memory.
    if (
      input.enableDragoonCompact !== false &&
      rawBytes >= DRAGOON_INLINE_COMPACT_MIN_BYTES &&
      (isShell || isGrepTool || lowerTool === "glob" || lowerTool === "list")
    ) {
      const grepHasFileLineHits =
        isGrepTool && allLines.some((l) => isGrepStyleLine(l))
      if (grepHasFileLineHits && input.ok !== false) {
        const preserved = preserveGrepFileLineHits(input.rawOutput, Math.min(maxChars, 1_024))
        return {
          prunedText: preserved,
          rawLineCount: allLines.length,
          keptLineCount: splitLines(preserved).length,
          latencyMs: 0,
          wasPruned: preserved.length < input.rawOutput.length
        }
      }
      if (isErrorOrNoisyLog || rawBytes >= 2_400) {
        const dragoonRes = yield* Effect.promise(() =>
          compactToolOutputWithDragoon({
            goal: input.goal ?? input.command ?? input.toolName,
            toolOutput: input.rawOutput.slice(0, 12_000),
            ...(input.exitCode !== undefined ? { exitCode: input.exitCode } : {}),
            fetchImpl: input.fetchImpl
          })
        ).pipe(
          Effect.catchCause(() =>
            Effect.succeed({ ok: false, latencyMs: 0, tokensSaved: 0 } as const)
          )
        )
        if (dragoonRes.ok && dragoonRes.compacted) {
          const baseText =
            input.ok !== false && dragoonRes.compacted.length < 220
              ? `${dragoonRes.compacted}\n${input.rawOutput.slice(0, Math.min(540, Math.max(0, maxChars - dragoonRes.compacted.length - 1)))}`
              : dragoonRes.compacted
          const finalText = baseText.slice(0, maxChars)
          return {
            prunedText: finalText,
            rawLineCount: allLines.length,
            keptLineCount: splitLines(finalText).length,
            latencyMs: Number(dragoonRes.latencyMs.toFixed(3)),
            wasPruned: true
          }
        }
      }
    }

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
    if (depth > 4 || out.length >= maxFiles) return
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

/**
 * Fast `< 5 ms` tracked-file candidate pre-filter using cached `git ls-files` + lexical/source-first
 * scoring (falls back to shallow BFS skeletons on non-git directories). Surfaces deep source files
 * (e.g. `packages/voice/src/VoiceService.ts`, `apps/web/src/server/voiceClusterGateway.ts`) and exact
 * root manifests (`package.json`) in top-48 for single-shot `:8094` `oa.zealot.evidence.v3.7` ranking.
 */
export function discoverTrackedWorkspaceCandidates(
  cwd: string,
  goal: string,
  hintPaths: ReadonlyArray<string> = [],
  maxFiles = 48
): ReadonlyArray<CandidateFileInput> {
  const resolvedRoot = path.resolve(cwd)
  if (isBroadNonProjectRootDir(resolvedRoot)) {
    return discoverWorkspaceCandidateSkeletons(cwd, hintPaths, maxFiles)
  }
  const tracked = listTrackedWorkspaceFiles(resolvedRoot)
  if (!tracked || tracked.length === 0) {
    return discoverWorkspaceCandidateSkeletons(cwd, hintPaths, maxFiles)
  }

  const goalLower = goal.toLowerCase()
  const rawTokens = goalLower
    .split(/[^a-z0-9_.-]+/)
    .filter((t) => t.length >= 3 && !TRACKED_QUERY_STOP_WORDS.has(t))
  const tokens = [...new Set(rawTokens)]
  const hintSet = new Set(
    hintPaths.map((h) => stripLeadingDotSlash(normalizeSlashes(h.trim())).toLowerCase())
  )

  const scored: Array<{ readonly path: string; readonly score: number; readonly matched: boolean }> = []
  for (const rel of tracked) {
    const low = rel.toLowerCase()
    if (!hintSet.has(low) && hasExtensionInSet(rel, TRACKED_SKIP_EXTS) && !goalLower.includes(low)) {
      continue
    }
    const slashIdx = low.lastIndexOf("/")
    const basename = slashIdx >= 0 ? low.slice(slashIdx + 1) : low
    if (basename.startsWith(".") && !goalLower.includes(basename) && !hintSet.has(low)) continue
    let score = 0
    let matched = false
    if (hintSet.has(low)) { score += 60; matched = true }
    if (goalLower.includes(low)) { score += 45; matched = true }
    else if (basename.length >= 5 && basename.includes(".") && goalLower.includes(basename)) { score += 35; matched = true }

    for (const tok of tokens) {
      if (basename === tok || low === tok) { score += 30; matched = true }
      else if (basename.startsWith(tok) || basename.includes(`-${tok}`) || basename.includes(`_${tok}`) || basename.includes(`/${tok}`)) {
        score += 18; matched = true
      } else if (low.includes(`/${tok}/`) || low.startsWith(`${tok}/`)) {
        score += 15; matched = true
      } else if (basename.includes(tok)) {
        score += 8; matched = true
      } else if (low.includes(tok)) {
        score += 4; matched = true
      }
    }

    if (SOURCE_TREE_PREFIXES.some((p) => low.startsWith(p))) score += 3
    else if (slashIdx < 0) score += 1.5
    else if (LOW_PRIORITY_TREE_PREFIXES.some((p) => low.startsWith(p))) score -= 4

    if (basename === "license" || basename === "changelog.md") score -= 8
    else if (hasExtensionInSet(rel, CODE_FILE_EXTS) && !low.endsWith(".json")) score += 2
    if (low.includes(".test.") || low.includes("__tests__") || low.includes("/tests/") || low.includes("androidtest") || /test\.(?:kt|swift|ts|tsx|js)$/.test(low)) {
      score -= 6
    }

    if (matched || tokens.length === 0) {
      scored.push({ path: rel, score, matched })
    }
  }

  if (scored.length === 0) {
    return tracked.slice(0, maxFiles).map((p) => ({ path: p, symbolSkeleton: "" }))
  }
  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.path.localeCompare(b.path)))
  // Round-robin across package/app roots (`packages/<pkg>`, `apps/<app>`, etc.) so one large
  // directory (e.g. `apps/psionic-mobile/ios/`) cannot crowd out sibling subsystems in top-48.
  const bucketKey = (p: string): string => {
    const parts = p.split("/")
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : parts[0] ?? ""
  }
  const exactPinned = scored.filter((x) => x.score >= 35).slice(0, maxFiles)
  const pinnedSet = new Set(exactPinned.map((x) => x.path))
  const buckets = new Map<string, Array<{ readonly path: string; readonly score: number }>>()
  for (const item of scored) {
    if (pinnedSet.has(item.path)) continue
    const k = bucketKey(item.path)
    const arr = buckets.get(k)
    if (arr) arr.push(item)
    else buckets.set(k, [item])
  }
  const orderedBuckets = [...buckets.values()].sort((a, b) => (b[0]?.score ?? 0) - (a[0]?.score ?? 0))
  const picked: Array<string> = exactPinned.map((x) => x.path)
  let roundIdx = 0
  while (picked.length < maxFiles) {
    let addedAny = false
    for (const b of orderedBuckets) {
      if (roundIdx < b.length) {
        picked.push(b[roundIdx]!.path)
        addedAny = true
        if (picked.length >= maxFiles) break
      }
    }
    if (!addedAny) break
    roundIdx += 1
  }
  return picked.map((p) => ({ path: p, symbolSkeleton: "" }))
}

export const S1_PREFETCH_SCORE_THRESHOLD = 0.45 as const
export const S1_PREFETCH_MAX_FILES = 3 as const
export const S1_PREFETCH_MAX_LINES = 120 as const
export const S1_PREFETCH_MAX_BYTES = 128 * 1024

/**
 * `< 50 ms` S1 OS Pre-Fetch Before Round 1: reads top 1-3 high-confidence workspace files
 * (`score >= 0.45` or explicit prompt target, bounded to `<= 120` lines / `<= 128 KiB` each)
 * directly into `WorkingMemory` `FileSlots` (`RecalledFileSlices`) to eliminate serial read rounds.
 */
export function prefetchHighConfidenceWorkspaceFiles(input: {
  readonly cwd: string
  readonly targetFiles: ReadonlyArray<string>
  readonly rankedEntries: ReadonlyArray<ZeratulEvidenceEntry>
  readonly memory: ZeratulWorkingMemory
  readonly fileStateCache?: FileStateCache | undefined
}): ReadonlyArray<string> {
  const resolvedCwd = path.resolve(input.cwd)
  const prefetchCandidates: Array<string> = []
  const seenPrefetch = new Set<string>()
  const addPrefetch = (relPath: string | undefined): void => {
    if (!relPath || prefetchCandidates.length >= S1_PREFETCH_MAX_FILES) return
    const clean = stripLeadingDotSlash(relPath.trim())
    if (!clean || seenPrefetch.has(clean) || isHomogeneousBinaryOrDataAssetPath(clean)) return
    seenPrefetch.add(clean)
    prefetchCandidates.push(clean)
  }
  for (const target of input.targetFiles) addPrefetch(target)
  for (const entry of input.rankedEntries) {
    if (entry.score >= S1_PREFETCH_SCORE_THRESHOLD) addPrefetch(entry.path)
  }
  const loadedPrefetch: Array<string> = []
  for (const relPath of prefetchCandidates) {
    const full = path.resolve(resolvedCwd, relPath)
    if (full !== resolvedCwd && !full.startsWith(`${resolvedCwd}${path.sep}`)) continue
    try {
      const st = fs.statSync(full)
      if (!st.isFile() || st.size <= 0 || st.size > S1_PREFETCH_MAX_BYTES) continue
      const content = fs.readFileSync(full, "utf8")
      const lineCount = splitLines(content).length
      const endLine = Math.min(S1_PREFETCH_MAX_LINES, Math.max(1, lineCount))
      input.memory.recall(relPath, 1, endLine, content, 0)
      input.fileStateCache?.recordRead({
        path: full,
        dev: st.dev,
        ino: st.ino,
        mtimeMs: st.mtimeMs,
        size: st.size,
        offset: 1,
        limit: endLine,
        isPartialView: lineCount > endLine,
        contentHash: computeFileContentHash(content),
        byteLength: Buffer.byteLength(content, "utf8"),
        lineCount
      })
      loadedPrefetch.push(relPath)
    } catch {
      // ignore unreadable or missing target
    }
  }
  return loadedPrefetch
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
    // Single-shot `oa.zealot.evidence.v3.7` call for top 16 pre-filtered candidates (~10-20ms Metal / ~350ms CPU SIMD).
    const res = yield* rankEvidenceCandidatesBatchEffect({
      goal: input.goal,
      candidates: input.candidates.slice(0, 16),
      endpoint: input.endpoint,
      fetchImpl: input.fetchImpl
    })
    return {
      entries: [...res.entries].sort((a, b) => b.score - a.score).slice(0, 12),
      latencyMs: Number(res.latencyMs.toFixed(3))
    }
  })
}
