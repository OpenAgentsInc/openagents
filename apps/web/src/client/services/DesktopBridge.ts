import { Data, Effect, Queue, Stream } from "effect"
import type { DesktopHostState, DesktopOS } from "@openagentsinc/shared/desktop-bridge.ts"
import type { OpenAgentsDesktopBridge } from "@openagentsinc/shared/desktop-host-bridge.ts"

export interface SyncTokenResponse {
  readonly token: string
  readonly expiresAtMs: number
  readonly issuer: string
  readonly audience: string
  readonly accountId: string
  readonly sid: string
  readonly convexUrl: string | null
}

export interface DesktopBridgeEvent {
  readonly topic: string
  readonly seq: number
  readonly payload: unknown
}

export interface DesktopBridgeInitMeta {
  readonly os: DesktopOS
  readonly appVersion: string
  readonly fullscreen?: boolean | undefined
  readonly apiOrigin?: string | undefined
  readonly convexUrl?: string | undefined
  readonly httpProxySupported?: boolean | undefined
}

export interface DesktopBridgeAdapter {
  readonly invoke: (method: string, params?: unknown) => Promise<unknown>
  readonly subscribe: (listener: (event: DesktopBridgeEvent) => void) => () => void
  readonly initMeta?: DesktopBridgeInitMeta | undefined
}

export type DesktopSyncTokenResult =
  | { readonly kind: "token"; readonly token: SyncTokenResponse }
  | { readonly kind: "signed_out" }
  | { readonly kind: "fallback" }

interface LegacyElectronBridge {
  readonly platform?: string | undefined
  readonly invokeIde?: <T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>
  ) => Promise<T>
  readonly onIdeEvent?: (listener: (event: unknown) => void) => () => void
  readonly onShortcut?: (listener: (action: string) => void) => () => void
}

interface DesktopWindowGlobals {
  readonly OpenAgentsDesktop?: OpenAgentsDesktopBridge | undefined
  readonly electron?: LegacyElectronBridge | undefined
  readonly __OA_DESKTOP_INIT__?: DesktopBridgeInitMeta | undefined
}

let testAdapter: DesktopBridgeAdapter | null = null
let nextEventSeq = 0

const getGlobals = (): DesktopWindowGlobals | null => {
  if (typeof window === "undefined") return null
  return window as unknown as DesktopWindowGlobals
}

const normalizeElectronOs = (raw: string | undefined): DesktopOS => {
  if (raw === "windows" || raw === "win32") return "windows"
  if (raw === "linux") return "linux"
  return "macos"
}

const readElectronBridge = (): OpenAgentsDesktopBridge | null =>
  getGlobals()?.OpenAgentsDesktop ?? null

const readIdeInvoker = ():
  | (<T = Record<string, unknown>>(method: string, params?: Record<string, unknown>) => Promise<T>)
  | null => {
  const g = getGlobals()
  if (!g) return null
  if (typeof g.OpenAgentsDesktop?.ide?.invoke === "function") {
    return g.OpenAgentsDesktop.ide.invoke
  }
  if (typeof g.electron?.invokeIde === "function") {
    return g.electron.invokeIde
  }
  return null
}

export const setDesktopBridgeTestAdapter = (adapter: DesktopBridgeAdapter | null): void => {
  testAdapter = adapter
}

export const isDesktopHost = (): boolean => {
  if (testAdapter !== null) return true
  const g = getGlobals()
  if (!g) return false
  return Boolean(g.OpenAgentsDesktop || g.electron || g.__OA_DESKTOP_INIT__)
}

export const getInitialDesktopMeta = (): DesktopBridgeInitMeta | null => {
  if (testAdapter !== null) {
    return (
      testAdapter.initMeta ?? {
        os: "macos",
        appVersion: "1.0.0-test",
        fullscreen: false
      }
    )
  }
  const g = getGlobals()
  if (!g) return null
  if (g.OpenAgentsDesktop?.initialState) {
    const state = g.OpenAgentsDesktop.initialState
    const fullscreen =
      typeof document !== "undefined" &&
      document.documentElement?.getAttribute("data-desktop-fullscreen") === "true"
    const apiOrigin =
      typeof state.origin === "string" && /^https?:\/\//i.test(state.origin)
        ? state.origin
        : undefined
    return {
      os: state.os,
      appVersion: state.appVersionLabel || state.version,
      fullscreen,
      ...(apiOrigin !== undefined ? { apiOrigin } : {})
    }
  }
  if (g.__OA_DESKTOP_INIT__) {
    return g.__OA_DESKTOP_INIT__
  }
  if (g.electron) {
    return {
      os: normalizeElectronOs(g.electron.platform),
      appVersion: "1.0.0",
      fullscreen: false
    }
  }
  return null
}

const buildElectronHostState = async (
  bridge: OpenAgentsDesktopBridge | null,
  invokeIde: ReturnType<typeof readIdeInvoker>
): Promise<DesktopHostState> => {
  const meta = getInitialDesktopMeta()
  const initState = bridge?.initialState
  let ideState: Record<string, unknown> | null = null
  if (invokeIde) {
    ideState = await invokeIde<Record<string, unknown>>("ideGetState", {}).catch(() => null)
  }
  const folder =
    (typeof ideState?.["cwd"] === "string" && ideState["cwd"]) || initState?.cwd || ""
  const folderParts = folder.split(/[\\/]/).filter(Boolean)
  const folderLabel = folderParts[folderParts.length - 1] ?? "workspace"
  const git = (ideState?.["git"] ?? null) as Record<string, unknown> | null
  const gitBranch = typeof git?.["branch"] === "string" ? git["branch"] : ""
  const gitFiles = Array.isArray(git?.["files"]) ? git["files"] : []
  const prefs = (ideState?.["prefs"] ?? ideState ?? null) as Record<string, unknown> | null
  const defaultModel =
    (typeof prefs?.["selectedModel"] === "string" && prefs["selectedModel"]) ||
    "google/gemini-4-neon"
  const rawModels = Array.isArray(ideState?.["models"]) ? ideState["models"] : []
  const models = rawModels
    .filter((m): m is Record<string, unknown> => typeof m === "object" && m !== null)
    .filter((m) => typeof m["id"] === "string" && m["id"].length > 0)
    .map((m) => ({
      id: String(m["id"]),
      label: typeof m["name"] === "string" && m["name"] ? m["name"] : String(m["id"]),
      provider: m["local"] === true ? "Psionic" : "OpenAgents"
    }))

  return {
    os: meta?.os ?? "macos",
    appVersion: meta?.appVersion ?? "1.0.0",
    fullscreen: meta?.fullscreen ?? false,
    folder,
    folderLabel,
    gitBranch,
    gitDirty: gitFiles.length > 0,
    worktreeEnabled: true,
    defaultModel,
    runningCount: 0,
    models,
    capabilities: {
      psionicLocalModels: bridge?.capabilities.localPsionic ?? true,
      localCodingAgents: bridge?.capabilities.localAgent ?? true,
      localFilesystem: bridge?.capabilities.localIde ?? true,
      gitWorktreesAndDiff: bridge?.capabilities.localIde ?? true,
      nativeWindowChrome: true,
      nativeUpdater: bridge?.capabilities.autoUpdater ?? true,
      cloudSync: true
    }
  }
}

const withTimeout = <T>(promise: Promise<T>, method: string, timeoutMs: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`DesktopBridge timeout calling ${method}`))
    }, timeoutMs)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (err) => {
        clearTimeout(timer)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    )
  })

const invokeElectronAgentRpc = (
  bridge: OpenAgentsDesktopBridge,
  method: string,
  params: Record<string, unknown>,
  timeoutMs: number
): Promise<unknown> =>
  new Promise((resolve, reject) => {
    const id = `drpc_${Date.now()}_${++nextEventSeq}`
    let unsub: (() => void) | null = null
    const timer = setTimeout(() => {
      unsub?.()
      reject(new Error(`DesktopBridge timeout calling ${method}`))
    }, timeoutMs)
    unsub = bridge.agent.onRpc((payload) => {
      if (payload.id !== id) return
      clearTimeout(timer)
      unsub?.()
      resolve(payload.result)
    })
    bridge.agent.postMessage({ id, method, ...params })
  })

export const invokeDesktopRpc = <T = unknown>(
  method: string,
  params: Record<string, unknown> = {},
  timeoutMs = 30_000
): Promise<T> => {
  if (testAdapter !== null) {
    return testAdapter.invoke(method, params) as Promise<T>
  }
  const bridge = readElectronBridge()
  const invokeIde = readIdeInvoker()
  if (!bridge && !invokeIde) {
    return Promise.reject(new Error(`DesktopBridge unavailable for ${method}`))
  }

  if (method === "app.getState") {
    return withTimeout(
      buildElectronHostState(bridge, invokeIde) as Promise<T>,
      method,
      timeoutMs
    )
  }

  if (method === "shell.openExternal") {
    const rawUrl = typeof params["url"] === "string" ? params["url"].trim() : ""
    if (typeof window !== "undefined" && /^https?:\/\//i.test(rawUrl)) {
      window.open(rawUrl, "_blank", "noopener,noreferrer")
      return Promise.resolve({ ok: true } as T)
    }
    return Promise.reject(new Error(`Invalid external URL for ${method}`))
  }

  if (method === "window.action" && bridge) {
    const action = typeof params["action"] === "string" ? params["action"] : ""
    if (action === "double-click-titlebar") {
      bridge.window.titlebarDoubleClick()
      return Promise.resolve({ ok: true } as T)
    }
    if (action === "check-updates" && invokeIde) {
      return withTimeout(invokeIde<T>("ideCheckUpdate", {}), method, timeoutMs)
    }
    return Promise.resolve({ ok: true } as T)
  }

  if (method === "workspace.pickFolder" && invokeIde) {
    return withTimeout(
      invokeIde<Record<string, unknown>>("idePickDirectory", {}).then((res) => {
        const cwd = typeof res?.["cwd"] === "string" ? res["cwd"] : ""
        if (!cwd) return { cancelled: true } as T
        return {
          cancelled: false,
          folder: cwd,
          branch: typeof res?.["branch"] === "string" ? res["branch"] : ""
        } as T
      }),
      method,
      timeoutMs
    )
  }

  if (method === "account.getSyncToken" && bridge) {
    return invokeElectronAgentRpc(
      bridge,
      "authSyncToken",
      { forceRefresh: Boolean(params["forceRefresh"]) },
      timeoutMs
    ) as Promise<T>
  }

  if (invokeIde) {
    return withTimeout(
      invokeIde<Record<string, unknown>>(method, params).then((res) => {
        if (res && typeof res === "object" && res["ok"] === false && typeof res["error"] === "string") {
          throw new Error(res["error"])
        }
        return res as T
      }),
      method,
      timeoutMs
    )
  }

  return Promise.reject(new Error(`DesktopBridge unsupported method: ${method}`))
}

export class DesktopBridgeError extends Data.TaggedError("DesktopBridgeError")<{
  readonly method: string
  readonly message: string
}> {
  constructor(method: string, message: string) {
    super({ method, message })
  }
}

export const invokeDesktopRpcEffect = <T = unknown>(
  method: string,
  params: Record<string, unknown> = {},
  timeoutMs = 30_000
): Effect.Effect<T, DesktopBridgeError> =>
  Effect.tryPromise({
    try: () => invokeDesktopRpc<T>(method, params, timeoutMs),
    catch: (err) =>
      err instanceof DesktopBridgeError
        ? err
        : new DesktopBridgeError(method, err instanceof Error ? err.message : String(err))
  })

export const subscribeDesktopEvents = (
  listener: (event: DesktopBridgeEvent) => void
): (() => void) => {
  if (testAdapter !== null) {
    return testAdapter.subscribe(listener)
  }
  const g = getGlobals()
  if (!g) return () => {}

  const emit = (topic: string, payload: unknown) => {
    try {
      listener({ topic, seq: ++nextEventSeq, payload })
    } catch {
      // isolate subscriber failures
    }
  }

  const cleanups: Array<() => void> = []
  const bridge = g.OpenAgentsDesktop
  if (bridge) {
    cleanups.push(
      bridge.ide.onEvent((payload) => {
        const rec =
          typeof payload === "object" && payload !== null
            ? (payload as Record<string, unknown>)
            : null
        const topic = typeof rec?.["topic"] === "string" ? rec["topic"] : "ide.event"
        emit(topic, rec?.["payload"] ?? payload)
      })
    )
    cleanups.push(
      bridge.window.onFullScreenChange((fullscreen) => {
        emit("app.stateChanged", { fullscreen })
      })
    )
    cleanups.push(
      bridge.navigation.onShortcut((action) => {
        emit("app.menuAction", { action })
      })
    )
    cleanups.push(
      bridge.navigation.onDeepLink((url) => {
        emit("desktop.deepLink", { url })
      })
    )
  } else if (g.electron) {
    if (g.electron.onIdeEvent) {
      cleanups.push(
        g.electron.onIdeEvent((payload) => {
          emit("ide.event", payload)
        })
      )
    }
    if (g.electron.onShortcut) {
      cleanups.push(
        g.electron.onShortcut((action) => {
          emit("app.menuAction", { action })
        })
      )
    }
  }

  return () => {
    for (const fn of cleanups) fn()
  }
}

export const desktopEventStream = (): Stream.Stream<DesktopBridgeEvent> =>
  Stream.callback<DesktopBridgeEvent>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() =>
        subscribeDesktopEvents((ev) => {
          Queue.offerUnsafe(queue, ev)
        })
      ),
      (unsub) => Effect.sync(() => unsub())
    )
  )

const isUnsupportedBridgeError = (err: unknown): boolean => {
  const msg = err instanceof Error ? err.message : String(err)
  return /unknown|not implemented|unsupported|unavailable/i.test(msg)
}

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/

const normalizeOptionalUrl = (raw: unknown): string | null => {
  if (typeof raw !== "string") return null
  const trimmed = raw.trim().replace(/\/+$/, "")
  return trimmed.length > 0 && /^https?:\/\//i.test(trimmed) ? trimmed : null
}

const parseDesktopSyncTokenGrantShape = (raw: unknown): SyncTokenResponse | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  const token = rec["token"]
  const expiresAtMs = rec["expiresAtMs"]
  const accountId = rec["accountId"]
  const sid = rec["sid"]
  if (
    typeof token !== "string" ||
    token.length === 0 ||
    typeof expiresAtMs !== "number" ||
    !Number.isFinite(expiresAtMs) ||
    typeof accountId !== "string" ||
    accountId.length === 0
  ) {
    return null
  }
  return {
    token,
    expiresAtMs,
    issuer: typeof rec["issuer"] === "string" ? rec["issuer"] : "",
    audience: typeof rec["audience"] === "string" ? rec["audience"] : "",
    accountId,
    sid: typeof sid === "string" ? sid : "",
    convexUrl: normalizeOptionalUrl(rec["convexUrl"])
  }
}

const parseDesktopSyncTokenGrant = (raw: unknown): SyncTokenResponse | null => {
  const grant = parseDesktopSyncTokenGrantShape(raw)
  if (grant === null || grant.expiresAtMs <= Date.now()) return null
  return grant
}

/**
 * Opens an external `http:`/`https:` URL in the host OS default browser via
 * `shell.openExternal`, falling back to `window.open` when running in Web.
 */
export const openDesktopExternalUrl = async (url: string): Promise<void> => {
  if (typeof url !== "string" || CONTROL_CHAR_RE.test(url)) return
  const clean = url.trim()
  if (clean.length === 0) return
  let parsed: URL
  try {
    parsed = new URL(clean)
  } catch {
    return
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.hostname.length === 0
  ) {
    return
  }
  const safeUrl = parsed.toString()
  if (isDesktopHost()) {
    try {
      await invokeDesktopRpc("shell.openExternal", { url: safeUrl }, 10_000)
      return
    } catch {
      // fall through to browser window.open
    }
  }
  if (typeof window !== "undefined") {
    window.open(safeUrl, "_blank", "noopener,noreferrer")
  }
}

/**
 * Fetches an authenticated Effuse sync token from the Electron Desktop host
 * (`account.getSyncToken` RPC) when supported, or returns `{ kind: "fallback" }`
 * so `EffuseLiveClientService` falls back to same-origin `HttpOnly` session cookies.
 */
export const invokeDesktopSyncToken = async (
  forceRefresh = false
): Promise<DesktopSyncTokenResult> => {
  if (!isDesktopHost()) {
    return { kind: "fallback" }
  }
  const checkExplicitSignedOut = async (): Promise<DesktopSyncTokenResult> => {
    try {
      const status = await invokeDesktopRpc<{ readonly signedIn?: unknown }>(
        "account.getStatus",
        {},
        5_000
      )
      if (status && typeof status === "object" && status.signedIn === false) {
        return { kind: "signed_out" }
      }
    } catch {
      // ignore status probe failure and let HTTP fallback decide
    }
    return { kind: "fallback" }
  }

  try {
    const res = await invokeDesktopRpc<unknown>(
      "account.getSyncToken",
      { forceRefresh },
      15_000
    )
    if (res === null) {
      return { kind: "signed_out" }
    }
    if (typeof res === "object" && !Array.isArray(res)) {
      const rec = res as Record<string, unknown>
      if (rec["signedIn"] === false) {
        return { kind: "signed_out" }
      }
      const shaped = parseDesktopSyncTokenGrantShape(rec)
      if (shaped !== null) {
        if (shaped.expiresAtMs > Date.now()) {
          return { kind: "token", token: shaped }
        }
        if (!forceRefresh) {
          const refreshed = await invokeDesktopRpc<unknown>(
            "account.getSyncToken",
            { forceRefresh: true },
            15_000
          )
          if (refreshed === null) {
            return { kind: "signed_out" }
          }
          if (typeof refreshed === "object" && !Array.isArray(refreshed)) {
            const refreshedRec = refreshed as Record<string, unknown>
            if (refreshedRec["signedIn"] === false) {
              return { kind: "signed_out" }
            }
            const freshGrant = parseDesktopSyncTokenGrant(refreshedRec)
            if (freshGrant !== null) {
              return { kind: "token", token: freshGrant }
            }
          }
        }
        return { kind: "fallback" }
      }
    }
    return await checkExplicitSignedOut()
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (/signed.?out|unauthenticated|\b401\b/i.test(msg)) {
      return { kind: "signed_out" }
    }
    if (isUnsupportedBridgeError(err)) {
      return await checkExplicitSignedOut()
    }
    return { kind: "fallback" }
  }
}
