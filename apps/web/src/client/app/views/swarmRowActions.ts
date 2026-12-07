// Firm reason: 6 (Swarm transfer row helpers shared by the client pane and its inspector, so the two views do not import each other #14433).
import type { MenuActionItem } from "@openagentsinc/ui"
import { AppMsg } from "../msg.ts"
import type { AppSwarmTorrentRow } from "../schemas.ts"

export const computeSwarmProgressRatio = (row: AppSwarmTorrentRow): number => {
  if (row.totalBytes <= 0) return row.state === "seeding" ? 1 : 0
  return Math.min(1, Math.max(0, row.verifiedBytes / row.totalBytes))
}

/** The `···` actions of a transfer. The primary one is also the inspector's button. */
export const swarmRowActions = (row: AppSwarmTorrentRow): ReadonlyArray<MenuActionItem> => [
  row.state === "paused" ? { value: "resume", label: "Resume" } : { value: "pause", label: "Pause" },
  ...(row.state === "seeding" || row.state === "paused"
    ? [{ value: "verify", label: "Check file" }]
    : []),
  { value: "reannounce", label: "Ask peers" },
  { value: "revealInFinder", label: "Open folder" },
  { value: "detach", label: "Stop seeding", separatorBefore: true }
]

const SWARM_ACTIONS = ["pause", "resume", "verify", "reannounce", "detach", "revealInFinder"] as const
type SwarmRowAction = typeof SWARM_ACTIONS[number]
const isSwarmRowAction = (value: string): value is SwarmRowAction =>
  (SWARM_ACTIONS as ReadonlyArray<string>).includes(value)

export const swarmRowActionMsg = (row: AppSwarmTorrentRow, action: string) =>
  isSwarmRowAction(action)
    ? AppMsg.SwarmClickedAction({
        action,
        torrentId: row.id,
        ...(action === "verify" || action === "reannounce" ? {} : { filePath: row.filePath })
      })
    : undefined
