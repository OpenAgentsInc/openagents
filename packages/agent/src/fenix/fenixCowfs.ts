import { createHash } from "node:crypto"
import fsp from "node:fs/promises"
import nodePath from "node:path"
import {
  FENIX_MAX_RENAME_HOPS,
  fenixNsCheckRenameHops,
  fenixNsPathSafe
} from "./fenixPolicy.ts"

export const FENIX_WHITEOUT_DELETES_PATH = ".wh/deletes" as const
export const FENIX_WHITEOUT_RENAMES_PATH = ".wh/renames" as const

export interface FenixCowfsOverlayState {
  writes: Map<string, Uint8Array>
  deletes: Set<string>
  /** Maps destination relative path -> source relative path prior to rename. */
  renames: Map<string, string>
  /** Tracks cumulative rename chain hop counts per destination path (`maxHops = 1000`). */
  renameDepths?: Map<string, number>
}

export interface FenixBranchDiffEntry {
  readonly path: string
  readonly tag: "A" | "M" | "D" | "R"
  readonly renamedFrom?: string
}

export interface FenixBranchDiff {
  readonly branchId: string
  readonly changedFiles: number
  readonly entries: ReadonlyArray<FenixBranchDiffEntry>
  readonly summary: string
  readonly patch: string
}

function cloneOverlay(src: FenixCowfsOverlayState): FenixCowfsOverlayState {
  const writes = new Map<string, Uint8Array>()
  for (const [k, v] of src.writes.entries()) {
    writes.set(k, new Uint8Array(v))
  }
  return {
    writes,
    deletes: new Set(src.deletes),
    renames: new Map(src.renames),
    renameDepths: new Map(src.renameDepths ?? [])
  }
}

export function computeOverlaySha256(state: FenixCowfsOverlayState): string {
  const hash = createHash("sha256")
  hash.update("FENIX_COWFS_OVERLAY_V1\n", "utf8")
  const writeKeys = Array.from(state.writes.keys()).sort()
  for (const k of writeKeys) {
    const bytes = state.writes.get(k)!
    hash.update(`W\t${k}\t${bytes.byteLength}\n`, "utf8")
    hash.update(bytes)
    hash.update("\n", "utf8")
  }
  const delKeys = Array.from(state.deletes.values()).sort()
  for (const k of delKeys) {
    hash.update(`D\t${k}\n`, "utf8")
  }
  const renKeys = Array.from(state.renames.keys()).sort()
  for (const dst of renKeys) {
    hash.update(`R\t${dst}\t${state.renames.get(dst)!}\n`, "utf8")
  }
  return hash.digest("hex")
}

export function buildUnifiedDiff(
  path: string,
  before: string,
  after: string,
  maxLines = 120
): string {
  if (before === after) return ""
  const oldLines = before.length === 0 ? [] : before.split("\n")
  const newLines = after.length === 0 ? [] : after.split("\n")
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
  const oldMid = oldLines.slice(prefix, oldLines.length - suffix)
  const newMid = newLines.slice(prefix, newLines.length - suffix)
  const out: string[] = [
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -${prefix + 1},${oldMid.length} +${prefix + 1},${newMid.length} @@`
  ]
  for (const line of oldMid) {
    if (out.length >= maxLines) break
    out.push(`-${line}`)
  }
  for (const line of newMid) {
    if (out.length >= maxLines) break
    out.push(`+${line}`)
  }
  return out.join("\n")
}

/**
 * In-memory Fenix `cowfs` workspace supporting immutable `OARP1`-style base files,
 * writable overlays, whiteouts, cycle-guarded rename chains (`maxHops = 1000`),
 * and sub-millisecond `K=8+` concurrent `forkBranch` / `commitBranch` / `discardBranch`.
 */
export class FenixCowfsWorkspace {
  private readonly baseFiles: ReadonlyMap<string, Uint8Array>
  readonly packSha256: string
  private mainOverlay: FenixCowfsOverlayState = {
    writes: new Map(),
    deletes: new Set(),
    renames: new Map(),
    renameDepths: new Map()
  }
  private readonly branches = new Map<string, FenixCowfsOverlayState>()
  private materializedDiskWriteCount = 0

  constructor(baseFiles: Record<string, string | Uint8Array> = {}, packSha256?: string) {
    const map = new Map<string, Uint8Array>()
    const sortedKeys = Object.keys(baseFiles).sort()
    const hash = createHash("sha256")
    for (const rawKey of sortedKeys) {
      if (fenixNsPathSafe(rawKey) !== "ok") {
        throw new Error(`Unsafe base path: ${rawKey}`)
      }
      const val = baseFiles[rawKey]!
      const bytes = typeof val === "string" ? Buffer.from(val, "utf8") : new Uint8Array(val)
      map.set(rawKey, bytes)
      hash.update(`${rawKey}\0`, "utf8")
      hash.update(bytes)
      hash.update("\0", "utf8")
    }
    this.baseFiles = map
    this.packSha256 = packSha256 ?? hash.digest("hex")
  }

  private getOverlay(branchId?: string): FenixCowfsOverlayState {
    if (!branchId || branchId === "main") return this.mainOverlay
    const br = this.branches.get(branchId)
    if (!br) throw new Error(`Unknown Fenix cowfs branch: ${branchId}`)
    return br
  }

  hasBranch(branchId: string): boolean {
    return branchId === "main" || this.branches.has(branchId)
  }

  listBranches(): string[] {
    return ["main", ...Array.from(this.branches.keys()).sort()]
  }

  /** Fork an isolated in-memory `cowfs` branch in `< 0.2 ms` (zero disk I/O). */
  forkBranch(branchId: string, parentBranchId = "main"): void {
    if (!branchId || branchId === "main" || fenixNsPathSafe(branchId) !== "ok") {
      throw new Error(`Invalid Fenix branch id: ${branchId}`)
    }
    if (this.branches.has(branchId)) {
      throw new Error(`Fenix branch already exists: ${branchId}`)
    }
    const parent = this.getOverlay(parentBranchId)
    this.branches.set(branchId, cloneOverlay(parent))
  }

  discardBranch(branchId: string): boolean {
    if (branchId === "main") return false
    return this.branches.delete(branchId)
  }

  commitBranch(branchId: string): FenixBranchDiff {
    if (branchId === "main") {
      throw new Error("Cannot commit main onto itself")
    }
    const br = this.branches.get(branchId)
    if (!br) {
      throw new Error(`Unknown Fenix cowfs branch: ${branchId}`)
    }
    const diff = this.diffBranch(branchId)
    this.mainOverlay = cloneOverlay(br)
    this.branches.delete(branchId)
    return diff
  }

  /** Resolve a path through cycle-guarded rename chains (`maxHops = 1000`). */
  resolveRenameOrigin(path: string, branchId?: string): string {
    if (fenixNsPathSafe(path) !== "ok") {
      throw new Error(`Unsafe Fenix path: ${path}`)
    }
    const ov = this.getOverlay(branchId)
    let cur = path
    let hops = 0
    const seen = new Set<string>([cur])
    while (ov.renames.has(cur)) {
      hops += 1
      if (fenixNsCheckRenameHops(hops) !== "ok") {
        throw new Error(`Fenix cowfs rename hop limit exceeded (${FENIX_MAX_RENAME_HOPS})`)
      }
      const next = ov.renames.get(cur)!
      if (seen.has(next)) {
        throw new Error(`Fenix cowfs rename cycle detected at ${next}`)
      }
      seen.add(next)
      cur = next
    }
    return cur
  }

  readBytes(path: string, branchId?: string): Uint8Array | undefined {
    if (fenixNsPathSafe(path) !== "ok") return undefined
    const ov = this.getOverlay(branchId)
    const direct = ov.writes.get(path)
    if (direct !== undefined) return new Uint8Array(direct)
    if (ov.deletes.has(path)) return undefined
    const origin = this.resolveRenameOrigin(path, branchId)
    if (origin !== path) {
      const originWrite = ov.writes.get(origin)
      if (originWrite !== undefined) return new Uint8Array(originWrite)
    }
    const base = this.baseFiles.get(origin)
    return base ? new Uint8Array(base) : undefined
  }

  readFile(path: string, branchId?: string): string | undefined {
    const b = this.readBytes(path, branchId)
    return b === undefined ? undefined : Buffer.from(b).toString("utf8")
  }

  writeFile(path: string, content: string | Uint8Array, branchId?: string): void {
    if (fenixNsPathSafe(path) !== "ok") {
      throw new Error(`Unsafe Fenix path: ${path}`)
    }
    const ov = this.getOverlay(branchId)
    const bytes = typeof content === "string" ? Buffer.from(content, "utf8") : new Uint8Array(content)
    ov.writes.set(path, bytes)
    ov.deletes.delete(path)
  }

  deleteFile(path: string, branchId?: string): boolean {
    if (fenixNsPathSafe(path) !== "ok") {
      throw new Error(`Unsafe Fenix path: ${path}`)
    }
    const ov = this.getOverlay(branchId)
    const existed = this.readBytes(path, branchId) !== undefined
    if (!existed) return false
    ov.writes.delete(path)
    ov.renames.delete(path)
    ov.renameDepths?.delete(path)
    if (this.baseFiles.has(path)) {
      ov.deletes.add(path)
    } else {
      ov.deletes.delete(path)
    }
    return true
  }

  renameFile(fromPath: string, toPath: string, branchId?: string): void {
    if (fenixNsPathSafe(fromPath) !== "ok" || fenixNsPathSafe(toPath) !== "ok") {
      throw new Error(`Unsafe Fenix rename path: ${fromPath} -> ${toPath}`)
    }
    if (fromPath === toPath) return
    const existing = this.readBytes(fromPath, branchId)
    if (existing === undefined) {
      throw new Error(`Source path not found for rename: ${fromPath}`)
    }
    const ov = this.getOverlay(branchId)
    // Flatten hop count guard while preserving rename lineage to original base path
    const rootOrigin = this.resolveRenameOrigin(fromPath, branchId)
    const priorDepth = ov.renameDepths?.get(fromPath) ?? 0
    let chainDepth = priorDepth + 1
    let cur = fromPath
    let edgeHops = 0
    while (ov.renames.has(cur)) {
      edgeHops += 1
      if (fenixNsCheckRenameHops(edgeHops) !== "ok") {
        throw new Error(`Fenix cowfs rename hop limit exceeded (${FENIX_MAX_RENAME_HOPS})`)
      }
      cur = ov.renames.get(cur)!
    }
    chainDepth = Math.max(chainDepth, edgeHops)
    if (fenixNsCheckRenameHops(chainDepth) !== "ok") {
      throw new Error(`Fenix cowfs rename hop limit exceeded (${FENIX_MAX_RENAME_HOPS})`)
    }

    // Remove source
    const fromWrite = ov.writes.get(fromPath)
    ov.writes.delete(fromPath)
    ov.renames.delete(fromPath)
    ov.renameDepths?.delete(fromPath)
    if (this.baseFiles.has(fromPath)) {
      ov.deletes.add(fromPath)
    }

    // Install destination
    ov.deletes.delete(toPath)
    if (!ov.renameDepths) ov.renameDepths = new Map()
    ov.renameDepths.set(toPath, chainDepth)
    if (fromWrite !== undefined) {
      ov.writes.set(toPath, new Uint8Array(fromWrite))
    } else {
      ov.writes.set(toPath, new Uint8Array(existing))
    }
    if (rootOrigin !== toPath && this.baseFiles.has(rootOrigin)) {
      ov.renames.set(toPath, rootOrigin)
    } else {
      ov.renames.delete(toPath)
    }
  }

  listPaths(branchId?: string): string[] {
    const ov = this.getOverlay(branchId)
    const out = new Set<string>()
    for (const k of this.baseFiles.keys()) {
      if (!ov.deletes.has(k)) out.add(k)
    }
    for (const k of ov.writes.keys()) {
      out.add(k)
    }
    for (const k of ov.renames.keys()) {
      if (!ov.deletes.has(k)) out.add(k)
    }
    return Array.from(out).sort()
  }

  overlaySha256(branchId?: string): string {
    return computeOverlaySha256(this.getOverlay(branchId))
  }

  diffBranch(branchId = "main"): FenixBranchDiff {
    const ov = this.getOverlay(branchId)
    const touched = new Set<string>()
    for (const k of ov.writes.keys()) touched.add(k)
    for (const k of ov.deletes.values()) {
      if (this.baseFiles.has(k)) touched.add(k)
    }
    for (const k of ov.renames.keys()) touched.add(k)

    const entries: FenixBranchDiffEntry[] = []
    const summaryLines: string[] = []
    const patchBlocks: string[] = []

    for (const p of Array.from(touched).sort()) {
      const baseBytes = this.baseFiles.get(p)
      const baseText = baseBytes ? Buffer.from(baseBytes).toString("utf8") : undefined
      const renFrom = ov.renames.get(p)
      const afterBytes = this.readBytes(p, branchId)
      const afterText = afterBytes ? Buffer.from(afterBytes).toString("utf8") : undefined

      if (renFrom !== undefined && afterText !== undefined) {
        entries.push({ path: p, tag: "R", renamedFrom: renFrom })
        summaryLines.push(`R ${renFrom} -> ${p}`)
        const srcBase = this.baseFiles.get(renFrom)
        const srcText = srcBase ? Buffer.from(srcBase).toString("utf8") : ""
        const udiff = buildUnifiedDiff(p, srcText, afterText)
        if (udiff) patchBlocks.push(udiff)
      } else if (afterText !== undefined) {
        const tag: "A" | "M" = baseText === undefined ? "A" : "M"
        entries.push({ path: p, tag })
        summaryLines.push(`${tag} ${p}`)
        const udiff = buildUnifiedDiff(p, baseText ?? "", afterText)
        if (udiff) patchBlocks.push(udiff)
      } else if (baseText !== undefined) {
        entries.push({ path: p, tag: "D" })
        summaryLines.push(`D ${p}`)
        const udiff = buildUnifiedDiff(p, baseText, "")
        if (udiff) patchBlocks.push(udiff)
      }
    }

    return {
      branchId,
      changedFiles: entries.length,
      entries,
      summary: summaryLines.join("\n"),
      patch: patchBlocks.join("\n\n")
    }
  }

  /** Total disk writes performed by lazy `materializeToDirectory()` (`0` during in-memory `K=8` branching). */
  get diskWritesCount(): number {
    return this.materializedDiskWriteCount
  }

  /**
   * Serializes `.wh/{deletes,renames}` whiteout metadata for persistent overlay storage or sync.
   */
  exportWhiteouts(branchId?: string): {
    readonly [FENIX_WHITEOUT_DELETES_PATH]: string
    readonly [FENIX_WHITEOUT_RENAMES_PATH]: string
  } {
    const ov = this.getOverlay(branchId)
    const deletes = Array.from(ov.deletes.values()).sort()
    const renamesObj: Record<string, string> = {}
    for (const dst of Array.from(ov.renames.keys()).sort()) {
      renamesObj[dst] = ov.renames.get(dst)!
    }
    return {
      [FENIX_WHITEOUT_DELETES_PATH]: JSON.stringify(deletes),
      [FENIX_WHITEOUT_RENAMES_PATH]: JSON.stringify(renamesObj)
    }
  }

  /**
   * Restores `.wh/{deletes,renames}` whiteout metadata with strict `#authority` path & cycle validation.
   */
  importWhiteouts(
    meta: {
      readonly deletesJson?: string | undefined
      readonly renamesJson?: string | undefined
    },
    branchId?: string
  ): void {
    const ov = this.getOverlay(branchId)
    if (meta.deletesJson) {
      const parsed = JSON.parse(meta.deletesJson) as unknown
      if (!Array.isArray(parsed)) {
        throw new Error("Invalid .wh/deletes JSON payload")
      }
      for (const item of parsed) {
        if (typeof item !== "string" || fenixNsPathSafe(item) !== "ok") {
          throw new Error(`Unsafe path in .wh/deletes: ${String(item)}`)
        }
        ov.deletes.add(item)
      }
    }
    if (meta.renamesJson) {
      const parsed = JSON.parse(meta.renamesJson) as unknown
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("Invalid .wh/renames JSON payload")
      }
      for (const [dst, src] of Object.entries(parsed as Record<string, unknown>)) {
        if (
          typeof src !== "string" ||
          fenixNsPathSafe(dst) !== "ok" ||
          fenixNsPathSafe(src) !== "ok"
        ) {
          throw new Error(`Unsafe rename pair in .wh/renames: ${dst} -> ${String(src)}`)
        }
        ov.renames.set(dst, src)
      }
      // Verify every imported rename chain is cycle-free and within `maxHops = 1000`
      for (const dst of ov.renames.keys()) {
        this.resolveRenameOrigin(dst, branchId)
      }
    }
  }

  /**
   * Lazily materializes the merged `cowfs` branch + `.wh/{deletes,renames}` to an OS directory
   * (invoked ONLY on explicit commit persistence or when Tier-2 `bash` requires a real `cwd`).
   */
  async materializeToDirectory(
    targetDir: string,
    branchId?: string
  ): Promise<{
    readonly dir: string
    readonly writtenFiles: number
    readonly whiteoutFiles: ReadonlyArray<string>
  }> {
    const resolvedRoot = nodePath.resolve(targetDir)
    await fsp.mkdir(resolvedRoot, { recursive: true })
    const paths = this.listPaths(branchId)
    let writtenFiles = 0
    for (const rel of paths) {
      if (fenixNsPathSafe(rel) !== "ok") continue
      const data = this.readBytes(rel, branchId)
      if (!data) continue
      const dst = nodePath.join(resolvedRoot, rel)
      await fsp.mkdir(nodePath.dirname(dst), { recursive: true })
      await fsp.writeFile(dst, data)
      writtenFiles += 1
      this.materializedDiskWriteCount += 1
    }
    const wh = this.exportWhiteouts(branchId)
    const whDir = nodePath.join(resolvedRoot, ".wh")
    await fsp.mkdir(whDir, { recursive: true })
    await fsp.writeFile(nodePath.join(whDir, "deletes"), wh[FENIX_WHITEOUT_DELETES_PATH], "utf8")
    await fsp.writeFile(nodePath.join(whDir, "renames"), wh[FENIX_WHITEOUT_RENAMES_PATH], "utf8")
    this.materializedDiskWriteCount += 2
    return {
      dir: resolvedRoot,
      writtenFiles,
      whiteoutFiles: [FENIX_WHITEOUT_DELETES_PATH, FENIX_WHITEOUT_RENAMES_PATH]
    }
  }
}
