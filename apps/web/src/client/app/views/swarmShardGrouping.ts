// Firm reason: 6 (Multi-shard GGUF/Safetensors filename pattern detection and collapsible bundle aggregation for the Desktop Swarm Client #14372).
import type { AppSwarmTorrentRow, AppSwarmTorrentState } from "../schemas.ts"

export interface SwarmShardInfo {
  readonly bundleKey: string
  readonly bundleLabel: string
  readonly shardIndex: number
  readonly expectedShards: number
}

export interface SwarmShardBundle {
  readonly bundleKey: string
  readonly bundleLabel: string
  readonly presentShards: number
  readonly expectedShards: number
  readonly totalBytes: number
  readonly verifiedBytes: number
  readonly progressRatio: number
  readonly state: AppSwarmTorrentState
  readonly downloadBytesPerSec: number
  readonly uploadBytesPerSec: number
  readonly uploadedBytes: number
  readonly connectedPeers: number
  readonly maxSeeders: number
  readonly shards: ReadonlyArray<{
    readonly row: AppSwarmTorrentRow
    readonly shardIndex: number
    readonly expectedShards: number
  }>
}

export type SwarmTransferListItem =
  | {
      readonly kind: "single"
      readonly row: AppSwarmTorrentRow
      readonly shardInfo: SwarmShardInfo | null
    }
  | {
      readonly kind: "bundle"
      readonly bundle: SwarmShardBundle
    }

const SHARD_PATTERNS: ReadonlyArray<RegExp> = [
  /^(.+?)[._-]shard[._-](\d{1,5})[._-]of[._-](\d{1,5})\.(gguf|safetensors|bin)$/i,
  /^(.+?)-(\d{2,5})-of-(\d{2,5})\.(gguf|safetensors|bin)$/i
]

export const parseShardFileName = (rawName: string): SwarmShardInfo | null => {
  const baseName = rawName.trim().split(/[\\/]/).pop() ?? rawName.trim()
  if (!baseName) return null
  for (const re of SHARD_PATTERNS) {
    const match = re.exec(baseName)
    if (!match) continue
    const prefix = (match[1] ?? "").trim()
    const shardIndex = Number.parseInt(match[2] ?? "0", 10)
    const expectedShards = Number.parseInt(match[3] ?? "0", 10)
    const ext = (match[4] ?? "gguf").toLowerCase()
    if (!prefix || shardIndex < 1 || expectedShards < 2 || shardIndex > expectedShards) {
      continue
    }
    const bundleLabel = `${prefix}.${ext}`
    const bundleKey = `${prefix.toLowerCase()}:${expectedShards}:${ext}`
    return {
      bundleKey,
      bundleLabel,
      shardIndex,
      expectedShards
    }
  }
  return null
}

const deriveBundleState = (rows: ReadonlyArray<AppSwarmTorrentRow>): AppSwarmTorrentState => {
  if (rows.some((r) => r.state === "error")) return "error"
  if (rows.some((r) => r.state === "downloading")) return "downloading"
  if (rows.some((r) => r.state === "verifying")) return "verifying"
  if (rows.every((r) => r.state === "paused")) return "paused"
  return "seeding"
}

export const groupSwarmTorrentRows = (
  sortedRows: ReadonlyArray<AppSwarmTorrentRow>
): ReadonlyArray<SwarmTransferListItem> => {
  const parsedByRowId = new Map<string, SwarmShardInfo>()
  const countsByKey = new Map<string, number>()

  for (const row of sortedRows) {
    const info = parseShardFileName(row.displayName) ?? parseShardFileName(row.filePath)
    if (info) {
      parsedByRowId.set(row.id, info)
      countsByKey.set(info.bundleKey, (countsByKey.get(info.bundleKey) ?? 0) + 1)
    }
  }

  const emittedBundles = new Set<string>()
  const items: Array<SwarmTransferListItem> = []

  for (const row of sortedRows) {
    const info = parsedByRowId.get(row.id) ?? null
    if (!info || (countsByKey.get(info.bundleKey) ?? 0) < 2) {
      items.push({ kind: "single", row, shardInfo: info })
      continue
    }
    if (emittedBundles.has(info.bundleKey)) continue
    emittedBundles.add(info.bundleKey)

    const members = sortedRows
      .flatMap((candidate) => {
        const cInfo = parsedByRowId.get(candidate.id)
        return cInfo && cInfo.bundleKey === info.bundleKey
          ? [{ row: candidate, shardIndex: cInfo.shardIndex, expectedShards: cInfo.expectedShards }]
          : []
      })
      .sort((a, b) => a.shardIndex - b.shardIndex)

    const memberRows = members.map((m) => m.row)
    const totalBytes = memberRows.reduce((acc, r) => acc + r.totalBytes, 0)
    const verifiedBytes = memberRows.reduce((acc, r) => acc + r.verifiedBytes, 0)
    const progressRatio =
      totalBytes > 0
        ? Math.min(1, Math.max(0, verifiedBytes / totalBytes))
        : memberRows.every((r) => r.state === "seeding")
          ? 1
          : 0

    items.push({
      kind: "bundle",
      bundle: {
        bundleKey: info.bundleKey,
        bundleLabel: info.bundleLabel,
        presentShards: members.length,
        expectedShards: info.expectedShards,
        totalBytes,
        verifiedBytes,
        progressRatio,
        state: deriveBundleState(memberRows),
        downloadBytesPerSec: memberRows.reduce((acc, r) => acc + r.downloadBytesPerSec, 0),
        uploadBytesPerSec: memberRows.reduce((acc, r) => acc + r.uploadBytesPerSec, 0),
        uploadedBytes: memberRows.reduce((acc, r) => acc + r.uploadedBytes, 0),
        connectedPeers: memberRows.reduce((acc, r) => acc + r.connectedPeers, 0),
        maxSeeders: memberRows.reduce((acc, r) => Math.max(acc, r.seeders), 0),
        shards: members
      }
    })
  }

  return items
}
