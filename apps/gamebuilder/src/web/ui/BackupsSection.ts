/**
 * Concise Darklit Backup History section mounted inside `HudApp`.
 * Uses only `--oa-*` Darklit tokens (via existing `.gb-*` classes) and `RingGlyph`.
 */

import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import { RingGlyph, type RingGlyphOptions } from "@openagentsinc/ui"
import type { BackupReason, WorldBackupSummary } from "../backup-storage.ts"

export interface BackupsSectionProps<Msg> {
  readonly backups: ReadonlyArray<WorldBackupSummary>
  readonly storagePersisted: boolean
  readonly amAdmin: boolean
  readonly isOnline: boolean
  readonly onSaveBackup: Msg
  readonly onRestore: (backupId: string) => Msg
  readonly onClone: (backupId: string) => Msg
}

const reasonLabel = (reason: BackupReason): string => {
  switch (reason) {
    case "auto":
      return "Auto"
    case "hourly":
      return "Hourly"
    case "daily":
      return "Daily"
    case "pre_migration":
      return "Migration"
    case "pre_restore":
      return "Safety"
    case "manual":
      return "Manual"
    case "offline_sync":
      return "Sync"
  }
}

const formatRelativeAge = (createdAtMs: number, nowMs: number): string => {
  const diffSec = Math.max(0, Math.floor((nowMs - createdAtMs) / 1000))
  if (diffSec < 60) return "Just now"
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m ago`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h ago`
  const diffDay = Math.floor(diffHr / 24)
  return `${diffDay}d ago`
}

export const renderBackupsSection = <Msg>(
  h: Html.H<Msg>,
  props: BackupsSectionProps<Msg>
): View.Input<Msg, never> => {
  const nowMs = Date.now()
  const storageRing: RingGlyphOptions = props.storagePersisted
    ? { state: "semantic", tone: "ok", label: "Protected" }
    : { state: "idle", label: "Standard" }

  return h.section.class("gb-section").children(
    h.h3.class("gb-section-title").children("Backups"),
    h.div.class("gb-row").children(
      RingGlyph(h, storageRing),
      h.span.class("gb-row-label").children(
        props.storagePersisted ? "Protected storage" : "Local storage"
      ),
      props.amAdmin || !props.isOnline
        ? h.button
            .class("gb-btn")
            .attrs({ type: "button" })
            .on("click", props.onSaveBackup)
            .children("Save backup")
        : null
    ),
    props.backups.length === 0
      ? h.div.class("gb-empty").children(
          RingGlyph(h, { decorative: true }),
          h.span("No backups")
        )
      : h.div.class("gb-list").children(
          props.backups.slice(0, 10).map((backup) => {
            const isSafety =
              backup.reason === "pre_restore" || backup.reason === "pre_migration"
            const ring: RingGlyphOptions = isSafety
              ? { state: "semantic", tone: "warn", label: "Safety" }
              : { state: "idle", settled: true, label: "Backup" }
            const title = `${reasonLabel(backup.reason)} · ${formatRelativeAge(backup.createdAtMs, nowMs)}`
            return h.div
              .key(backup.backupId)
              .class("gb-row")
              .attr("title", `Rev ${backup.worldRev}, ${backup.pieceCount} pieces`)
              .children(
                RingGlyph(h, ring),
                h.span.class("gb-row-label").children(title),
                h.span.class("gb-muted").children(`r${backup.worldRev}`),
                props.amAdmin
                  ? h.button
                      .class("gb-btn")
                      .attrs({ type: "button" })
                      .on("click", props.onRestore(backup.backupId))
                      .children("Restore")
                  : null,
                props.amAdmin
                  ? h.button
                      .class("gb-btn")
                      .attrs({ type: "button" })
                      .on("click", props.onClone(backup.backupId))
                      .children("Clone")
                  : null
              )
          })
        )
  )
}
