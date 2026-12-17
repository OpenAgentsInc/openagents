/**
 * Pending finalizer and shutdown work tracker.
 *
 * Adapted from `anomalyco/opencode` (`packages/util/src/teardown.ts`).
 * Copyright (c) 2025 opencode — MIT License.
 */

export interface PendingEntry {
  readonly label: string
  readonly ms: number
}

// Work that shutdown may be waiting on: layers releasing their resources and
// child processes that have not closed. Read when a shutdown deadline expires
// to name what kept the process alive.
const entries = new Set<{ readonly label: string; readonly since: number }>()

/** Record pending work; call the returned function once it settles. */
export function track(label: string, now = Date.now()): () => void {
  const entry = { label, since: now }
  entries.add(entry)
  return () => {
    entries.delete(entry)
  }
}

/** Pending work, oldest first, with how long each has been pending. */
export function pending(now = Date.now()): Array<PendingEntry> {
  return Array.from(entries, (entry) => ({ label: entry.label, ms: now - entry.since }))
}

/** Format a human-readable shutdown report for stderr diagnostics. */
export function formatPending(
  reason: string,
  items: ReadonlyArray<PendingEntry> = pending()
): string {
  const lines = items.map((item) => `  ${(item.ms / 1000).toFixed(1)}s  ${item.label}`)
  return [
    `${reason}; exiting. Still pending:`,
    ...(lines.length > 0
      ? lines
      : ["  nothing tracked; the stuck finalizer is outside any LayerNode layer"]),
    ""
  ].join("\n")
}
