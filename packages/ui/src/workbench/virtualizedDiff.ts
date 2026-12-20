// Firm reason: 6 (Approved packages/ui TypeScript Effect v4 virtualized 100k+-line diff slicer & PR status poll interval #14345).
import type { ParsedDiffLine } from "../diffLines.ts"

export const DEFAULT_VIRTUAL_DIFF_ROW_HEIGHT_PX = 20
export const DEFAULT_VIRTUAL_DIFF_OVERSCAN_ROWS = 24
export const VIRTUAL_DIFF_ACTIVATION_THRESHOLD = 600
export const DIFF_PANEL_TOTAL_ROWS_VIRTUAL_THRESHOLD = 1_200
export const DIFF_PANEL_MULTI_FILE_ROW_THRESHOLD = 200
export const LOCAL_PR_STATUS_REFRESH_INTERVAL_MS = 30_000

export interface VirtualizedDiffWindow<T = ParsedDiffLine> {
  readonly virtualized: boolean
  readonly totalRows: number
  readonly startIndex: number
  readonly endIndex: number
  readonly topSpacerPx: number
  readonly bottomSpacerPx: number
  readonly totalHeightPx: number
  readonly visibleRows: ReadonlyArray<T>
}

/**
 * Computes a bounded virtualized viewport slice over arbitrarily large (`100,000+`-line)
 * unified diffs so opening a workspace compared against the wrong target branch never
 * freezes or crashes the renderer DOM.
 */
export function computeVirtualizedDiffWindow<T = ParsedDiffLine>(opts: {
  readonly rows: ReadonlyArray<T>
  readonly scrollTopPx: number
  readonly viewportHeightPx: number
  readonly rowHeightPx?: number | undefined
  readonly overscanRows?: number | undefined
  readonly thresholdRows?: number | undefined
}): VirtualizedDiffWindow<T> {
  const totalRows = opts.rows.length
  const rowHeight = Math.max(12, Math.floor(opts.rowHeightPx ?? DEFAULT_VIRTUAL_DIFF_ROW_HEIGHT_PX))
  const overscan = Math.max(4, Math.floor(opts.overscanRows ?? DEFAULT_VIRTUAL_DIFF_OVERSCAN_ROWS))
  const threshold = Math.max(64, Math.floor(opts.thresholdRows ?? VIRTUAL_DIFF_ACTIVATION_THRESHOLD))
  const totalHeightPx = totalRows * rowHeight

  if (totalRows <= threshold) {
    return {
      virtualized: false,
      totalRows,
      startIndex: 0,
      endIndex: totalRows,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      totalHeightPx,
      visibleRows: opts.rows
    }
  }

  const safeScrollTop = Math.max(0, opts.scrollTopPx)
  const safeViewport = Math.max(rowHeight * 8, opts.viewportHeightPx)
  const firstVisible = Math.floor(safeScrollTop / rowHeight)
  const visibleCount = Math.ceil(safeViewport / rowHeight)

  const startIndex = Math.max(0, firstVisible - overscan)
  const endIndex = Math.min(totalRows, firstVisible + visibleCount + overscan)
  const topSpacerPx = startIndex * rowHeight
  const bottomSpacerPx = Math.max(0, (totalRows - endIndex) * rowHeight)

  return {
    virtualized: true,
    totalRows,
    startIndex,
    endIndex,
    topSpacerPx,
    bottomSpacerPx,
    totalHeightPx,
    visibleRows: opts.rows.slice(startIndex, endIndex)
  }
}
