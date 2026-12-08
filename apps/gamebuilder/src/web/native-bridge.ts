/**
 * Unified cross-platform host shell bridge for OpenAgents GameBuilder.
 *
 * Exposes `OpenAgentsGameBuilderHostBridge` on `window.__OPENAGENTS_GAMEBUILDER_HOST__`
 * across Web, Desktop (Electron), iOS (WKWebView), and Android (WebView), pinned to
 * `CURRENT_PROTOCOL_VERSION` from `@openagentsinc/worlds`.
 */

import { CURRENT_PROTOCOL_VERSION } from "@openagentsinc/worlds"

export type GameBuilderHostPlatform = "web" | "desktop" | "ios" | "android"

export interface GameBuilderShareInvitePayload {
  readonly title: string
  readonly text: string
  readonly url: string
}

export interface GameBuilderShareInviteResult {
  readonly ok: boolean
  readonly method: "native" | "web-share" | "clipboard" | "none"
  readonly cancelled?: boolean | undefined
  readonly error?: string | undefined
}

export interface GameBuilderExportZipResult {
  readonly ok: boolean
  readonly method: "native" | "browser-download" | "none"
  readonly filePath?: string | undefined
  readonly cancelled?: boolean | undefined
  readonly error?: string | undefined
}

export interface GameBuilderImportZipResult {
  readonly filename: string
  readonly bytes: Uint8Array
}

export interface GameBuilderNativeStorageBridge {
  readonly readWorld: (worldId: string) => Promise<string | null>
  readonly writeWorld: (worldId: string, json: string) => Promise<void>
  readonly listWorldIds: () => Promise<ReadonlyArray<string>>
  readonly deleteWorld: (worldId: string) => Promise<boolean>
  readonly readMeta?: (key: string) => Promise<string | null>
  readonly writeMeta?: (key: string, value: string) => Promise<void>
}

export interface OpenAgentsGameBuilderHostBridge {
  readonly platform: GameBuilderHostPlatform
  readonly protocolVersion: number
  readonly shareInvite: (
    payload: GameBuilderShareInvitePayload
  ) => Promise<GameBuilderShareInviteResult>
  readonly exportWorldZip: (
    filename: string,
    bytes: Uint8Array
  ) => Promise<GameBuilderExportZipResult>
  readonly importWorldZip: () => Promise<GameBuilderImportZipResult | null>
  readonly storage: GameBuilderNativeStorageBridge
}

declare global {
  interface Window {
    __OPENAGENTS_GAMEBUILDER_HOST__?: Partial<OpenAgentsGameBuilderHostBridge> | undefined
  }
}

export interface HostBridgeEnvironment {
  readonly hostWindow?: {
    readonly __OPENAGENTS_GAMEBUILDER_HOST__?:
      | Partial<OpenAgentsGameBuilderHostBridge>
      | undefined
  }
  readonly nav?: {
    readonly share?: (data: { title?: string; text?: string; url?: string }) => Promise<void>
    readonly clipboard?: { writeText?: (text: string) => Promise<void> }
  }
  readonly doc?: Pick<Document, "createElement" | "body">
  readonly urlApi?: Pick<typeof URL, "createObjectURL" | "revokeObjectURL">
}

const VALID_PLATFORMS = new Set<GameBuilderHostPlatform>(["web", "desktop", "ios", "android"])

export const isValidHostPlatform = (value: unknown): value is GameBuilderHostPlatform =>
  typeof value === "string" && VALID_PLATFORMS.has(value as GameBuilderHostPlatform)

export const getRawNativeHostBridge = (
  env?: HostBridgeEnvironment
): Partial<OpenAgentsGameBuilderHostBridge> | null => {
  const win =
    env?.hostWindow ??
    (typeof window !== "undefined"
      ? (window as unknown as {
          __OPENAGENTS_GAMEBUILDER_HOST__?: Partial<OpenAgentsGameBuilderHostBridge> | undefined
        })
      : undefined)
  const raw = win?.__OPENAGENTS_GAMEBUILDER_HOST__
  if (!raw || typeof raw !== "object") return null
  return raw
}

export const detectGameBuilderHostPlatform = (
  env?: HostBridgeEnvironment
): GameBuilderHostPlatform => {
  const raw = getRawNativeHostBridge(env)
  if (raw && isValidHostPlatform(raw.platform)) {
    return raw.platform
  }
  return "web"
}

export const getHostProtocolVersion = (env?: HostBridgeEnvironment): number => {
  const raw = getRawNativeHostBridge(env)
  if (raw && typeof raw.protocolVersion === "number" && Number.isInteger(raw.protocolVersion)) {
    return raw.protocolVersion
  }
  return CURRENT_PROTOCOL_VERSION
}

export const isHostProtocolCompatible = (env?: HostBridgeEnvironment): boolean =>
  getHostProtocolVersion(env) === CURRENT_PROTOCOL_VERSION

export const hasNativeHostStorage = (
  env?: HostBridgeEnvironment
): env is HostBridgeEnvironment => {
  const raw = getRawNativeHostBridge(env)
  const storage = raw?.storage
  return Boolean(
    storage &&
      typeof storage.readWorld === "function" &&
      typeof storage.writeWorld === "function" &&
      typeof storage.listWorldIds === "function" &&
      typeof storage.deleteWorld === "function"
  )
}

export const getNativeHostStorage = (
  env?: HostBridgeEnvironment
): GameBuilderNativeStorageBridge | null => {
  const raw = getRawNativeHostBridge(env)
  const storage = raw?.storage
  if (
    storage &&
    typeof storage.readWorld === "function" &&
    typeof storage.writeWorld === "function" &&
    typeof storage.listWorldIds === "function" &&
    typeof storage.deleteWorld === "function"
  ) {
    return storage
  }
  return null
}

/**
 * Shares a world invite link using the active host shell bridge (`desktop` / `ios` / `android`)
 * when available, falling back cleanly to `navigator.share` -> clipboard copy.
 */
export const shareInviteViaHost = async (
  payload: GameBuilderShareInvitePayload,
  env?: HostBridgeEnvironment
): Promise<GameBuilderShareInviteResult> => {
  const raw = getRawNativeHostBridge(env)
  if (raw && typeof raw.shareInvite === "function") {
    try {
      const res = await raw.shareInvite(payload)
      if (res && typeof res.ok === "boolean") {
        return res
      }
      return { ok: true, method: "native" }
    } catch (err) {
      return {
        ok: false,
        method: "native",
        error: err instanceof Error ? err.message : String(err)
      }
    }
  }

  const nav = env?.nav ?? (typeof navigator !== "undefined" ? navigator : undefined)
  if (nav && typeof nav.share === "function") {
    try {
      await nav.share({
        title: payload.title,
        text: payload.text,
        url: payload.url
      })
      return { ok: true, method: "web-share" }
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        return { ok: false, method: "web-share", cancelled: true }
      }
      // Fall through to clipboard copy when Web Share fails or is unsupported in context
    }
  }

  const shareTarget = payload.url || payload.text
  if (nav?.clipboard && typeof nav.clipboard.writeText === "function" && shareTarget) {
    try {
      await nav.clipboard.writeText(shareTarget)
      return { ok: true, method: "clipboard" }
    } catch (err) {
      return {
        ok: false,
        method: "clipboard",
        error: err instanceof Error ? err.message : String(err)
      }
    }
  }

  return { ok: false, method: "none" }
}

/**
 * Exports a `.e3dworld.zip` byte archive via the active native shell dialog/share sheet when
 * present, falling back cleanly to a browser Blob download.
 */
export const exportWorldZipViaHost = async (
  filename: string,
  bytes: Uint8Array,
  env?: HostBridgeEnvironment
): Promise<GameBuilderExportZipResult> => {
  const safeFilename = filename.endsWith(".e3dworld.zip")
    ? filename
    : `${filename.replace(/\.zip$/i, "")}.e3dworld.zip`

  const raw = getRawNativeHostBridge(env)
  if (raw && typeof raw.exportWorldZip === "function") {
    try {
      const res = await raw.exportWorldZip(safeFilename, bytes)
      if (res && typeof res.ok === "boolean") {
        return res
      }
      return { ok: true, method: "native" }
    } catch (err) {
      return {
        ok: false,
        method: "native",
        error: err instanceof Error ? err.message : String(err)
      }
    }
  }

  const doc = env?.doc ?? (typeof document !== "undefined" ? document : undefined)
  const urlApi = env?.urlApi ?? (typeof URL !== "undefined" ? URL : undefined)
  if (!doc || !urlApi || typeof urlApi.createObjectURL !== "function") {
    return { ok: false, method: "none", error: "Browser download unavailable" }
  }

  const blob = new Blob(
    [bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer],
    { type: "application/zip" }
  )
  const blobUrl = urlApi.createObjectURL(blob)
  const anchor = doc.createElement("a")
  anchor.href = blobUrl
  anchor.download = safeFilename
  doc.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => urlApi.revokeObjectURL(blobUrl), 4000)
  return { ok: true, method: "browser-download" }
}

/**
 * Prompts to import a `.e3dworld.zip` archive using the native OS file picker when exposed by the
 * host shell bridge. Returns `null` when no native importer is installed or the user cancels.
 */
export const importWorldZipViaHost = async (
  env?: HostBridgeEnvironment
): Promise<GameBuilderImportZipResult | null> => {
  const raw = getRawNativeHostBridge(env)
  if (raw && typeof raw.importWorldZip === "function") {
    const result = await raw.importWorldZip()
    if (!result) return null
    const bytes =
      result.bytes instanceof Uint8Array
        ? result.bytes
        : new Uint8Array(result.bytes as ArrayLike<number>)
    return {
      filename: result.filename || "world.e3dworld.zip",
      bytes
    }
  }
  return null
}

/**
 * Returns a complete `OpenAgentsGameBuilderHostBridge` facade backed by the active host shell
 * (`desktop` / `ios` / `android`) with transparent Web fallbacks for any omitted capability.
 */
export const resolveGameBuilderHostBridge = (
  env?: HostBridgeEnvironment
): OpenAgentsGameBuilderHostBridge => {
  const platform = detectGameBuilderHostPlatform(env)
  const protocolVersion = getHostProtocolVersion(env)
  const nativeStorage = getNativeHostStorage(env)

  const fallbackMemory = new Map<string, string>()
  const fallbackMeta = new Map<string, string>()

  const storage: GameBuilderNativeStorageBridge = nativeStorage ?? {
    readWorld: async (worldId) => fallbackMemory.get(worldId) ?? null,
    writeWorld: async (worldId, json) => {
      fallbackMemory.set(worldId, json)
    },
    listWorldIds: async () => Array.from(fallbackMemory.keys()),
    deleteWorld: async (worldId) => fallbackMemory.delete(worldId),
    readMeta: async (key) => fallbackMeta.get(key) ?? null,
    writeMeta: async (key, value) => {
      fallbackMeta.set(key, value)
    }
  }

  return {
    platform,
    protocolVersion,
    shareInvite: (payload) => shareInviteViaHost(payload, env),
    exportWorldZip: (filename, bytes) => exportWorldZipViaHost(filename, bytes, env),
    importWorldZip: () => importWorldZipViaHost(env),
    storage
  }
}
