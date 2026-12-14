// Firm reason: 6 (Electron main-process GameBuilder native shell bridge: persistent ~/.openagents/worlds storage, native zip dialogs, invite share, and BrowserWindow launcher).
import { CURRENT_PROTOCOL_VERSION } from "@openagentsinc/worlds"
import * as electronNs from "electron"
import type { BrowserWindow } from "electron"
import fs from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { GENERATED_DARKLIT_TOKENS } from "../shared/generatedDarklitTokens.ts"
import { OA_IPC } from "../shared/ipc.ts"
import { getDesktopProcessEnv } from "./desktopEnvConfig.ts"
import {
  isTrustedIpcSender,
  RENDERER_HOST,
  RENDERER_PROTOCOL,
  type IpcSenderEventLike
} from "./windows/scheme.ts"

export const GAMEBUILDER_PROTOCOL_VERSION = CURRENT_PROTOCOL_VERSION
export const GAMEBUILDER_EMBEDDED_ROUTE = `${RENDERER_PROTOCOL}://${RENDERER_HOST}/gamebuilder/index.html`

const WORLD_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const META_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const MAX_WORLD_JSON_BYTES = 16 * 1024 * 1024
const MAX_ZIP_BYTES = 64 * 1024 * 1024

export interface GameBuilderDesktopSharePayload {
  readonly title: string
  readonly text: string
  readonly url: string
}

export interface GameBuilderDesktopShareResult {
  readonly ok: boolean
  readonly method: "native" | "clipboard" | "none"
  readonly copiedUrl?: string | undefined
  readonly notified?: boolean | undefined
  readonly error?: string | undefined
}

export interface GameBuilderDesktopExportZipInput {
  readonly filename: string
  readonly bytes: Uint8Array | string
}

export interface GameBuilderDesktopExportZipResult {
  readonly ok: boolean
  readonly method: "native"
  readonly filePath?: string | undefined
  readonly cancelled?: boolean | undefined
  readonly error?: string | undefined
}

export interface GameBuilderDesktopImportZipResult {
  readonly ok: boolean
  readonly cancelled?: boolean | undefined
  readonly filename?: string | undefined
  readonly bytesBase64?: string | undefined
  readonly error?: string | undefined
}

export interface GameBuilderOpenOptions {
  readonly url?: string | undefined
  readonly worldId?: string | undefined
  readonly inviteCode?: string | undefined
}

export interface GameBuilderOpenResult {
  readonly ok: boolean
  readonly url: string
  readonly protocolVersion: number
  readonly reusedWindow: boolean
}

export interface GameBuilderDialogLike {
  readonly showSaveDialog: (
    options: Electron.SaveDialogOptions
  ) => Promise<{ readonly canceled: boolean; readonly filePath?: string | undefined }>
  readonly showOpenDialog: (
    options: Electron.OpenDialogOptions
  ) => Promise<{ readonly canceled: boolean; readonly filePaths: ReadonlyArray<string> }>
}

export interface GameBuilderClipboardLike {
  readonly writeText: (text: string) => void
}

export interface GameBuilderDesktopBridgeDeps {
  readonly worldsDir?: string | undefined
  readonly dialog?: GameBuilderDialogLike | undefined
  readonly clipboard?: GameBuilderClipboardLike | undefined
  readonly notify?: ((title: string, body: string) => boolean) | undefined
  readonly openWindow?: ((targetUrl: string) => BrowserWindow | null) | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly distWebCandidates?: ReadonlyArray<string> | undefined
}

export interface GameBuilderDesktopBridge {
  readonly info: () => {
    readonly platform: "desktop"
    readonly protocolVersion: number
    readonly worldsDir: string
  }
  readonly storage: {
    readonly readWorld: (worldId: string) => Promise<string | null>
    readonly writeWorld: (worldId: string, json: string) => Promise<void>
    readonly listWorldIds: () => Promise<ReadonlyArray<string>>
    readonly deleteWorld: (worldId: string) => Promise<boolean>
    readonly readMeta: (key: string) => Promise<string | null>
    readonly writeMeta: (key: string, value: string) => Promise<void>
  }
  readonly shareInvite: (
    payload: GameBuilderDesktopSharePayload
  ) => Promise<GameBuilderDesktopShareResult>
  readonly exportWorldZip: (
    input: GameBuilderDesktopExportZipInput
  ) => Promise<GameBuilderDesktopExportZipResult>
  readonly importWorldZip: () => Promise<GameBuilderDesktopImportZipResult>
  readonly resolveGameBuilderUrl: (options?: GameBuilderOpenOptions) => string
  readonly openGameBuilderWindow: (options?: GameBuilderOpenOptions) => GameBuilderOpenResult
}

function getElectronDialog(): GameBuilderDialogLike | undefined {
  return (electronNs as Partial<typeof import("electron")>).dialog as
    | GameBuilderDialogLike
    | undefined
}

function getElectronClipboard(): GameBuilderClipboardLike | undefined {
  return (electronNs as Partial<typeof import("electron")>).clipboard as
    | GameBuilderClipboardLike
    | undefined
}

function getElectronNotification(): typeof import("electron").Notification | undefined {
  return (electronNs as Partial<typeof import("electron")>).Notification
}

function getElectronIpcMain(): typeof import("electron").ipcMain | undefined {
  return (electronNs as Partial<typeof import("electron")>).ipcMain
}

export function defaultGameBuilderWorldsDir(
  env: NodeJS.ProcessEnv = getDesktopProcessEnv()
): string {
  const override = env["OA_GAMEBUILDER_WORLDS_DIR"]?.trim()
  if (override && override.length > 0) {
    return path.resolve(override)
  }
  return path.join(os.homedir(), ".openagents", "worlds")
}

export function sanitizeGameBuilderWorldId(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed === "_meta" || trimmed.includes("..")) return null
  if (!WORLD_ID_RE.test(trimmed)) return null
  return trimmed
}

export function sanitizeGameBuilderMetaKey(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.includes("..")) return null
  if (!META_KEY_RE.test(trimmed)) return null
  return trimmed
}

function sanitizeZipFilename(raw: string): string {
  const base = path.basename(raw.trim()).replace(/[^A-Za-z0-9._-]+/g, "-")
  const cleaned = base.replace(/^-+|-+$/g, "") || "world"
  return cleaned.endsWith(".e3dworld.zip")
    ? cleaned
    : `${cleaned.replace(/\.zip$/i, "")}.e3dworld.zip`
}

function resolveInsideDir(rootDir: string, filename: string): string | null {
  const resolvedRoot = path.resolve(rootDir)
  const target = path.resolve(resolvedRoot, filename)
  const rel = path.relative(resolvedRoot, target)
  if (rel.startsWith("..") || path.isAbsolute(rel)) return null
  return target
}

async function atomicWriteFile(filePath: string, data: string | Uint8Array): Promise<void> {
  const dir = path.dirname(filePath)
  await fsp.mkdir(dir, { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  await fsp.writeFile(tmpPath, data)
  await fsp.rename(tmpPath, filePath)
}

function isAllowedGameBuilderTargetUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw)
    if (parsed.protocol === `${RENDERER_PROTOCOL}:` && parsed.host === RENDERER_HOST) {
      return true
    }
    if (parsed.protocol === "https:") {
      return true
    }
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1")
    ) {
      return true
    }
    if (parsed.protocol === "file:" && parsed.pathname.endsWith("/index.html")) {
      return true
    }
    return false
  } catch {
    return false
  }
}

function appendGameBuilderQuery(baseUrl: string, options?: GameBuilderOpenOptions): string {
  if (!options?.worldId && !options?.inviteCode) return baseUrl
  try {
    const parsed = new URL(baseUrl)
    if (options.worldId) {
      parsed.searchParams.set("world", options.worldId)
    }
    if (options.inviteCode) {
      parsed.searchParams.set("invite", options.inviteCode)
    }
    return parsed.toString()
  } catch {
    return baseUrl
  }
}

const activeGameBuilderWindows = new Set<BrowserWindow>()

export function isTrustedGameBuilderIpcSender(event: IpcSenderEventLike | null | undefined): boolean {
  if (isTrustedIpcSender(event)) return true
  const senderFrame = event?.senderFrame
  const mainFrame = event?.sender?.mainFrame
  if (!senderFrame || !mainFrame || senderFrame !== mainFrame) return false
  for (const win of activeGameBuilderWindows) {
    if (win.isDestroyed()) {
      activeGameBuilderWindows.delete(win)
      continue
    }
    if ((win.webContents as unknown) === (event?.sender as unknown)) {
      return true
    }
  }
  return false
}

export function createGameBuilderDesktopBridge(
  deps: GameBuilderDesktopBridgeDeps = {}
): GameBuilderDesktopBridge {
  const env = getDesktopProcessEnv(deps.env)
  const worldsDir = path.resolve(deps.worldsDir ?? defaultGameBuilderWorldsDir(env))
  const metaFilePath = path.join(worldsDir, "_meta.json")
  const mainDir = path.dirname(fileURLToPath(import.meta.url))

  const defaultDistWebCandidates = deps.distWebCandidates ?? [
    path.resolve(mainDir, "../renderer/gamebuilder/index.html"),
    path.resolve(mainDir, "../../../../apps/gamebuilder/dist/web/index.html"),
    path.resolve(process.cwd(), "apps/gamebuilder/dist/web/index.html")
  ]

  const ensureWorldsDir = async (): Promise<void> => {
    await fsp.mkdir(worldsDir, { recursive: true })
  }

  const readMetaMap = async (): Promise<Record<string, string>> => {
    try {
      const raw = await fsp.readFile(metaFilePath, "utf8")
      const parsed = JSON.parse(raw) as unknown
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {}
      const out: Record<string, string> = {}
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === "string") out[k] = v
      }
      return out
    } catch {
      return {}
    }
  }

  const storage = {
    readWorld: async (worldId: string): Promise<string | null> => {
      const safeId = sanitizeGameBuilderWorldId(worldId)
      if (!safeId) return null
      const target = resolveInsideDir(worldsDir, `${safeId}.json`)
      if (!target) return null
      try {
        return await fsp.readFile(target, "utf8")
      } catch {
        return null
      }
    },

    writeWorld: async (worldId: string, json: string): Promise<void> => {
      const safeId = sanitizeGameBuilderWorldId(worldId)
      if (!safeId) throw new Error(`Invalid worldId: ${worldId}`)
      if (typeof json !== "string" || Buffer.byteLength(json, "utf8") > MAX_WORLD_JSON_BYTES) {
        throw new Error("World snapshot payload exceeds size limit or is not a JSON string.")
      }
      JSON.parse(json)
      await ensureWorldsDir()
      const target = resolveInsideDir(worldsDir, `${safeId}.json`)
      if (!target) throw new Error("Resolved world path escapes worlds directory.")
      await atomicWriteFile(target, json)
    },

    listWorldIds: async (): Promise<ReadonlyArray<string>> => {
      let entries: Array<fs.Dirent>
      try {
        entries = await fsp.readdir(worldsDir, { withFileTypes: true })
      } catch {
        return []
      }
      const withMtime: Array<{ readonly id: string; readonly mtimeMs: number }> = []
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith(".json") || entry.name === "_meta.json") {
          continue
        }
        const id = entry.name.slice(0, -".json".length)
        if (!sanitizeGameBuilderWorldId(id)) continue
        try {
          const stat = await fsp.stat(path.join(worldsDir, entry.name))
          withMtime.push({ id, mtimeMs: stat.mtimeMs })
        } catch (err) {
          recordNonFatalError("gamebuilderBridge", err, "listWorldIds stat")
        }
      }
      withMtime.sort((a, b) => b.mtimeMs - a.mtimeMs)
      return withMtime.map((item) => item.id)
    },

    deleteWorld: async (worldId: string): Promise<boolean> => {
      const safeId = sanitizeGameBuilderWorldId(worldId)
      if (!safeId) return false
      const target = resolveInsideDir(worldsDir, `${safeId}.json`)
      if (!target) return false
      try {
        await fsp.unlink(target)
        return true
      } catch {
        return false
      }
    },

    readMeta: async (key: string): Promise<string | null> => {
      const safeKey = sanitizeGameBuilderMetaKey(key)
      if (!safeKey) return null
      const map = await readMetaMap()
      return map[safeKey] ?? null
    },

    writeMeta: async (key: string, value: string): Promise<void> => {
      const safeKey = sanitizeGameBuilderMetaKey(key)
      if (!safeKey) throw new Error(`Invalid meta key: ${key}`)
      await ensureWorldsDir()
      const map = await readMetaMap()
      map[safeKey] = String(value)
      await atomicWriteFile(metaFilePath, JSON.stringify(map, null, 2))
    }
  }

  const shareInvite = async (
    payload: GameBuilderDesktopSharePayload
  ): Promise<GameBuilderDesktopShareResult> => {
    const shareValue = (payload.url || payload.text || "").trim()
    if (!shareValue) {
      return { ok: false, method: "none", error: "Empty invite payload." }
    }
    const clipboardApi = deps.clipboard ?? getElectronClipboard()
    if (clipboardApi && typeof clipboardApi.writeText === "function") {
      clipboardApi.writeText(shareValue)
    }

    let notified = false
    const title = payload.title?.trim() || "GameBuilder Invite"
    const body = payload.url
      ? `Invite link copied: ${payload.url}`
      : payload.text || "Invite copied to clipboard."

    if (deps.notify) {
      notified = deps.notify(title, body)
    } else {
      const NotifCtor = getElectronNotification()
      if (NotifCtor && typeof NotifCtor.isSupported === "function" && NotifCtor.isSupported()) {
        try {
          new NotifCtor({ title, body }).show()
          notified = true
        } catch {
          notified = false
        }
      }
    }

    return {
      ok: true,
      method: "native",
      copiedUrl: shareValue,
      notified
    }
  }

  const exportWorldZip = async (
    input: GameBuilderDesktopExportZipInput
  ): Promise<GameBuilderDesktopExportZipResult> => {
    const dialogApi = deps.dialog ?? getElectronDialog()
    if (!dialogApi) {
      return { ok: false, method: "native", error: "Electron dialog API unavailable." }
    }
    const bytes =
      typeof input.bytes === "string"
        ? new Uint8Array(Buffer.from(input.bytes, "base64"))
        : input.bytes
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_ZIP_BYTES) {
      return { ok: false, method: "native", error: "Invalid world archive size." }
    }

    await ensureWorldsDir()
    const safeName = sanitizeZipFilename(input.filename)
    const result = await dialogApi.showSaveDialog({
      title: "Export World Archive",
      defaultPath: path.join(worldsDir, safeName),
      filters: [{ name: "OpenAgents World Archive", extensions: ["zip"] }]
    })
    if (result.canceled || !result.filePath) {
      return { ok: false, method: "native", cancelled: true }
    }
    await atomicWriteFile(result.filePath, bytes)
    return {
      ok: true,
      method: "native",
      filePath: result.filePath
    }
  }

  const importWorldZip = async (): Promise<GameBuilderDesktopImportZipResult> => {
    const dialogApi = deps.dialog ?? getElectronDialog()
    if (!dialogApi) {
      return { ok: false, error: "Electron dialog API unavailable." }
    }
    await ensureWorldsDir()
    const result = await dialogApi.showOpenDialog({
      title: "Import World Archive",
      defaultPath: worldsDir,
      properties: ["openFile"],
      filters: [{ name: "OpenAgents World Archive", extensions: ["zip"] }]
    })
    if (result.canceled || result.filePaths.length === 0) {
      return { ok: false, cancelled: true }
    }
    const chosenPath = result.filePaths[0]!
    const stat = await fsp.stat(chosenPath)
    if (stat.size <= 0 || stat.size > MAX_ZIP_BYTES) {
      return { ok: false, error: "World archive exceeds size limit or is empty." }
    }
    const raw = await fsp.readFile(chosenPath)
    return {
      ok: true,
      filename: path.basename(chosenPath),
      bytesBase64: raw.toString("base64")
    }
  }

  const resolveGameBuilderUrl = (options?: GameBuilderOpenOptions): string => {
    const requested = options?.url?.trim()
    if (requested && isAllowedGameBuilderTargetUrl(requested)) {
      return appendGameBuilderQuery(requested, options)
    }

    const envUrl = env["OA_GAMEBUILDER_URL"]?.trim()
    if (envUrl && isAllowedGameBuilderTargetUrl(envUrl)) {
      return appendGameBuilderQuery(envUrl, options)
    }

    for (const candidate of defaultDistWebCandidates) {
      if (fs.existsSync(candidate)) {
        if (candidate.endsWith(path.join("renderer", "gamebuilder", "index.html"))) {
          return appendGameBuilderQuery(GAMEBUILDER_EMBEDDED_ROUTE, options)
        }
        return appendGameBuilderQuery(pathToFileURL(candidate).toString(), options)
      }
    }

    return appendGameBuilderQuery(GAMEBUILDER_EMBEDDED_ROUTE, options)
  }

  let gameBuilderWindow: BrowserWindow | null = null

  const openGameBuilderWindow = (options?: GameBuilderOpenOptions): GameBuilderOpenResult => {
    const targetUrl = resolveGameBuilderUrl(options)
    if (gameBuilderWindow && !gameBuilderWindow.isDestroyed()) {
      if (options?.url || options?.worldId || options?.inviteCode) {
        void gameBuilderWindow.loadURL(targetUrl)
      }
      gameBuilderWindow.focus()
      return {
        ok: true,
        url: targetUrl,
        protocolVersion: GAMEBUILDER_PROTOCOL_VERSION,
        reusedWindow: true
      }
    }

    if (deps.openWindow) {
      const customWin = deps.openWindow(targetUrl)
      if (customWin) {
        gameBuilderWindow = customWin
        activeGameBuilderWindows.add(customWin)
      }
      return {
        ok: true,
        url: targetUrl,
        protocolVersion: GAMEBUILDER_PROTOCOL_VERSION,
        reusedWindow: false
      }
    }

    const BW = (electronNs as Partial<typeof import("electron")>).BrowserWindow
    if (!BW) {
      return {
        ok: false,
        url: targetUrl,
        protocolVersion: GAMEBUILDER_PROTOCOL_VERSION,
        reusedWindow: false
      }
    }

    const win = new BW({
      width: 1280,
      height: 820,
      minWidth: 720,
      minHeight: 540,
      title: "OpenAgents GameBuilder",
      backgroundColor: GENERATED_DARKLIT_TOKENS.void,
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(mainDir, "../preload/index.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    })
    gameBuilderWindow = win
    activeGameBuilderWindows.add(win)
    win.once("closed", () => {
      activeGameBuilderWindows.delete(win)
      if (gameBuilderWindow === win) {
        gameBuilderWindow = null
      }
    })
    void win.loadURL(targetUrl)

    return {
      ok: true,
      url: targetUrl,
      protocolVersion: GAMEBUILDER_PROTOCOL_VERSION,
      reusedWindow: false
    }
  }

  return {
    info: () => ({
      platform: "desktop",
      protocolVersion: GAMEBUILDER_PROTOCOL_VERSION,
      worldsDir
    }),
    storage,
    shareInvite,
    exportWorldZip,
    importWorldZip,
    resolveGameBuilderUrl,
    openGameBuilderWindow
  }
}

let gameBuilderIpcRegistered = false

export function registerGameBuilderIpcHandlers(
  deps?: GameBuilderDesktopBridgeDeps
): GameBuilderDesktopBridge {
  const bridge = createGameBuilderDesktopBridge(deps)
  const ipcMain = getElectronIpcMain()
  if (!ipcMain || gameBuilderIpcRegistered) return bridge
  gameBuilderIpcRegistered = true

  ipcMain.handle(OA_IPC.GAMEBUILDER_INFO, (event) => {
    if (!isTrustedGameBuilderIpcSender(event)) throw new Error("Untrusted sender.")
    return bridge.info()
  })

  ipcMain.handle(OA_IPC.GAMEBUILDER_OPEN, (event, rawOptions: unknown) => {
    if (!isTrustedGameBuilderIpcSender(event)) throw new Error("Untrusted sender.")
    const opts =
      rawOptions && typeof rawOptions === "object"
        ? (rawOptions as GameBuilderOpenOptions)
        : undefined
    return bridge.openGameBuilderWindow(opts)
  })

  ipcMain.handle(OA_IPC.GAMEBUILDER_SHARE_INVITE, async (event, raw: unknown) => {
    if (!isTrustedGameBuilderIpcSender(event)) throw new Error("Untrusted sender.")
    const payload =
      raw && typeof raw === "object"
        ? (raw as Partial<GameBuilderDesktopSharePayload>)
        : {}
    return await bridge.shareInvite({
      title: typeof payload.title === "string" ? payload.title : "GameBuilder Invite",
      text: typeof payload.text === "string" ? payload.text : "",
      url: typeof payload.url === "string" ? payload.url : ""
    })
  })

  ipcMain.handle(OA_IPC.GAMEBUILDER_EXPORT_ZIP, async (event, raw: unknown) => {
    if (!isTrustedGameBuilderIpcSender(event)) throw new Error("Untrusted sender.")
    if (!raw || typeof raw !== "object") {
      return { ok: false, method: "native", error: "Invalid export payload." }
    }
    const input = raw as { filename?: unknown; bytesBase64?: unknown }
    if (typeof input.filename !== "string" || typeof input.bytesBase64 !== "string") {
      return { ok: false, method: "native", error: "Expected filename and bytesBase64." }
    }
    return await bridge.exportWorldZip({
      filename: input.filename,
      bytes: input.bytesBase64
    })
  })

  ipcMain.handle(OA_IPC.GAMEBUILDER_IMPORT_ZIP, async (event) => {
    if (!isTrustedGameBuilderIpcSender(event)) throw new Error("Untrusted sender.")
    return await bridge.importWorldZip()
  })

  ipcMain.handle(OA_IPC.GAMEBUILDER_STORAGE_READ, async (event, worldId: unknown) => {
    if (!isTrustedGameBuilderIpcSender(event)) throw new Error("Untrusted sender.")
    if (typeof worldId !== "string") return null
    return await bridge.storage.readWorld(worldId)
  })

  ipcMain.handle(
    OA_IPC.GAMEBUILDER_STORAGE_WRITE,
    async (event, raw: unknown) => {
      if (!isTrustedGameBuilderIpcSender(event)) throw new Error("Untrusted sender.")
      if (!raw || typeof raw !== "object") throw new Error("Invalid storage write payload.")
      const payload = raw as { worldId?: unknown; json?: unknown }
      if (typeof payload.worldId !== "string" || typeof payload.json !== "string") {
        throw new Error("Expected worldId and json strings.")
      }
      await bridge.storage.writeWorld(payload.worldId, payload.json)
      return { ok: true }
    }
  )

  ipcMain.handle(OA_IPC.GAMEBUILDER_STORAGE_LIST, async (event) => {
    if (!isTrustedGameBuilderIpcSender(event)) throw new Error("Untrusted sender.")
    return await bridge.storage.listWorldIds()
  })

  ipcMain.handle(OA_IPC.GAMEBUILDER_STORAGE_DELETE, async (event, worldId: unknown) => {
    if (!isTrustedGameBuilderIpcSender(event)) throw new Error("Untrusted sender.")
    if (typeof worldId !== "string") return false
    return await bridge.storage.deleteWorld(worldId)
  })

  ipcMain.handle(OA_IPC.GAMEBUILDER_STORAGE_READ_META, async (event, key: unknown) => {
    if (!isTrustedGameBuilderIpcSender(event)) throw new Error("Untrusted sender.")
    if (typeof key !== "string") return null
    return await bridge.storage.readMeta(key)
  })

  ipcMain.handle(OA_IPC.GAMEBUILDER_STORAGE_WRITE_META, async (event, raw: unknown) => {
    if (!isTrustedGameBuilderIpcSender(event)) throw new Error("Untrusted sender.")
    if (!raw || typeof raw !== "object") throw new Error("Invalid meta write payload.")
    const payload = raw as { key?: unknown; value?: unknown }
    if (typeof payload.key !== "string" || typeof payload.value !== "string") {
      throw new Error("Expected key and value strings.")
    }
    await bridge.storage.writeMeta(payload.key, payload.value)
    return { ok: true }
  })

  return bridge
}
