/**
 * Feature flag enabling the Teams & Projects workspace flow (Team switcher, `/teams`,
 * `/projects`, `/projects/:id` Coordinator + Threads workspace, sidebar Projects group,
 * and Teams shortcuts in the rail, account menu, and Settings).
 */
export const ENABLE_TEAMS_AND_PROJECTS_UI = true

/**
 * Feature flag gating extended Web workspace surfaces (thread triage buckets
 * `Active/Snoozed/Settled/Archive/Briefings`, `/btw`, split-thread compare,
 * project PRs/Issues/Library/Workflows/Connectors tabs, and secondary Settings sections).
 *
 * Kept `false` by default so the Web workspace stays clean and focused.
 */
export const ENABLE_WEB_EXTENDED_WORKSPACE_UI = false

let testExtendedWorkspaceUiOverride: boolean | null = null

export const isWebExtendedWorkspaceUiEnabled = (): boolean =>
  testExtendedWorkspaceUiOverride ?? ENABLE_WEB_EXTENDED_WORKSPACE_UI

export const setWebExtendedWorkspaceUiForTests = (enabled: boolean | null): void => {
  testExtendedWorkspaceUiOverride = enabled
}

/** Recent chat recency cutoff in sidebars (12 hours). Older chats sit behind "Load more". */
export const RECENT_CHAT_WINDOW_MS = 12 * 60 * 60 * 1000

/** Number of older chats revealed per click of "Load more". */
export const OLDER_CHATS_PAGE_SIZE = 10

export interface RecentChatPartition<T> {
  readonly visible: ReadonlyArray<T>
  readonly freshCount: number
  readonly olderTotal: number
  readonly remainingOlder: number
  readonly nextLoadCount: number
}

/**
 * Splits recent chats into those updated within the last 12 hours (plus the active
 * conversation so opening an older thread never hides it) and older chats tucked
 * behind incremental "Load 10 more" pagination.
 */
export const partitionRecentChats = <
  T extends {
    readonly id: string
    readonly updatedAtMs?: number | undefined
    readonly updatedMs?: number | undefined
  }
>(
  items: ReadonlyArray<T>,
  opts: {
    readonly nowMs: number
    readonly olderRevealed: number
    readonly activeId?: string | null | undefined
    readonly bypassCutoff?: boolean | undefined
  }
): RecentChatPartition<T> => {
  if (opts.bypassCutoff) {
    return {
      visible: items,
      freshCount: items.length,
      olderTotal: 0,
      remainingOlder: 0,
      nextLoadCount: 0
    }
  }
  const cutoffMs = opts.nowMs - RECENT_CHAT_WINDOW_MS
  const fresh: Array<T> = []
  const older: Array<T> = []
  for (const item of items) {
    const isActive =
      opts.activeId !== undefined &&
      opts.activeId !== null &&
      opts.activeId.length > 0 &&
      item.id === opts.activeId
    const updatedMs = item.updatedAtMs ?? item.updatedMs ?? 0
    if (isActive || updatedMs >= cutoffMs) {
      fresh.push(item)
    } else {
      older.push(item)
    }
  }
  const revealCount = Math.max(0, Math.min(older.length, Math.trunc(opts.olderRevealed)))
  const visible = revealCount > 0 ? [...fresh, ...older.slice(0, revealCount)] : fresh
  const remainingOlder = older.length - revealCount
  const nextLoadCount = Math.min(OLDER_CHATS_PAGE_SIZE, remainingOlder)
  return {
    visible,
    freshCount: fresh.length,
    olderTotal: older.length,
    remainingOlder,
    nextLoadCount
  }
}
