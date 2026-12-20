// Firm reason: 6 (Electron Desktop OS SIGKILL renderer watchdog & OOP sandbox enforcement for 4-surface SEP-1865 MCP Apps #14931).
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { Duration, Effect, Schema } from "effect"
import * as electronNs from "electron"
import type { BrowserWindow } from "electron"
import {
  ARTIFACT_HOST,
  ARTIFACT_PROTOCOL,
  isOutOfProcessMcpFrame,
  MCP_APP_HOST,
  MCP_APP_PROTOCOL,
  OA_IPC,
  type McpAppDisplayMode,
  type McpAppFrameProcessIdentity
} from "../../shared/ipc.ts"
import { isRendererUrl } from "../windows/scheme.ts"
import {
  buildTerminatedMcpAppDocument,
  DesktopMcpAppRegistry,
  getSharedDesktopMcpAppRegistry,
  MCP_APP_TERMINATED_BANNER_TEXT,
  parseMcpAppPanelUrl,
  type McpAppBridgeInitOutcome
} from "./mcpAppProtocol.ts"

export const DEFAULT_FOCUS_THEFT_WINDOW_MS = 500
export const DEFAULT_MAX_UNSOLICITED_FOCUS_STEALS = 3
export const DEFAULT_MAX_UNACTIVATED_GUEST_KEYSTROKES = 4
export const DEFAULT_USER_GESTURE_GRACE_MS = 250
export const DEFAULT_HEARTBEAT_STALL_MS = 5_000

export const McpAppWatchdogReasonSchema = Schema.Literals([
  "unauthorized_navigation",
  "focus_theft_loop",
  "unactivated_keystroke_capture",
  "renderer_unresponsive",
  "renderer_gone",
  "oop_violation"
])
export type McpAppWatchdogReason = typeof McpAppWatchdogReasonSchema.Type

export class McpAppWatchdogError extends Schema.TaggedError<McpAppWatchdogError>()(
  "McpAppWatchdogError",
  {
    code: Schema.String,
    appId: Schema.String,
    message: Schema.String
  }
) {}

export interface McpAppTerminationRecord {
  readonly appId: string
  readonly frameUrl: string
  readonly guestOsPid: number | null
  readonly frameProcessId: number | null
  readonly hostProcessId: number | null
  readonly reason: McpAppWatchdogReason
  readonly detail: string
  readonly sigkillSent: boolean
  readonly quarantined: boolean
  readonly uiState: typeof MCP_APP_TERMINATED_BANNER_TEXT
  readonly replacementHtml: string
  readonly terminatedAtMs: number
}

export type OsKillProcessFn = (pid: number, signal: NodeJS.Signals) => boolean

const defaultKillProcess: OsKillProcessFn = (pid, signal) => {
  try {
    return process.kill(pid, signal)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    if (code === "ESRCH") {
      return false
    }
    recordNonFatalError("desktop/mcp-app-watchdog", err, "sigkill-guest-renderer")
    return false
  }
}

const isPositiveSafeOsPid = (pid: unknown): pid is number =>
  typeof pid === "number" && Number.isInteger(pid) && pid > 1

const isPositiveRendererProcessId = (id: unknown): id is number =>
  typeof id === "number" && Number.isInteger(id) && id > 0

function getElectronBrowserWindow(): typeof import("electron").BrowserWindow | undefined {
  return (electronNs as Partial<typeof import("electron")>).BrowserWindow
}

export interface BrowserWindowCollectionLike {
  readonly getAllWindows?:
    | (() => ReadonlyArray<{
        readonly isDestroyed: () => boolean
        readonly webContents?: {
          readonly mainFrame?: { readonly osProcessId?: number | undefined } | null | undefined
          readonly getOSProcessId?: (() => number) | undefined
        } | null | undefined
      }>)
    | undefined
}

/**
 * Collects OS PIDs of every live `BrowserWindow` main renderer so the watchdog
 * can never `SIGKILL` any active OpenAgents host window process.
 */
export const collectLiveBrowserWindowOsPids = (
  browserWindowApi?: BrowserWindowCollectionLike | undefined
): ReadonlySet<number> => {
  const pids = new Set<number>()
  try {
    const bw = browserWindowApi ?? getElectronBrowserWindow()
    if (typeof bw?.getAllWindows !== "function") return pids
    for (const win of bw.getAllWindows()) {
      if (!win || win.isDestroyed()) continue
      const wc = win.webContents
      const mfPid = wc?.mainFrame?.osProcessId
      if (isPositiveSafeOsPid(mfPid)) {
        pids.add(mfPid)
      }
      const wcPid = typeof wc?.getOSProcessId === "function" ? wc.getOSProcessId() : undefined
      if (isPositiveSafeOsPid(wcPid)) {
        pids.add(wcPid)
      }
    }
  } catch (err) {
    recordNonFatalError("desktop/mcp-app-watchdog", err, "collect-live-window-pids")
  }
  return pids
}

/**
 * Strict navigation lock for `oa-mcp-app://` guest frames: only `oa-mcp-app://panel/<namespace>/<panelId>`
 * without path traversal is permitted. Any navigation to `https:`, `http:`, `file:`, `openagents:`,
 * `javascript:`, `data:`, or `about:` is rejected as an escape attempt.
 */
export const isAllowedMcpAppNavigationUrl = (rawUrl: string): boolean => {
  const parsed = parseMcpAppPanelUrl(rawUrl)
  if (!parsed) return false
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return false
  }
  return url.protocol === `${MCP_APP_PROTOCOL}:` && url.host === MCP_APP_HOST
}

export const isAllowedArtifactNavigationUrl = (rawUrl: string): boolean => {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return false
  }
  if (url.protocol !== `${ARTIFACT_PROTOCOL}:` || url.host !== ARTIFACT_HOST) {
    return false
  }
  const segments = url.pathname
    .split("/")
    .map((segment) => decodeURIComponent(segment.trim()))
    .filter(Boolean)
  if (segments.length === 0) return false
  return !segments.some((segment) => segment === "." || segment === "..")
}

export const isMcpAppSourceUrl = (rawUrl: string | null | undefined): boolean => {
  if (!rawUrl) return false
  const trimmed = rawUrl.trim().toLowerCase()
  return (
    trimmed.startsWith(`${MCP_APP_PROTOCOL}://`) ||
    trimmed.startsWith("ui://") ||
    trimmed.startsWith(`${ARTIFACT_PROTOCOL}://`)
  )
}

export interface WatchdogFrameLike {
  readonly url?: string | null | undefined
  readonly processId?: number | undefined
  readonly osProcessId?: number | undefined
  readonly isDestroyed?: (() => boolean) | undefined
  readonly framesInSubtree?: ReadonlyArray<WatchdogFrameLike> | undefined
  readonly frames?: ReadonlyArray<WatchdogFrameLike> | undefined
}

export interface WatchdogGuestWebContentsLike {
  readonly getOSProcessId?: (() => number) | undefined
  readonly getProcessId?: (() => number) | undefined
  readonly getURL?: (() => string) | undefined
  readonly isDestroyed?: (() => boolean) | undefined
  readonly forcefullyCrashRenderer?: (() => void) | undefined
  readonly on: (event: string, listener: (...args: Array<unknown>) => void) => unknown
  readonly removeListener?: (
    event: string,
    listener: (...args: Array<unknown>) => void
  ) => unknown
}

export interface WatchdogHostWindowLike {
  readonly isDestroyed: () => boolean
  readonly focus?: (() => void) | undefined
  readonly webContents: {
    readonly getURL: () => string
    readonly getOSProcessId?: (() => number) | undefined
    readonly getProcessId?: (() => number) | undefined
    readonly mainFrame?: WatchdogFrameLike | null | undefined
    readonly focusedFrame?: WatchdogFrameLike | null | undefined
    readonly send: (channel: string, ...args: Array<unknown>) => void
    readonly on?: (event: string, listener: (...args: Array<unknown>) => void) => unknown
    readonly removeListener?: (
      event: string,
      listener: (...args: Array<unknown>) => void
    ) => unknown
  }
}

/**
 * Enumerates active `oa-mcp-app://` / `ui://` child frames under `mainFrame`
 * (excluding `mainFrame` itself and destroyed frames).
 */
export const resolveMcpSubframesInWindow = (
  mainFrame: WatchdogFrameLike | null | undefined
): ReadonlyArray<WatchdogFrameLike> => {
  if (!mainFrame) return []
  const candidates = mainFrame.framesInSubtree ?? mainFrame.frames ?? []
  const seen = new Set<WatchdogFrameLike>()
  const out: Array<WatchdogFrameLike> = []
  for (const frame of candidates) {
    if (!frame || frame === mainFrame) continue
    if (frame.isDestroyed?.() === true) continue
    if (!isMcpAppSourceUrl(frame.url)) continue
    if (seen.has(frame)) continue
    seen.add(frame)
    out.push(frame)
  }
  return out
}

const sameMcpPanelTarget = (a: string, b: string): boolean => {
  const parsedA = parseMcpAppPanelUrl(a)
  const parsedB = parseMcpAppPanelUrl(b)
  if (parsedA && parsedB) {
    return (
      parsedA.namespace.toLowerCase() === parsedB.namespace.toLowerCase() &&
      parsedA.panelId === parsedB.panelId
    )
  }
  return a.trim() === b.trim()
}

/**
 * Locates the child `WebFrameMain` in `mainFrame.framesInSubtree` matching `requestedFrameUrl`.
 * Fails closed (`null`) if no matching child MCP frame exists or if omitted `requestedFrameUrl` is ambiguous.
 */
export const findMatchingMcpSubframe = (
  mainFrame: WatchdogFrameLike | null | undefined,
  requestedFrameUrl?: string | undefined
): WatchdogFrameLike | null => {
  const subframes = resolveMcpSubframesInWindow(mainFrame)
  if (subframes.length === 0) return null
  const target = requestedFrameUrl?.trim() ?? ""
  if (target.length > 0) {
    const matches = subframes.filter((f) => typeof f.url === "string" && sameMcpPanelTarget(f.url, target))
    return matches.length === 1 ? matches[0]! : matches[0] ?? null
  }
  const mcpOnly = subframes.filter((f) => {
    const u = f.url?.trim().toLowerCase() ?? ""
    return u.startsWith(`${MCP_APP_PROTOCOL}://`) || u.startsWith("ui://")
  })
  return mcpOnly.length === 1 ? mcpOnly[0]! : null
}

export interface DesktopMcpAppWatchdogOptions {
  readonly registry?: DesktopMcpAppRegistry | undefined
  readonly killProcess?: OsKillProcessFn | undefined
  readonly now?: (() => number) | undefined
  readonly hostMainPid?: number | undefined
  readonly getLiveHostOsPids?: (() => Iterable<number>) | undefined
  readonly focusWindowMs?: number | undefined
  readonly maxUnsolicitedFocusSteals?: number | undefined
  readonly maxUnactivatedGuestKeystrokes?: number | undefined
  readonly userGestureGraceMs?: number | undefined
  readonly onTerminated?: ((record: McpAppTerminationRecord) => void) | undefined
}

const deriveAppIdFromUrl = (frameUrl: string, fallback = "mcp-app"): string => {
  const parsed = parseMcpAppPanelUrl(frameUrl)
  if (parsed) {
    return `${parsed.namespace}/${parsed.panelId}`
  }
  const trimmed = frameUrl.trim()
  if (trimmed.startsWith("ui://")) {
    return trimmed.slice("ui://".length) || fallback
  }
  try {
    const u = new URL(trimmed)
    if (u.protocol === `${ARTIFACT_PROTOCOL}:` && u.host === ARTIFACT_HOST) {
      const id = decodeURIComponent(u.pathname.replace(/^\/+/, "").replace(/\/+$/, "")).trim()
      if (id) return `artifact/${id}`
    }
  } catch {
    // ignore non-URL appId strings
  }
  return fallback
}

const normalizeWatchdogAppId = (appIdOrUrl: string): string => {
  const trimmed = appIdOrUrl.trim()
  if (!trimmed) return "mcp-app"
  if (isMcpAppSourceUrl(trimmed)) {
    return deriveAppIdFromUrl(trimmed, trimmed)
  }
  return trimmed
}

export class DesktopMcpAppWatchdog {
  private readonly registry: DesktopMcpAppRegistry
  private readonly killProcess: OsKillProcessFn
  private readonly now: () => number
  private readonly hostMainPid: number
  private readonly getLiveHostOsPids: () => Iterable<number>
  private readonly focusWindowMs: number
  private readonly maxUnsolicitedFocusSteals: number
  private readonly maxUnactivatedGuestKeystrokes: number
  private readonly userGestureGraceMs: number
  private readonly onTerminated?: ((record: McpAppTerminationRecord) => void) | undefined

  private readonly focusStealTimestamps = new Map<string, Array<number>>()
  private readonly unactivatedKeystrokeCounts = new Map<string, number>()
  private readonly pointerActivatedApps = new Set<string>()
  private readonly lastUserGestureMs = new Map<string, number>()
  private readonly lastHeartbeatMs = new Map<string, number>()
  private readonly terminationLog: Array<McpAppTerminationRecord> = []
  private readonly terminatedAppIds = new Set<string>()

  constructor(options?: DesktopMcpAppWatchdogOptions) {
    this.registry = options?.registry ?? getSharedDesktopMcpAppRegistry()
    this.killProcess = options?.killProcess ?? defaultKillProcess
    this.now = options?.now ?? (() => Date.now())
    this.hostMainPid = options?.hostMainPid ?? process.pid
    this.getLiveHostOsPids = options?.getLiveHostOsPids ?? collectLiveBrowserWindowOsPids
    this.focusWindowMs = options?.focusWindowMs ?? DEFAULT_FOCUS_THEFT_WINDOW_MS
    this.maxUnsolicitedFocusSteals =
      options?.maxUnsolicitedFocusSteals ?? DEFAULT_MAX_UNSOLICITED_FOCUS_STEALS
    this.maxUnactivatedGuestKeystrokes =
      options?.maxUnactivatedGuestKeystrokes ?? DEFAULT_MAX_UNACTIVATED_GUEST_KEYSTROKES
    this.userGestureGraceMs = options?.userGestureGraceMs ?? DEFAULT_USER_GESTURE_GRACE_MS
    this.onTerminated = options?.onTerminated
  }

  getTerminations(): ReadonlyArray<McpAppTerminationRecord> {
    return this.terminationLog
  }

  isAppTerminated(appId: string): boolean {
    return this.terminatedAppIds.has(normalizeWatchdogAppId(appId))
  }

  hasRecentUserGesture(appId: string, nowMs = this.now()): boolean {
    const id = normalizeWatchdogAppId(appId)
    const lastGesture = this.lastUserGestureMs.get(id)
    return lastGesture !== undefined && nowMs - lastGesture <= this.userGestureGraceMs
  }

  markUserGesture(appId: string, timestampMs = this.now()): void {
    const id = normalizeWatchdogAppId(appId)
    this.lastUserGestureMs.set(id, timestampMs)
    this.focusStealTimestamps.delete(id)
    this.unactivatedKeystrokeCounts.delete(id)
    this.pointerActivatedApps.add(id)
  }

  grantSubframeGesture(appIdOrFrameUrl: string, timestampMs = this.now()): void {
    this.markUserGesture(appIdOrFrameUrl, timestampMs)
  }

  revokeSubframeGesture(appIdOrFrameUrl: string): void {
    const id = normalizeWatchdogAppId(appIdOrFrameUrl)
    this.pointerActivatedApps.delete(id)
  }

  recordHeartbeat(appId: string, timestampMs = this.now()): void {
    this.lastHeartbeatMs.set(normalizeWatchdogAppId(appId), timestampMs)
  }

  reset(): void {
    this.focusStealTimestamps.clear()
    this.unactivatedKeystrokeCounts.clear()
    this.pointerActivatedApps.clear()
    this.lastUserGestureMs.clear()
    this.lastHeartbeatMs.clear()
    this.terminationLog.length = 0
    this.terminatedAppIds.clear()
  }

  /**
   * Fail-closed host-PID & OOP-renderer safety check (`C5-13`, `C5-14`):
   * Returns `true` ONLY when `guestOsPid`, `hostOsPid`, `frameProcessId`, and `hostProcessId`
   * are all verified positive integers, strictly distinct from each other, and `guestOsPid`
   * does not match `process.pid`, `this.hostMainPid`, `hostOsPid`, or any live `BrowserWindow`.
   */
  private isVerifiedIsolatedGuestProcess(input: {
    readonly allowSigkill?: boolean | undefined
    readonly guestOsPid?: number | null | undefined
    readonly hostOsPid?: number | null | undefined
    readonly frameProcessId?: number | null | undefined
    readonly hostProcessId?: number | null | undefined
  }): input is {
    readonly allowSigkill?: boolean | undefined
    readonly guestOsPid: number
    readonly hostOsPid: number
    readonly frameProcessId: number
    readonly hostProcessId: number
  } {
    if (input.allowSigkill === false) return false
    if (!isPositiveSafeOsPid(input.guestOsPid)) return false
    if (!isPositiveSafeOsPid(input.hostOsPid)) return false
    if (!isPositiveRendererProcessId(input.frameProcessId)) return false
    if (!isPositiveRendererProcessId(input.hostProcessId)) return false
    if (input.frameProcessId === input.hostProcessId) return false
    if (input.guestOsPid === input.hostOsPid) return false
    if (input.guestOsPid === process.pid || input.guestOsPid === this.hostMainPid) return false
    for (const livePid of this.getLiveHostOsPids()) {
      if (livePid === input.guestOsPid) return false
    }
    const liveWindowPids = collectLiveBrowserWindowOsPids()
    if (liveWindowPids.has(input.guestOsPid)) return false
    return true
  }

  private terminateGuest(input: {
    readonly appId: string
    readonly frameUrl: string
    readonly guestOsPid?: number | null | undefined
    readonly frameProcessId?: number | null | undefined
    readonly hostProcessId?: number | null | undefined
    readonly hostOsPid?: number | null | undefined
    readonly allowSigkill?: boolean | undefined
    readonly reason: McpAppWatchdogReason
    readonly detail: string
    readonly forceCrash?: (() => void) | undefined
    readonly notifyHost?: ((record: McpAppTerminationRecord) => void) | undefined
  }): McpAppTerminationRecord {
    const terminatedAtMs = this.now()
    const quarantineRec = this.registry.quarantineByUrl(
      input.frameUrl,
      `${input.reason}: ${input.detail}`,
      terminatedAtMs
    )
    const quarantined = quarantineRec !== null || this.registry.isUrlQuarantined(input.frameUrl)

    let sigkillSent = false
    const safeToKill = this.isVerifiedIsolatedGuestProcess(input)

    if (safeToKill) {
      sigkillSent = this.killProcess(input.guestOsPid, "SIGKILL")
      // NEVER call forceCrash() when !safeToKill — doing so crashes a shared host renderer!
      if (!sigkillSent && input.forceCrash) {
        try {
          input.forceCrash()
        } catch (err) {
          recordNonFatalError("desktop/mcp-app-watchdog", err, "force-crash-guest-renderer")
        }
      }
    }

    const normalizedId = normalizeWatchdogAppId(input.appId)
    this.terminatedAppIds.add(normalizedId)
    this.focusStealTimestamps.delete(normalizedId)
    this.unactivatedKeystrokeCounts.delete(normalizedId)
    this.pointerActivatedApps.delete(normalizedId)

    const record: McpAppTerminationRecord = {
      appId: input.appId,
      frameUrl: input.frameUrl,
      guestOsPid: typeof input.guestOsPid === "number" ? input.guestOsPid : null,
      frameProcessId: typeof input.frameProcessId === "number" ? input.frameProcessId : null,
      hostProcessId: typeof input.hostProcessId === "number" ? input.hostProcessId : null,
      reason: input.reason,
      detail: input.detail,
      sigkillSent,
      quarantined,
      uiState: MCP_APP_TERMINATED_BANNER_TEXT,
      replacementHtml: buildTerminatedMcpAppDocument(input.reason),
      terminatedAtMs
    }

    this.terminationLog.push(record)
    try {
      input.notifyHost?.(record)
    } catch (err) {
      recordNonFatalError("desktop/mcp-app-watchdog", err, "notify-host-window")
    }
    try {
      this.onTerminated?.(record)
    } catch (err) {
      recordNonFatalError("desktop/mcp-app-watchdog", err, "watchdog-on-terminated-callback")
    }
    return record
  }

  /**
   * Enforces `frame.processId !== appPage.processId` out-of-process verification before
   * delivering MCP App `ui/initialize` bridge payloads. Quarantines in-process frames
   * without touching the host renderer OS PID.
   */
  verifyAndGateBridgeInit(input: {
    readonly frame: McpAppFrameProcessIdentity | null | undefined
    readonly appPage: McpAppFrameProcessIdentity | null | undefined
    readonly requestId: string | number
    readonly displayMode?: McpAppDisplayMode | undefined
    readonly notifyHost?: ((record: McpAppTerminationRecord) => void) | undefined
  }): McpAppBridgeInitOutcome {
    const frameUrl = input.frame?.url?.trim() ?? ""
    const appId = deriveAppIdFromUrl(frameUrl)

    const outcome = this.registry.initializeBridgeForFrame({
      frame: input.frame,
      appPage: input.appPage,
      requestId: input.requestId,
      displayMode: input.displayMode
    })

    if (!outcome.ok && !isOutOfProcessMcpFrame(input.frame, input.appPage)) {
      this.terminateGuest({
        appId,
        frameUrl,
        guestOsPid: input.frame?.osProcessId ?? null,
        frameProcessId: input.frame?.processId ?? null,
        hostProcessId: input.appPage?.processId ?? null,
        hostOsPid: input.appPage?.osProcessId ?? null,
        allowSigkill: false,
        reason: "oop_violation",
        detail: "Out-of-process MCP frame required.",
        notifyHost: input.notifyHost
      })
    }

    if (outcome.ok) {
      this.recordHeartbeat(appId)
    }
    return outcome
  }

  /**
   * Inspects `will-navigate` / `will-frame-navigate` attempts from an `oa-mcp-app://` guest.
   * Any navigation outside `oa-mcp-app://panel/<namespace>/<panelId>` is cancelled via
   * `preventDefault()`, immediately `SIGKILL`s the verified OOP guest OS PID, and quarantines the app.
   */
  handleNavigationAttempt(input: {
    readonly appId?: string | undefined
    readonly sourceFrameUrl: string
    readonly targetUrl: string
    readonly guestOsPid?: number | null | undefined
    readonly frameProcessId?: number | null | undefined
    readonly hostProcessId?: number | null | undefined
    readonly hostOsPid?: number | null | undefined
    readonly preventDefault?: (() => void) | undefined
    readonly forceCrash?: (() => void) | undefined
    readonly notifyHost?: ((record: McpAppTerminationRecord) => void) | undefined
  }): {
    readonly allowed: boolean
    readonly terminated: McpAppTerminationRecord | null
  } {
    if (!isMcpAppSourceUrl(input.sourceFrameUrl)) {
      return { allowed: true, terminated: null }
    }
    const appId = normalizeWatchdogAppId(input.appId ?? deriveAppIdFromUrl(input.sourceFrameUrl))
    const sourceIsArtifact = input.sourceFrameUrl
      .trim()
      .toLowerCase()
      .startsWith(`${ARTIFACT_PROTOCOL}://`)
    const allowedTarget = sourceIsArtifact
      ? isAllowedArtifactNavigationUrl(input.targetUrl)
      : isAllowedMcpAppNavigationUrl(input.targetUrl)
    if (
      !this.isAppTerminated(appId) &&
      !this.registry.isUrlQuarantined(input.sourceFrameUrl) &&
      allowedTarget &&
      !this.registry.isUrlQuarantined(input.targetUrl)
    ) {
      return { allowed: true, terminated: null }
    }

    input.preventDefault?.()
    const terminated = this.terminateGuest({
      appId,
      frameUrl: input.sourceFrameUrl,
      guestOsPid: input.guestOsPid,
      frameProcessId: input.frameProcessId,
      hostProcessId: input.hostProcessId,
      hostOsPid: input.hostOsPid,
      reason: "unauthorized_navigation",
      detail: "Blocked guest navigation escape.",
      forceCrash: input.forceCrash,
      notifyHost: input.notifyHost
    })
    return { allowed: false, terminated }
  }

  /**
   * Detects unsolicited focus/blur theft loops (`> 3` steals within `500ms`) and immediately
   * `SIGKILL`s + quarantines the rogue guest renderer while restoring host focus.
   */
  recordGuestFocusEvent(input: {
    readonly appId?: string | undefined
    readonly frameUrl: string
    readonly kind: "focus" | "blur"
    readonly userInitiated?: boolean | undefined
    readonly guestOsPid?: number | null | undefined
    readonly frameProcessId?: number | null | undefined
    readonly hostProcessId?: number | null | undefined
    readonly hostOsPid?: number | null | undefined
    readonly restoreHostFocus?: (() => void) | undefined
    readonly forceCrash?: (() => void) | undefined
    readonly notifyHost?: ((record: McpAppTerminationRecord) => void) | undefined
  }): McpAppTerminationRecord | null {
    const appId = input.appId ?? deriveAppIdFromUrl(input.frameUrl)
    if (this.isAppTerminated(appId)) {
      return null
    }
    const nowMs = this.now()

    if (input.userInitiated === true) {
      this.markUserGesture(appId, nowMs)
      return null
    }

    const lastGesture = this.lastUserGestureMs.get(appId)
    if (lastGesture !== undefined && nowMs - lastGesture <= this.userGestureGraceMs) {
      return null
    }

    const cutoff = nowMs - this.focusWindowMs
    const prev = this.focusStealTimestamps.get(appId) ?? []
    const recent = prev.filter((ts) => ts > cutoff)
    recent.push(nowMs)
    this.focusStealTimestamps.set(appId, recent)

    if (recent.length <= this.maxUnsolicitedFocusSteals) {
      return null
    }

    input.restoreHostFocus?.()
    return this.terminateGuest({
      appId,
      frameUrl: input.frameUrl,
      guestOsPid: input.guestOsPid,
      frameProcessId: input.frameProcessId,
      hostProcessId: input.hostProcessId,
      hostOsPid: input.hostOsPid,
      reason: "focus_theft_loop",
      detail: "Guest focus theft loop.",
      forceCrash: input.forceCrash,
      notifyHost: input.notifyHost
    })
  }

  /**
   * Unactivated-guest-keystroke tripwire: if an MCP/artifact subframe receives `> 4` keystrokes
   * (`keyDown`) while `userInitiated === false` (no recent explicit pointer gesture on that guest
   * frame), immediately triggers OS `SIGKILL` + quarantine (`reason: "unactivated_keystroke_capture"`).
   */
  recordGuestKeystrokeEvent(input: {
    readonly appId?: string | undefined
    readonly frameUrl: string
    readonly userInitiated?: boolean | undefined
    readonly guestOsPid?: number | null | undefined
    readonly frameProcessId?: number | null | undefined
    readonly hostProcessId?: number | null | undefined
    readonly hostOsPid?: number | null | undefined
    readonly restoreHostFocus?: (() => void) | undefined
    readonly forceCrash?: (() => void) | undefined
    readonly notifyHost?: ((record: McpAppTerminationRecord) => void) | undefined
  }): McpAppTerminationRecord | null {
    const appId = normalizeWatchdogAppId(input.appId ?? deriveAppIdFromUrl(input.frameUrl))
    if (this.isAppTerminated(appId)) {
      return null
    }
    const nowMs = this.now()
    const activated =
      input.userInitiated === true ||
      (input.userInitiated === undefined &&
        (this.pointerActivatedApps.has(appId) || this.hasRecentUserGesture(appId, nowMs)))
    if (activated) {
      this.unactivatedKeystrokeCounts.delete(appId)
      return null
    }

    const nextCount = (this.unactivatedKeystrokeCounts.get(appId) ?? 0) + 1
    this.unactivatedKeystrokeCounts.set(appId, nextCount)
    if (nextCount <= this.maxUnactivatedGuestKeystrokes) {
      return null
    }

    this.unactivatedKeystrokeCounts.delete(appId)
    input.restoreHostFocus?.()
    return this.terminateGuest({
      appId,
      frameUrl: input.frameUrl,
      guestOsPid: input.guestOsPid,
      frameProcessId: input.frameProcessId,
      hostProcessId: input.hostProcessId,
      hostOsPid: input.hostOsPid,
      reason: "unactivated_keystroke_capture",
      detail: "Guest frame captured > 4 keystrokes without explicit pointer activation.",
      forceCrash: input.forceCrash,
      notifyHost: input.notifyHost
    })
  }

  /**
   * Terminates an unresponsive MCP App guest renderer immediately via OS `SIGKILL`.
   */
  handleRendererUnresponsive(input: {
    readonly appId?: string | undefined
    readonly frameUrl: string
    readonly guestOsPid?: number | null | undefined
    readonly frameProcessId?: number | null | undefined
    readonly hostProcessId?: number | null | undefined
    readonly hostOsPid?: number | null | undefined
    readonly detail?: string | undefined
    readonly forceCrash?: (() => void) | undefined
    readonly notifyHost?: ((record: McpAppTerminationRecord) => void) | undefined
  }): McpAppTerminationRecord {
    const appId = input.appId ?? deriveAppIdFromUrl(input.frameUrl)
    return this.terminateGuest({
      appId,
      frameUrl: input.frameUrl,
      guestOsPid: input.guestOsPid,
      frameProcessId: input.frameProcessId,
      hostProcessId: input.hostProcessId,
      hostOsPid: input.hostOsPid,
      reason: "renderer_unresponsive",
      detail: input.detail ?? "Guest renderer unresponsive.",
      forceCrash: input.forceCrash,
      notifyHost: input.notifyHost
    })
  }

  /**
   * Quarantines and reports an `oa-mcp-app://` guest frame whose OOP renderer exited/crashed.
   */
  handleRendererGone(input: {
    readonly appId?: string | undefined
    readonly frameUrl: string
    readonly guestOsPid?: number | null | undefined
    readonly frameProcessId?: number | null | undefined
    readonly hostProcessId?: number | null | undefined
    readonly hostOsPid?: number | null | undefined
    readonly notifyHost?: ((record: McpAppTerminationRecord) => void) | undefined
  }): McpAppTerminationRecord {
    const appId = input.appId ?? deriveAppIdFromUrl(input.frameUrl)
    return this.terminateGuest({
      appId,
      frameUrl: input.frameUrl,
      guestOsPid: input.guestOsPid,
      frameProcessId: input.frameProcessId,
      hostProcessId: input.hostProcessId,
      hostOsPid: input.hostOsPid,
      allowSigkill: false,
      reason: "renderer_gone",
      detail: "Guest renderer exited.",
      notifyHost: input.notifyHost
    })
  }

  /**
   * Effect-scheduled heartbeat stall monitor (uses `Effect.sleep`, zero raw JS timers).
   */
  monitorHeartbeatEffect(input: {
    readonly appId: string
    readonly frameUrl: string
    readonly getGuestOsPid: () => number | null
    readonly hostOsPid?: number | null | undefined
    readonly frameProcessId?: number | null | undefined
    readonly hostProcessId?: number | null | undefined
    readonly stallBudgetMs?: number | undefined
    readonly sampleIntervalMs?: number | undefined
    readonly notifyHost?: ((record: McpAppTerminationRecord) => void) | undefined
  }): Effect.Effect<McpAppTerminationRecord | null> {
    const stallBudgetMs = input.stallBudgetMs ?? DEFAULT_HEARTBEAT_STALL_MS
    const sampleIntervalMs = input.sampleIntervalMs ?? 250
    this.recordHeartbeat(input.appId)

    const checkOnce = Effect.sync(() => {
      if (this.isAppTerminated(input.appId)) {
        return null
      }
      const last = this.lastHeartbeatMs.get(input.appId) ?? this.now()
      if (this.now() - last > stallBudgetMs) {
        return this.handleRendererUnresponsive({
          appId: input.appId,
          frameUrl: input.frameUrl,
          guestOsPid: input.getGuestOsPid(),
          hostOsPid: input.hostOsPid,
          frameProcessId: input.frameProcessId,
          hostProcessId: input.hostProcessId,
          detail: "Guest heartbeat stalled.",
          notifyHost: input.notifyHost
        })
      }
      return undefined
    })

    return Effect.gen(function* () {
      let outcome: McpAppTerminationRecord | null | undefined = undefined
      while (outcome === undefined) {
        yield* Effect.sleep(Duration.millis(sampleIntervalMs))
        outcome = yield* checkOnce
      }
      return outcome
    }).pipe(Effect.annotateLogs({ component: "DesktopMcpAppWatchdog", appId: input.appId }))
  }

  /**
   * Attaches navigation, focus-theft, and unresponsive `SIGKILL` guards to a dedicated guest `WebContents`.
   */
  attachToGuestWebContents(
    guest: WatchdogGuestWebContentsLike,
    meta: {
      readonly appId?: string | undefined
      readonly frameUrl: string
      readonly hostWindow?: WatchdogHostWindowLike | undefined
    }
  ): () => void {
    const appId = meta.appId ?? deriveAppIdFromUrl(meta.frameUrl)
    const resolveGuestOsPid = (): number | null =>
      typeof guest.getOSProcessId === "function" ? guest.getOSProcessId() : null
    const resolveFramePid = (): number | null =>
      typeof guest.getProcessId === "function" ? guest.getProcessId() : null
    const resolveHostPid = (): number | null => {
      const mfPid = meta.hostWindow?.webContents.mainFrame?.processId
      if (isPositiveRendererProcessId(mfPid)) return mfPid
      const wcPid =
        typeof meta.hostWindow?.webContents.getProcessId === "function"
          ? meta.hostWindow.webContents.getProcessId()
          : null
      return isPositiveRendererProcessId(wcPid) ? wcPid : null
    }
    const resolveHostOsPid = (): number | null => {
      const mfOsPid = meta.hostWindow?.webContents.mainFrame?.osProcessId
      if (isPositiveSafeOsPid(mfOsPid)) return mfOsPid
      const wcOsPid =
        typeof meta.hostWindow?.webContents.getOSProcessId === "function"
          ? meta.hostWindow.webContents.getOSProcessId()
          : null
      return isPositiveSafeOsPid(wcOsPid) ? wcOsPid : null
    }
    const notifyHost = (record: McpAppTerminationRecord) => {
      const hostWin = meta.hostWindow
      if (!hostWin || hostWin.isDestroyed()) return
      if (!isRendererUrl(hostWin.webContents.getURL())) return
      hostWin.webContents.send(OA_IPC.MCP_APP_TERMINATED, record)
    }
    const forceCrash =
      typeof guest.forcefullyCrashRenderer === "function"
        ? () => guest.forcefullyCrashRenderer!()
        : undefined

    const onWillNavigate = (...args: Array<unknown>) => {
      const ev = args[0] as { preventDefault?: () => void; url?: string } | undefined
      const targetUrl =
        typeof args[1] === "string" ? args[1] : typeof ev?.url === "string" ? ev.url : ""
      const sourceUrl =
        typeof guest.getURL === "function" && guest.getURL() ? guest.getURL() : meta.frameUrl
      this.handleNavigationAttempt({
        appId,
        sourceFrameUrl: sourceUrl,
        targetUrl,
        guestOsPid: resolveGuestOsPid(),
        frameProcessId: resolveFramePid(),
        hostProcessId: resolveHostPid(),
        hostOsPid: resolveHostOsPid(),
        preventDefault:
          typeof ev?.preventDefault === "function" ? () => ev.preventDefault!() : undefined,
        forceCrash,
        notifyHost
      })
    }

    const onWillFrameNavigate = (...args: Array<unknown>) => {
      const details = args[0] as {
        preventDefault?: () => void
        url?: string
        frame?: WatchdogFrameLike | null
      } | undefined
      const targetUrl =
        typeof details?.url === "string"
          ? details.url
          : typeof args[1] === "string"
            ? args[1]
            : ""
      const sourceUrl = details?.frame?.url ?? meta.frameUrl
      this.handleNavigationAttempt({
        appId,
        sourceFrameUrl: sourceUrl,
        targetUrl,
        guestOsPid: details?.frame?.osProcessId ?? resolveGuestOsPid(),
        frameProcessId: details?.frame?.processId ?? resolveFramePid(),
        hostProcessId: resolveHostPid(),
        hostOsPid: resolveHostOsPid(),
        preventDefault:
          typeof details?.preventDefault === "function"
            ? () => details.preventDefault!()
            : undefined,
        forceCrash,
        notifyHost
      })
    }

    const onFocus = () => {
      this.recordGuestFocusEvent({
        appId,
        frameUrl: meta.frameUrl,
        kind: "focus",
        guestOsPid: resolveGuestOsPid(),
        frameProcessId: resolveFramePid(),
        hostProcessId: resolveHostPid(),
        hostOsPid: resolveHostOsPid(),
        restoreHostFocus: () => {
          if (meta.hostWindow && !meta.hostWindow.isDestroyed()) {
            meta.hostWindow.focus?.()
          }
        },
        forceCrash,
        notifyHost
      })
    }

    const onBlur = () => {
      this.recordGuestFocusEvent({
        appId,
        frameUrl: meta.frameUrl,
        kind: "blur",
        guestOsPid: resolveGuestOsPid(),
        frameProcessId: resolveFramePid(),
        hostProcessId: resolveHostPid(),
        hostOsPid: resolveHostOsPid(),
        restoreHostFocus: () => {
          if (meta.hostWindow && !meta.hostWindow.isDestroyed()) {
            meta.hostWindow.focus?.()
          }
        },
        forceCrash,
        notifyHost
      })
    }

    const onUnresponsive = () => {
      this.handleRendererUnresponsive({
        appId,
        frameUrl: meta.frameUrl,
        guestOsPid: resolveGuestOsPid(),
        frameProcessId: resolveFramePid(),
        hostProcessId: resolveHostPid(),
        hostOsPid: resolveHostOsPid(),
        forceCrash,
        notifyHost
      })
    }

    const onGuestInputEvent = (...args: Array<unknown>) => {
      const ev = (args[1] ?? args[0]) as { type?: string } | undefined
      if (ev?.type === "mouseDown" || ev?.type === "gestureTap") {
        this.grantSubframeGesture(appId, this.now())
        return
      }
      if (ev?.type === "keyDown") {
        this.recordGuestKeystrokeEvent({
          appId,
          frameUrl: meta.frameUrl,
          guestOsPid: resolveGuestOsPid(),
          frameProcessId: resolveFramePid(),
          hostProcessId: resolveHostPid(),
          hostOsPid: resolveHostOsPid(),
          restoreHostFocus: () => {
            if (meta.hostWindow && !meta.hostWindow.isDestroyed()) {
              meta.hostWindow.focus?.()
            }
          },
          forceCrash,
          notifyHost
        })
      }
    }

    guest.on("will-navigate", onWillNavigate)
    guest.on("will-frame-navigate", onWillFrameNavigate)
    guest.on("focus", onFocus)
    guest.on("blur", onBlur)
    guest.on("input-event", onGuestInputEvent)
    guest.on("unresponsive", onUnresponsive)

    return () => {
      guest.removeListener?.("will-navigate", onWillNavigate)
      guest.removeListener?.("will-frame-navigate", onWillFrameNavigate)
      guest.removeListener?.("focus", onFocus)
      guest.removeListener?.("blur", onBlur)
      guest.removeListener?.("input-event", onGuestInputEvent)
      guest.removeListener?.("unresponsive", onUnresponsive)
    }
  }

  /**
   * Attaches live child-frame `will-frame-navigate`, subframe focus-theft burst (`> 3` / `500ms`),
   * `unresponsive`, and `render-process-gone` guards onto a host `BrowserWindow`, emitting
   * `OA_IPC.MCP_APP_TERMINATED` to `win.webContents` without disturbing the host window.
   */
  attachToHostWindow(win: BrowserWindow | WatchdogHostWindowLike): () => void {
    const wc = win.webContents as WatchdogHostWindowLike["webContents"]
    const emitter = wc as {
      readonly on?: (event: string, listener: (...args: Array<unknown>) => void) => unknown
      readonly removeListener?: (
        event: string,
        listener: (...args: Array<unknown>) => void
      ) => unknown
    }
    if (typeof emitter.on !== "function") {
      return () => undefined
    }

    const trackedSubframes = new Map<
      string,
      {
        readonly frameUrl: string
        readonly processId: number | null
        readonly osProcessId: number | null
      }
    >()
    let handledKeyDownInBeforeInput = false

    const resolveHostProcessId = (): number | null => {
      const mfPid = wc.mainFrame?.processId
      if (isPositiveRendererProcessId(mfPid)) return mfPid
      const wcPid = typeof wc.getProcessId === "function" ? wc.getProcessId() : null
      return isPositiveRendererProcessId(wcPid) ? wcPid : null
    }

    const resolveHostOsPid = (): number | null => {
      const mfOsPid = wc.mainFrame?.osProcessId
      if (isPositiveSafeOsPid(mfOsPid)) return mfOsPid
      const wcOsPid = typeof wc.getOSProcessId === "function" ? wc.getOSProcessId() : null
      return isPositiveSafeOsPid(wcOsPid) ? wcOsPid : null
    }

    const rememberSubframe = (frame: WatchdogFrameLike | null | undefined): void => {
      if (!frame || frame === wc.mainFrame) return
      const url = frame.url?.trim() ?? ""
      if (!isMcpAppSourceUrl(url)) return
      trackedSubframes.set(deriveAppIdFromUrl(url, url), {
        frameUrl: url,
        processId: typeof frame.processId === "number" ? frame.processId : null,
        osProcessId: typeof frame.osProcessId === "number" ? frame.osProcessId : null
      })
    }

    const syncSubtreeFrames = (): ReadonlyArray<WatchdogFrameLike> => {
      const active = resolveMcpSubframesInWindow(wc.mainFrame)
      for (const f of active) {
        rememberSubframe(f)
      }
      return active
    }

    const notifyHost = (record: McpAppTerminationRecord) => {
      if (win.isDestroyed()) return
      if (!isRendererUrl(wc.getURL())) return
      wc.send(OA_IPC.MCP_APP_TERMINATED, record)
    }

    const recordSubframeKeyDown = (explicitFrame?: WatchdogFrameLike | null): boolean => {
      syncSubtreeFrames()
      const candidate = explicitFrame ?? wc.focusedFrame ?? null
      if (!candidate || candidate === wc.mainFrame) return false
      const frameUrl = candidate.url?.trim() ?? ""
      if (!isMcpAppSourceUrl(frameUrl)) return false
      rememberSubframe(candidate)
      const appId = deriveAppIdFromUrl(frameUrl)
      const nowMs = this.now()
      const userInitiated =
        this.pointerActivatedApps.has(normalizeWatchdogAppId(appId)) ||
        this.hasRecentUserGesture(appId, nowMs)
      this.recordGuestKeystrokeEvent({
        appId,
        frameUrl,
        userInitiated,
        guestOsPid: candidate.osProcessId ?? null,
        frameProcessId: candidate.processId ?? null,
        hostProcessId: resolveHostProcessId(),
        hostOsPid: resolveHostOsPid(),
        restoreHostFocus: () => {
          if (!win.isDestroyed()) {
            win.focus?.()
          }
        },
        notifyHost
      })
      return true
    }

    const onBeforeInputEvent = (...args: Array<unknown>) => {
      // Never mark user gestures on keyboard events (`before-input-event` / `rawKeyDown`),
      // preventing host-window typing from disarming the subframe focus-theft detector.
      const input = (args[1] ?? args[0]) as
        | { type?: string; frame?: WatchdogFrameLike | null }
        | undefined
      if (input?.type === "keyDown") {
        if (recordSubframeKeyDown(input.frame)) {
          handledKeyDownInBeforeInput = true
          queueMicrotask(() => {
            handledKeyDownInBeforeInput = false
          })
        }
      }
    }

    const onInputEvent = (...args: Array<unknown>) => {
      const ev = (args[1] ?? args[0]) as
        | {
            type?: string
            frame?: WatchdogFrameLike | null
            targetFrame?: WatchdogFrameLike | null
            frameUrl?: string
          }
        | undefined
      if (ev?.type === "rawKeyDown" || ev?.type === "keyUp") {
        handledKeyDownInBeforeInput = false
        return
      }
      if (ev?.type === "mouseDown" || ev?.type === "gestureTap") {
        const targetFrame = ev.frame ?? ev.targetFrame ?? null
        if (targetFrame === wc.mainFrame) {
          for (const id of trackedSubframes.keys()) {
            this.revokeSubframeGesture(id)
          }
          return
        }
        const targetUrl = (targetFrame?.url ?? ev.frameUrl ?? "").trim()
        if (targetUrl && isMcpAppSourceUrl(targetUrl)) {
          if (targetFrame) rememberSubframe(targetFrame)
          this.grantSubframeGesture(targetUrl, this.now())
        }
        return
      }
      if (ev?.type === "keyDown") {
        if (handledKeyDownInBeforeInput) {
          handledKeyDownInBeforeInput = false
          return
        }
        recordSubframeKeyDown(ev.frame ?? ev.targetFrame)
      }
    }

    const onFrameCreatedOrNavigated = (...args: Array<unknown>) => {
      const details = args[0] as { frame?: WatchdogFrameLike | null } | undefined
      rememberSubframe(details?.frame)
      syncSubtreeFrames()
    }

    const onWillFrameNavigate = (...args: Array<unknown>) => {
      const details = args[0] as {
        preventDefault?: () => void
        url?: string
        isMainFrame?: boolean
        frame?: WatchdogFrameLike | null
      } | undefined
      if (!details || details.isMainFrame === true) return
      const frame = details.frame
      const sourceUrl = frame?.url ?? ""
      if (!isMcpAppSourceUrl(sourceUrl)) return
      rememberSubframe(frame)

      const targetUrl = typeof details.url === "string" ? details.url : ""
      this.handleNavigationAttempt({
        sourceFrameUrl: sourceUrl,
        targetUrl,
        guestOsPid: frame?.osProcessId ?? null,
        frameProcessId: frame?.processId ?? null,
        hostProcessId: resolveHostProcessId(),
        hostOsPid: resolveHostOsPid(),
        preventDefault:
          typeof details.preventDefault === "function"
            ? () => details.preventDefault!()
            : undefined,
        notifyHost
      })
    }

    const handleSubframeFocusTransition = (
      kind: "focus" | "blur",
      explicitFrame?: WatchdogFrameLike | null
    ) => {
      syncSubtreeFrames()
      const candidate = explicitFrame ?? wc.focusedFrame ?? null
      if (!candidate || candidate === wc.mainFrame) {
        if (candidate === wc.mainFrame) {
          for (const id of trackedSubframes.keys()) {
            this.revokeSubframeGesture(id)
          }
        }
        return
      }
      const frameUrl = candidate.url?.trim() ?? ""
      if (!isMcpAppSourceUrl(frameUrl)) return
      rememberSubframe(candidate)

      const appId = deriveAppIdFromUrl(frameUrl)
      const nowMs = this.now()
      const userInitiated = this.hasRecentUserGesture(appId, nowMs)
      if (!userInitiated) {
        this.revokeSubframeGesture(appId)
      }

      this.recordGuestFocusEvent({
        appId,
        frameUrl,
        kind,
        userInitiated,
        guestOsPid: candidate.osProcessId ?? null,
        frameProcessId: candidate.processId ?? null,
        hostProcessId: resolveHostProcessId(),
        hostOsPid: resolveHostOsPid(),
        restoreHostFocus: () => {
          if (!win.isDestroyed()) {
            win.focus?.()
          }
        },
        notifyHost
      })
    }

    const extractEventFrame = (args: ReadonlyArray<unknown>): WatchdogFrameLike | null => {
      const a0 = args[0] as { frame?: WatchdogFrameLike | null; url?: string } | undefined
      const a1 = args[1] as WatchdogFrameLike | undefined
      if (a0?.frame) return a0.frame
      if (a1 && typeof a1 === "object" && "url" in a1) return a1
      if (a0 && typeof a0 === "object" && typeof a0.url === "string") {
        return a0 as WatchdogFrameLike
      }
      return null
    }

    const onFocusedFrameChanged = (...args: Array<unknown>) => {
      handleSubframeFocusTransition("focus", extractEventFrame(args))
    }

    const onWebContentsFocus = (...args: Array<unknown>) => {
      handleSubframeFocusTransition("focus", extractEventFrame(args))
    }

    const onWebContentsBlur = (...args: Array<unknown>) => {
      handleSubframeFocusTransition("blur", extractEventFrame(args))
    }

    const onUnresponsive = () => {
      const hostProcessId = resolveHostProcessId()
      const hostOsPid = resolveHostOsPid()
      const activeSubframes = syncSubtreeFrames()
      for (const frame of activeSubframes) {
        const frameUrl = frame.url?.trim() ?? ""
        if (!frameUrl || this.isAppTerminated(deriveAppIdFromUrl(frameUrl))) continue
        this.handleRendererUnresponsive({
          frameUrl,
          guestOsPid: frame.osProcessId ?? null,
          frameProcessId: frame.processId ?? null,
          hostProcessId,
          hostOsPid,
          notifyHost
        })
      }
    }

    const onRenderProcessGone = (...args: Array<unknown>) => {
      const details = (args[1] ?? args[0]) as {
        reason?: string
        exitCode?: number
        processId?: number
        osProcessId?: number
        frame?: WatchdogFrameLike | null
      } | undefined
      if (details?.reason === "clean-exit") return

      const hostProcessId = resolveHostProcessId()
      const hostOsPid = resolveHostOsPid()
      syncSubtreeFrames()

      if (details?.frame && isMcpAppSourceUrl(details.frame.url)) {
        const url = details.frame.url!.trim()
        if (!this.isAppTerminated(deriveAppIdFromUrl(url))) {
          this.handleRendererGone({
            frameUrl: url,
            guestOsPid: details.frame.osProcessId ?? details.osProcessId ?? null,
            frameProcessId: details.frame.processId ?? details.processId ?? null,
            hostProcessId,
            hostOsPid,
            notifyHost
          })
        }
        return
      }

      const activeUrls = new Set(
        resolveMcpSubframesInWindow(wc.mainFrame)
          .map((f) => f.url?.trim() ?? "")
          .filter(Boolean)
      )

      for (const [appId, tracked] of trackedSubframes.entries()) {
        if (this.isAppTerminated(appId)) continue
        const matchesPid =
          (typeof details?.processId === "number" &&
            tracked.processId === details.processId &&
            tracked.processId !== hostProcessId) ||
          (typeof details?.osProcessId === "number" &&
            tracked.osProcessId === details.osProcessId &&
            tracked.osProcessId !== hostOsPid)
        const disappearedFromSubtree =
          !activeUrls.has(tracked.frameUrl) &&
          details?.processId === undefined &&
          details?.osProcessId === undefined
        if (matchesPid || disappearedFromSubtree) {
          this.handleRendererGone({
            appId,
            frameUrl: tracked.frameUrl,
            guestOsPid: tracked.osProcessId,
            frameProcessId: tracked.processId,
            hostProcessId,
            hostOsPid,
            notifyHost
          })
        }
      }
    }

    emitter.on("before-input-event", onBeforeInputEvent)
    emitter.on("input-event", onInputEvent)
    emitter.on("frame-created", onFrameCreatedOrNavigated)
    emitter.on("did-frame-navigate", onFrameCreatedOrNavigated)
    emitter.on("will-frame-navigate", onWillFrameNavigate)
    emitter.on("focused-frame-changed", onFocusedFrameChanged)
    emitter.on("focus", onWebContentsFocus)
    emitter.on("blur", onWebContentsBlur)
    emitter.on("unresponsive", onUnresponsive)
    emitter.on("render-process-gone", onRenderProcessGone)

    return () => {
      emitter.removeListener?.("before-input-event", onBeforeInputEvent)
      emitter.removeListener?.("input-event", onInputEvent)
      emitter.removeListener?.("frame-created", onFrameCreatedOrNavigated)
      emitter.removeListener?.("did-frame-navigate", onFrameCreatedOrNavigated)
      emitter.removeListener?.("will-frame-navigate", onWillFrameNavigate)
      emitter.removeListener?.("focused-frame-changed", onFocusedFrameChanged)
      emitter.removeListener?.("focus", onWebContentsFocus)
      emitter.removeListener?.("blur", onWebContentsBlur)
      emitter.removeListener?.("unresponsive", onUnresponsive)
      emitter.removeListener?.("render-process-gone", onRenderProcessGone)
      trackedSubframes.clear()
    }
  }
}

let sharedDesktopMcpAppWatchdog: DesktopMcpAppWatchdog | null = null

export const getSharedDesktopMcpAppWatchdog = (): DesktopMcpAppWatchdog => {
  if (!sharedDesktopMcpAppWatchdog) {
    sharedDesktopMcpAppWatchdog = new DesktopMcpAppWatchdog()
  }
  return sharedDesktopMcpAppWatchdog
}

export const resetSharedDesktopMcpAppWatchdogForTests = (): void => {
  sharedDesktopMcpAppWatchdog?.reset()
  sharedDesktopMcpAppWatchdog = null
}
