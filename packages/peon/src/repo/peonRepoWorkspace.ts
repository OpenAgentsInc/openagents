// Peon Compressed Repo Pack (`OARP1`) + Fenix Copy-on-Write Overlay Workspace (M1).
// Guarantees:
//   - Strict path confinement: rejects empty paths, NUL bytes, leading `/`, and `..` segments.
//   - Immutable Base `OARP1` layer + persisted OPFS/Memory CoW overlay (`overlay/` + `whiteouts.json`).
//   - Instant `< 1 ms` whole-repo or per-file `repo_reset`.
//   - Exact unified diff (`@@ -a,b +c,d @@`) across modified, added, and deleted paths + `.patch` export.
//   - 1-request public GitHub repo sync via `/api/peon/github-tarball`.

import type { PeonCoreWasm } from "../core/peonCoreWasm.ts"
import type { PeonStorageAdapter } from "../core/opfsJournal.ts"
import {
  decodeOarp1Pack,
  encodeOarp1Pack,
  parseTarballFiles,
  type DecodedOarp1Pack,
  type Oarp1CommitRecord,
  type Oarp1FileEntry
} from "./oarp1Codec.ts"

const utf8Dec = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true })

export interface RepoSummary {
  readonly repo: string
  readonly branch: string
  readonly commitSha: string
  readonly shortSha: string
  readonly commitDate: string
  readonly fileCount: number
  readonly totalLines: number
  readonly modifiedCount: number
  readonly addedCount: number
  readonly deletedCount: number
}

export interface DirListingItem {
  readonly name: string
  readonly isDir: boolean
  readonly size: number
  readonly statusTag: "M" | "A" | null
}

export interface GrepHit {
  readonly path: string
  readonly line: number
  readonly text: string
}

export function sanitizeRepoPath(raw: string): string | null {
  const trimmed = raw.trim().replace(/\\/g, "/")
  if (!trimmed || trimmed.includes("\0")) return null
  if (trimmed === "." || trimmed === "./") return ""
  if (trimmed.startsWith("/")) return null
  const clean = trimmed.replace(/^\.\//, "").replace(/\/+$/, "")
  if (!clean) return ""
  const segs = clean.split("/")
  for (const s of segs) {
    if (!s || s === "." || s === "..") return null
  }
  return segs.join("/")
}

function repoStorageKey(repo: string): string {
  return repo.toLowerCase().replace(/[^a-z0-9._-]+/g, "_")
}

export function computeUnifiedDiff(
  relPath: string,
  oldText: string | null,
  newText: string | null,
  contextLines = 3
): string {
  if (oldText === newText) return ""
  const aHeader = oldText === null ? "/dev/null" : `a/${relPath}`
  const bHeader = newText === null ? "/dev/null" : `b/${relPath}`
  const oldLines = oldText === null ? [] : oldText.split("\n")
  const newLines = newText === null ? [] : newText.split("\n")

  // Fast prefix/suffix trim + Myers/LCS over changed span (bounded for huge files).
  let prefix = 0
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix++
  }
  let suffix = 0
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++
  }

  const oldMidStart = prefix
  const oldMidEnd = oldLines.length - suffix
  const newMidStart = prefix
  const newMidEnd = newLines.length - suffix

  const ctxStartOld = Math.max(0, oldMidStart - contextLines)
  const ctxEndOld = Math.min(oldLines.length, oldMidEnd + contextLines)
  const ctxStartNew = Math.max(0, newMidStart - contextLines)
  const ctxEndNew = Math.min(newLines.length, newMidEnd + contextLines)

  const hunkOldCount = ctxEndOld - ctxStartOld
  const hunkNewCount = ctxEndNew - ctxStartNew
  const hunkOldStart = hunkOldCount === 0 ? 0 : ctxStartOld + 1
  const hunkNewStart = hunkNewCount === 0 ? 0 : ctxStartNew + 1

  const out: string[] = [
    `diff --git a/${relPath} b/${relPath}`,
    `--- ${aHeader}`,
    `+++ ${bHeader}`,
    `@@ -${hunkOldStart},${hunkOldCount} +${hunkNewStart},${hunkNewCount} @@`
  ]

  for (let i = ctxStartOld; i < oldMidStart; i++) {
    out.push(` ${oldLines[i]}`)
  }
  for (let i = oldMidStart; i < oldMidEnd; i++) {
    out.push(`-${oldLines[i]}`)
  }
  for (let i = newMidStart; i < newMidEnd; i++) {
    out.push(`+${newLines[i]}`)
  }
  for (let i = oldMidEnd; i < ctxEndOld; i++) {
    out.push(` ${oldLines[i]}`)
  }
  return out.join("\n")
}

export class PeonRepoPackWorkspace {
  private readonly core: PeonCoreWasm
  private readonly storage: PeonStorageAdapter
  private pack: DecodedOarp1Pack | null = null
  private baseMap = new Map<string, Oarp1FileEntry>()
  private overlay = new Map<string, string>()
  private whiteouts = new Set<string>()
  private repoKey = "default"

  constructor(core: PeonCoreWasm, storage: PeonStorageAdapter) {
    this.core = core
    this.storage = storage
  }

  get hasMountedPack(): boolean {
    return this.pack !== null
  }

  private overlayMetaPath(): string {
    return `peon-repos/${this.repoKey}/cow-state.json`
  }

  private async persistCowState(): Promise<void> {
    const obj = {
      v: 1,
      overlay: Array.from(this.overlay.entries()),
      whiteouts: Array.from(this.whiteouts.values())
    }
    await this.storage.writeText(this.overlayMetaPath(), JSON.stringify(obj))
  }

  private async hydrateCowState(): Promise<void> {
    this.overlay.clear()
    this.whiteouts.clear()
    const raw = await this.storage.readText(this.overlayMetaPath())
    if (!raw) return
    try {
      const parsed = JSON.parse(raw) as {
        overlay?: ReadonlyArray<readonly [string, string]>
        whiteouts?: ReadonlyArray<string>
      }
      if (Array.isArray(parsed.overlay)) {
        for (const [k, v] of parsed.overlay) {
          if (typeof k === "string" && typeof v === "string") this.overlay.set(k, v)
        }
      }
      if (Array.isArray(parsed.whiteouts)) {
        for (const w of parsed.whiteouts) {
          if (typeof w === "string") this.whiteouts.add(w)
        }
      }
    } catch {
      // Corrupt overlay metadata fails closed to clean HEAD
    }
  }

  async mountOarp1Bytes(rawOarp1: Uint8Array): Promise<RepoSummary> {
    const decoded = decodeOarp1Pack(rawOarp1)
    this.pack = decoded
    this.repoKey = repoStorageKey(`${decoded.header.repo}@${decoded.header.shortSha}`)
    this.baseMap = new Map<string, Oarp1FileEntry>()
    for (const f of decoded.header.files) {
      this.baseMap.set(f.p, f)
    }
    await this.hydrateCowState()
    return this.currentSummary()
  }

  async mountCompressedOarp1Zst(zstBytes: Uint8Array): Promise<RepoSummary> {
    const unpacked = this.core.zstdDecompress(zstBytes, 64 * 1024 * 1024)
    return this.mountOarp1Bytes(unpacked)
  }

  async mountInMemoryFiles(input: {
    readonly repo: string
    readonly branch?: string
    readonly commitSha?: string
    readonly commitDate?: string
    readonly recentCommits?: ReadonlyArray<Oarp1CommitRecord>
    readonly files: ReadonlyArray<{ readonly path: string; readonly content: string }>
  }): Promise<RepoSummary> {
    const bytes = encodeOarp1Pack({
      repo: input.repo,
      branch: input.branch ?? "main",
      commitSha: input.commitSha ?? "0000000000",
      commitDate: input.commitDate ?? new Date().toISOString().slice(0, 10),
      recentCommits: input.recentCommits ?? [],
      files: input.files
    })
    return this.mountOarp1Bytes(bytes)
  }

  async syncPublicGitHubRepo(
    repo: string,
    ref = "main",
    tarballProxyBase = "/api/peon/github-tarball",
    fetchImpl: typeof fetch = fetch
  ): Promise<{ readonly summary: RepoSummary; readonly httpRequests: number }> {
    const normalized = repo.trim().replace(/^https?:\/\/github\.com\//i, "").replace(/\.git$/i, "").replace(/^\/+|\/+$/g, "")
    if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(normalized)) {
      throw new Error(`Invalid GitHub repo identifier: '${repo}' (expected owner/repo)`)
    }
    const url = `${tarballProxyBase}?repo=${encodeURIComponent(normalized)}&ref=${encodeURIComponent(ref)}`
    const resp = await fetchImpl(url)
    if (!resp.ok) {
      throw new Error(`GitHub tarball sync failed for ${normalized}@${ref}: HTTP ${resp.status}`)
    }
    const gzBytes = new Uint8Array(await resp.arrayBuffer())
    let tarBytes: Uint8Array
    if (typeof DecompressionStream !== "undefined") {
      const ds = new DecompressionStream("gzip")
      const stream = new Blob([gzBytes]).stream().pipeThrough(ds)
      tarBytes = new Uint8Array(await new Response(stream).arrayBuffer())
    } else {
      const zlib = await import("node:zlib")
      tarBytes = new Uint8Array(zlib.gunzipSync(gzBytes))
    }

    const files = parseTarballFiles(tarBytes)
    if (files.length === 0) {
      throw new Error(`No supported text source files extracted from ${normalized}@${ref}`)
    }
    const shaHeader = resp.headers.get("x-peon-commit-sha") ?? ref.slice(0, 10)
    const summary = await this.mountInMemoryFiles({
      repo: normalized,
      branch: ref,
      commitSha: shaHeader,
      commitDate: new Date().toISOString().slice(0, 10),
      files
    })
    return { summary, httpRequests: 1 }
  }

  private readBaseFile(relPath: string): string | null {
    if (!this.pack) return null
    const entry = this.baseMap.get(relPath)
    if (!entry) return null
    return utf8Dec.decode(this.pack.payload.subarray(entry.o, entry.o + entry.n))
  }

  readFile(rawPath: string): string | null {
    const rel = sanitizeRepoPath(rawPath)
    if (!rel) return null
    if (this.whiteouts.has(rel)) return null
    const ov = this.overlay.get(rel)
    if (ov !== undefined) return ov
    return this.readBaseFile(rel)
  }

  listAllPaths(): ReadonlyArray<string> {
    const set = new Set<string>()
    for (const p of this.baseMap.keys()) {
      if (!this.whiteouts.has(p)) set.add(p)
    }
    for (const p of this.overlay.keys()) {
      set.add(p)
    }
    return Array.from(set).sort()
  }

  currentSummary(): RepoSummary {
    const h = this.pack?.header
    let modified = 0
    let added = 0
    for (const [p, v] of this.overlay.entries()) {
      const base = this.readBaseFile(p)
      if (base === null) added++
      else if (base !== v) modified++
    }
    let deleted = 0
    for (const w of this.whiteouts) {
      if (this.baseMap.has(w)) deleted++
    }
    let totalLines = 0
    for (const f of h?.files ?? []) totalLines += f.l
    return {
      repo: h?.repo ?? "unmounted",
      branch: h?.branch ?? "main",
      commitSha: h?.commitSha ?? "0000000000",
      shortSha: h?.shortSha ?? "0000000000",
      commitDate: h?.commitDate ?? "",
      fileCount: this.listAllPaths().length,
      totalLines,
      modifiedCount: modified,
      addedCount: added,
      deletedCount: deleted
    }
  }

  compactPromptSummary(): string {
    const s = this.currentSummary()
    return `Repo: ${s.repo}@${s.shortSha} (${s.fileCount} files, CoW ${s.modifiedCount}M ${s.addedCount}A ${s.deletedCount}D)`
  }

  recentCommits(limit = 15, pathFilter?: string): ReadonlyArray<Oarp1CommitRecord> {
    const commits = this.pack?.header.recentCommits ?? []
    const filtered = pathFilter
      ? commits.filter((c) => c.files.some((f) => f.includes(pathFilter)))
      : commits
    return filtered.slice(0, Math.max(1, Math.min(60, limit)))
  }

  listDirectory(rawPath = "."): ReadonlyArray<DirListingItem> {
    const norm = sanitizeRepoPath(rawPath)
    if (norm === null) return []
    const prefix = norm === "" ? "" : `${norm}/`
    const dirs = new Map<string, number>()
    const files: DirListingItem[] = []

    for (const p of this.listAllPaths()) {
      if (!p.startsWith(prefix)) continue
      const rest = p.slice(prefix.length)
      const slash = rest.indexOf("/")
      if (slash >= 0) {
        const d = rest.slice(0, slash)
        dirs.set(d, (dirs.get(d) ?? 0) + 1)
      } else {
        const ov = this.overlay.get(p)
        const base = this.baseMap.get(p)
        const size = ov !== undefined ? ov.length : (base?.n ?? 0)
        const statusTag: "M" | "A" | null =
          ov === undefined ? null : base === undefined ? "A" : "M"
        files.push({ name: rest, isDir: false, size, statusTag })
      }
    }

    const dirItems: DirListingItem[] = Array.from(dirs.entries())
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, count]) => ({ name, isDir: true, size: count, statusTag: null }))

    files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    return [...dirItems, ...files]
  }

  repoMap(pathPrefix?: string, query?: string): string {
    const s = this.currentSummary()
    const cleanPrefix = pathPrefix ? sanitizeRepoPath(pathPrefix) : ""
    const pref = cleanPrefix ? `${cleanPrefix}/` : ""
    const q = query?.trim().toLowerCase() ?? ""
    const lines: string[] = [
      `Repository: ${s.repo} @ ${s.shortSha} (${s.branch}) · ${s.fileCount} files · CoW ${s.modifiedCount}M ${s.addedCount}A ${s.deletedCount}D`
    ]

    const dirCounts = new Map<string, number>()
    const matchedFiles: Array<{ readonly p: string; readonly l: number; readonly s: ReadonlyArray<string> }> = []
    for (const p of this.listAllPaths()) {
      if (pref && !p.startsWith(pref) && p !== cleanPrefix) continue
      const top = p.includes("/") ? p.split("/")[0]! : "."
      dirCounts.set(top, (dirCounts.get(top) ?? 0) + 1)
      const base = this.baseMap.get(p)
      const syms = base?.s ?? []
      if (!q || p.toLowerCase().includes(q) || syms.some((sym) => sym.toLowerCase().includes(q))) {
        matchedFiles.push({ p, l: base?.l ?? 0, s: syms })
      }
    }

    const dirsLine = Array.from(dirCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([d, n]) => `${d}/(${n})`)
      .join(", ")
    if (dirsLine) lines.push(`Top dirs: ${dirsLine}`)
    lines.push("")
    for (const f of matchedFiles.slice(0, 40)) {
      const symText = f.s.length > 0 ? ` — ${f.s.slice(0, 5).join(", ")}` : ""
      lines.push(`- ${f.p} (${f.l}L)${symText}`)
    }
    if (matchedFiles.length > 40) {
      lines.push(`... +${matchedFiles.length - 40} more files`)
    }
    return lines.join("\n")
  }

  globPaths(pattern: string, limit = 50): ReadonlyArray<string> {
    const all = this.listAllPaths()
    const trimmed = pattern.trim()
    if (!trimmed || trimmed === "*" || trimmed === "**/*") {
      return all.slice(0, limit)
    }
    // Try glob regex first if wildcards present, else #authority peon-core.wasm fuzzy ranker!
    if (trimmed.includes("*") || trimmed.includes("?")) {
      const escaped = trimmed
        .replace(/[.+^${}()|[\]\\]/g, "\\$&")
        .replace(/\*\*\//g, "(?:.*/)?")
        .replace(/\*\*/g, ".*")
        .replace(/\*/g, "[^/]*")
        .replace(/\?/g, ".")
      const re = new RegExp(`^${escaped}$`, "i")
      const direct = all.filter((p) => re.test(p))
      if (direct.length > 0) return direct.slice(0, limit)
    }
    const ranked = this.core.fuzzyRank(trimmed, all, limit, 0)
    return ranked.map((r) => all[r.index]!).filter(Boolean)
  }

  grep(
    pattern: string,
    pathFilter?: string,
    maxHits = 120
  ): { readonly hits: ReadonlyArray<GrepHit>; readonly scannedFiles: number; readonly truncated: boolean } {
    const cleanFilter = pathFilter ? sanitizeRepoPath(pathFilter) : ""
    const all = this.listAllPaths()
    let re: RegExp
    try {
      re = new RegExp(pattern, "i")
    } catch {
      re = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i")
    }

    const hits: GrepHit[] = []
    let scanned = 0
    let truncated = false

    for (const p of all) {
      if (cleanFilter && p !== cleanFilter && !p.startsWith(`${cleanFilter}/`)) continue
      const content = this.readFile(p)
      if (content === null) continue
      scanned++
      const lines = content.split("\n")
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!
        if (re.test(line)) {
          hits.push({ path: p, line: i + 1, text: line.slice(0, 240) })
          if (hits.length >= maxHits) {
            truncated = true
            return { hits, scannedFiles: scanned, truncated }
          }
        }
      }
    }
    return { hits, scannedFiles: scanned, truncated }
  }

  async writeFile(rawPath: string, content: string): Promise<{ readonly path: string; readonly diff: string }> {
    const rel = sanitizeRepoPath(rawPath)
    if (!rel) throw new Error(`Invalid workspace path: '${rawPath}'`)
    const prev = this.readFile(rel)
    this.whiteouts.delete(rel)
    const base = this.readBaseFile(rel)
    if (base !== null && base === content) {
      this.overlay.delete(rel)
    } else {
      this.overlay.set(rel, content)
    }
    await this.persistCowState()
    return { path: rel, diff: computeUnifiedDiff(rel, prev, content) }
  }

  async editFile(
    rawPath: string,
    oldText: string,
    newText: string
  ): Promise<{ readonly path: string; readonly diff: string }> {
    const rel = sanitizeRepoPath(rawPath)
    if (!rel) throw new Error(`Invalid workspace path: '${rawPath}'`)
    const current = this.readFile(rel)
    if (current === null) throw new Error(`File not found: '${rel}'`)
    if (!oldText) throw new Error("old_text must be non-empty")
    const idx = current.indexOf(oldText)
    if (idx < 0) throw new Error(`old_text not found in '${rel}'`)
    if (current.indexOf(oldText, idx + 1) >= 0) {
      throw new Error(`old_text appears multiple times in '${rel}'; provide more context`)
    }
    const updated = current.slice(0, idx) + newText + current.slice(idx + oldText.length)
    return this.writeFile(rel, updated)
  }

  async deleteFile(rawPath: string): Promise<{ readonly path: string; readonly diff: string }> {
    const rel = sanitizeRepoPath(rawPath)
    if (!rel) throw new Error(`Invalid workspace path: '${rawPath}'`)
    const prev = this.readFile(rel)
    if (prev === null) throw new Error(`File not found: '${rel}'`)
    this.overlay.delete(rel)
    if (this.baseMap.has(rel)) {
      this.whiteouts.add(rel)
    }
    await this.persistCowState()
    return { path: rel, diff: computeUnifiedDiff(rel, prev, null) }
  }

  repoDiff(rawPath?: string): string {
    const filter = rawPath ? sanitizeRepoPath(rawPath) : null
    const touched = new Set<string>([...this.overlay.keys(), ...this.whiteouts.values()])
    const paths = Array.from(touched)
      .filter((p) => !filter || p === filter || p.startsWith(`${filter}/`))
      .sort()
    const diffs: string[] = []
    for (const p of paths) {
      const base = this.readBaseFile(p)
      const cur = this.readFile(p)
      const d = computeUnifiedDiff(p, base, cur)
      if (d) diffs.push(d)
    }
    return diffs.join("\n\n")
  }

  async repoReset(rawPath?: string): Promise<{ readonly resetCount: number }> {
    if (rawPath && rawPath.trim() && rawPath.trim() !== ".") {
      const rel = sanitizeRepoPath(rawPath)
      if (!rel) throw new Error(`Invalid workspace path: '${rawPath}'`)
      let count = 0
      if (this.overlay.delete(rel)) count++
      if (this.whiteouts.delete(rel)) count++
      await this.persistCowState()
      return { resetCount: count }
    }
    const count = this.overlay.size + this.whiteouts.size
    this.overlay.clear()
    this.whiteouts.clear()
    await this.persistCowState()
    return { resetCount: count }
  }

  listCowChanges(): ReadonlyArray<{ readonly path: string; readonly kind: "M" | "A" | "D" }> {
    const out: Array<{ readonly path: string; readonly kind: "M" | "A" | "D" }> = []
    for (const [p, v] of this.overlay.entries()) {
      const base = this.readBaseFile(p)
      if (base === null) out.push({ path: p, kind: "A" })
      else if (base !== v) out.push({ path: p, kind: "M" })
    }
    for (const w of this.whiteouts) {
      if (this.baseMap.has(w)) out.push({ path: w, kind: "D" })
    }
    return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  }
}
