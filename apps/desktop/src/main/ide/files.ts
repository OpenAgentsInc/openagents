// Firm reason: 6 (Electron main-process workspace file tree, quick-open search, and safe file reader).
import type { Dirent } from "node:fs"
import fsPromises from "node:fs/promises"
import path from "node:path"

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  "target",
  ".next",
  ".turbo",
  ".cache",
  ".svelte-kit",
  ".parcel-cache",
  "coverage",
  "__pycache__"
])

const MAX_DIR_ENTRIES = 400
const MAX_READ_BYTES = 256 * 1024

export interface WorkspaceFileEntry {
  readonly name: string
  readonly relPath: string
  readonly isDir: boolean
  readonly size: number
}

export interface WorkspaceFileReadResult {
  readonly ok: boolean
  readonly relPath: string
  readonly absPath: string
  readonly content: string
  readonly truncated: boolean
  readonly binary: boolean
  readonly lineCount: number
  readonly size: number
  readonly error?: string | undefined
}

async function resolveContainedPath(
  rootDir: string,
  relPath: string
): Promise<{ readonly abs: string; readonly rel: string } | null> {
  try {
    const canonRoot = await fsPromises.realpath(path.resolve(rootDir))
    const cleaned = relPath.replace(/^[/\\]+/, "")
    const candidate = cleaned.length > 0 ? path.resolve(canonRoot, cleaned) : canonRoot
    const canonCandidate = await fsPromises.realpath(candidate)
    if (canonCandidate !== canonRoot && !canonCandidate.startsWith(canonRoot + path.sep)) {
      return null
    }
    const rel = path.relative(canonRoot, canonCandidate).split(path.sep).join("/")
    return { abs: canonCandidate, rel }
  } catch {
    return null
  }
}

export async function listWorkspaceDirectory(
  rootDir: string,
  relDir = ""
): Promise<{
  readonly ok: boolean
  readonly relDir: string
  readonly entries: ReadonlyArray<WorkspaceFileEntry>
  readonly error?: string
}> {
  const target = await resolveContainedPath(rootDir, relDir)
  if (!target) {
    return { ok: false, relDir, entries: [], error: "Directory outside workspace or not found." }
  }
  try {
    const dirents = await fsPromises.readdir(target.abs, { withFileTypes: true })
    const filtered = dirents.filter((entry) => {
      if (entry.isDirectory() && IGNORED_DIRS.has(entry.name)) return false
      if (entry.name === ".DS_Store") return false
      return true
    })
    const entries = await Promise.all(
      filtered.map(async (entry): Promise<WorkspaceFileEntry> => {
        const full = path.join(target.abs, entry.name)
        const isDir = entry.isDirectory()
        let size = 0
        if (!isDir) {
          try {
            size = (await fsPromises.stat(full)).size
          } catch {
            size = 0
          }
        }
        const relPath = target.rel ? `${target.rel}/${entry.name}` : entry.name
        return { name: entry.name, relPath, isDir, size }
      })
    )
    entries.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
      return a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
    })
    return { ok: true, relDir: target.rel, entries: entries.slice(0, MAX_DIR_ENTRIES) }
  } catch (err) {
    return {
      ok: false,
      relDir,
      entries: [],
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

export async function searchWorkspaceFiles(
  rootDir: string,
  query: string,
  limit = 60
): Promise<ReadonlyArray<string>> {
  const target = await resolveContainedPath(rootDir, "")
  if (!target) return []

  const needle = query.trim().toLowerCase()
  const results: Array<string> = []
  let visited = 0
  const maxVisited = 2_000
  const maxDepth = 6

  const walk = async (dir: string, relPrefix: string, depth: number): Promise<void> => {
    if (depth > maxDepth || visited >= maxVisited || results.length >= limit) return
    let dirents: Array<Dirent>
    try {
      dirents = await fsPromises.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of dirents) {
      if (visited >= maxVisited || results.length >= limit) break
      visited += 1
      if (entry.name === ".DS_Store") continue
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue
        await walk(path.join(dir, entry.name), rel, depth + 1)
      } else if (!needle || rel.toLowerCase().includes(needle)) {
        results.push(rel)
      }
    }
  }

  await walk(target.abs, "", 0)
  return results
}

export async function readWorkspaceFile(
  rootDir: string,
  relPath: string
): Promise<WorkspaceFileReadResult> {
  const target = await resolveContainedPath(rootDir, relPath)
  if (!target || target.rel.length === 0) {
    return {
      ok: false,
      relPath,
      absPath: "",
      content: "",
      truncated: false,
      binary: false,
      lineCount: 0,
      size: 0,
      error: "File outside workspace or not found."
    }
  }
  try {
    const stat = await fsPromises.stat(target.abs)
    if (!stat.isFile()) {
      return {
        ok: false,
        relPath: target.rel,
        absPath: target.abs,
        content: "",
        truncated: false,
        binary: false,
        lineCount: 0,
        size: 0,
        error: "Path is not a regular file."
      }
    }
    const readLen = Math.min(stat.size, MAX_READ_BYTES)
    const buf = Buffer.alloc(readLen)
    let bytesRead = 0
    const fh = await fsPromises.open(target.abs, "r")
    try {
      const res = await fh.read(buf, 0, readLen, 0)
      bytesRead = res.bytesRead
    } finally {
      await fh.close()
    }
    const slice = buf.subarray(0, bytesRead)
    const probeLen = Math.min(slice.length, 4096)
    let binary = false
    for (let i = 0; i < probeLen; i++) {
      if (slice[i] === 0) {
        binary = true
        break
      }
    }
    if (binary) {
      return {
        ok: true,
        relPath: target.rel,
        absPath: target.abs,
        content: "",
        truncated: false,
        binary: true,
        lineCount: 0,
        size: stat.size
      }
    }
    const content = slice.toString("utf8")
    const lineCount = content.length === 0 ? 0 : content.split("\n").length
    return {
      ok: true,
      relPath: target.rel,
      absPath: target.abs,
      content,
      truncated: stat.size > MAX_READ_BYTES,
      binary: false,
      lineCount,
      size: stat.size
    }
  } catch (err) {
    return {
      ok: false,
      relPath: target.rel,
      absPath: target.abs,
      content: "",
      truncated: false,
      binary: false,
      lineCount: 0,
      size: 0,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

export async function resolveWorkspaceAbsolutePath(
  rootDir: string,
  relPath: string
): Promise<string | null> {
  return (await resolveContainedPath(rootDir, relPath))?.abs ?? null
}

export async function writeWorkspaceFile(
  rootDir: string,
  relPath: string,
  content: string
): Promise<{
  readonly ok: boolean
  readonly relPath: string
  readonly size: number
  readonly lineCount: number
  readonly error?: string
}> {
  const target = await resolveContainedPath(rootDir, relPath)
  if (!target || target.rel.length === 0) {
    return {
      ok: false,
      relPath,
      size: 0,
      lineCount: 0,
      error: "File outside workspace or not found."
    }
  }
  try {
    const stat = await fsPromises.stat(target.abs)
    if (!stat.isFile()) {
      return { ok: false, relPath: target.rel, size: 0, lineCount: 0, error: "Path is not a regular file." }
    }
    const buf = Buffer.from(content, "utf8")
    if (buf.length > 2 * 1024 * 1024) {
      return { ok: false, relPath: target.rel, size: 0, lineCount: 0, error: "File exceeds 2 MB save limit." }
    }
    const tmp = `${target.abs}.oa-tmp-${process.pid}`
    await fsPromises.writeFile(tmp, buf)
    await fsPromises.rename(tmp, target.abs)
    const lineCount = content.length === 0 ? 0 : content.split("\n").length
    return { ok: true, relPath: target.rel, size: buf.length, lineCount }
  } catch (err) {
    return {
      ok: false,
      relPath: target.rel,
      size: 0,
      lineCount: 0,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}
