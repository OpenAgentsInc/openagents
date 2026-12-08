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

/**
 * Dev-only localStorage key for opting into the post-v1 Spark Wallet UI
 * during development (#14554). Never honored in production/release builds.
 */
export const DEV_WALLET_STORAGE_KEY = "oa.dev.wallet" as const

let testDevWalletUiOverride: boolean | null = null

export interface DevWalletFlagContext {
  readonly isDevBuild?: boolean | undefined
  readonly envFlag?: string | undefined
  readonly storageFlag?: string | null | undefined
}

const detectDevRuntime = (): boolean => {
  try {
    const g = globalThis as Record<string, unknown>
    const win = g["window"] as Record<string, unknown> | undefined
    const oaDesktop = win?.["oaDesktop"] as
      | { readonly initialState?: { readonly isDevBuild?: boolean } }
      | undefined
    if (typeof oaDesktop?.initialState?.isDevBuild === "boolean") {
      return oaDesktop.initialState.isDevBuild
    }
    const mobileInit = win?.["__OA_MOBILE_INIT__"] as
      | { readonly channel?: string; readonly devWalletEnabled?: boolean }
      | undefined
    if (mobileInit && typeof mobileInit === "object") {
      if (mobileInit.devWalletEnabled === true) return true
      if (typeof mobileInit.channel === "string") {
        return mobileInit.channel !== "production" && mobileInit.channel !== "prod"
      }
    }
  } catch {
    // ignore host probes
  }
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
  if (proc?.env) {
    if (proc.env["NODE_ENV"] === "production") return false
    if (proc.env["OA_IS_PACKAGED"] === "1") return false
    return true
  }
  const metaEnv = (import.meta as { env?: { DEV?: boolean; PROD?: boolean } }).env
  if (metaEnv) {
    if (metaEnv.PROD === true) return false
    if (metaEnv.DEV === true) return true
  }
  return false
}

const readDefaultDevWalletOptIn = (): boolean => {
  try {
    const g = globalThis as Record<string, unknown>
    const win = g["window"] as Record<string, unknown> | undefined
    const mobileInit = win?.["__OA_MOBILE_INIT__"] as
      | { readonly devWalletEnabled?: boolean }
      | undefined
    if (mobileInit?.devWalletEnabled === true) return true
    const ls = win?.["localStorage"] as { getItem?: (k: string) => string | null } | undefined
    if (ls?.getItem?.(DEV_WALLET_STORAGE_KEY) === "1") return true
  } catch {
    // ignore storage restrictions
  }
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
  if (proc?.env?.["OA_DEV_WALLET"] === "1" || proc?.env?.["VITE_OA_DEV_WALLET"] === "1") {
    return true
  }
  const metaEnv = (import.meta as { env?: Record<string, unknown> }).env
  if (metaEnv?.["VITE_OA_DEV_WALLET"] === "1" || metaEnv?.["VITE_OA_DEV_WALLET"] === "true") {
    return true
  }
  return false
}

/**
 * Dev-only feature flag gating the Spark Wallet UI & bridge (#14554).
 *
 * Returns `true` ONLY when running in a dev build AND explicitly opted in via
 * `OA_DEV_WALLET=1`, `VITE_OA_DEV_WALLET=1`, `localStorage["oa.dev.wallet"]="1"`,
 * or native mobile dev-flag init metadata. Hard-disabled in production/release builds.
 */
export const isDevWalletUiEnabled = (ctx?: DevWalletFlagContext): boolean => {
  if (testDevWalletUiOverride !== null) return testDevWalletUiOverride
  const isDev = ctx?.isDevBuild ?? detectDevRuntime()
  if (!isDev) return false
  if (ctx?.envFlag !== undefined) {
    return ctx.envFlag === "1" || ctx.envFlag.toLowerCase() === "true"
  }
  if (ctx?.storageFlag !== undefined) {
    return ctx.storageFlag === "1" || ctx.storageFlag === "true"
  }
  return readDefaultDevWalletOptIn()
}

export const setDevWalletUiForTests = (enabled: boolean | null): void => {
  testDevWalletUiOverride = enabled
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
