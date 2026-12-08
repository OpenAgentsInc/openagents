// Firm reason: 6 (Unit tests for OpenAgents Desktop GameBuilder native shell bridge: storage round-trip, zip export/import, invite share, window launcher, and protocol parity).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  CURRENT_PROTOCOL_VERSION,
  createWorldState,
  decodeE3dWorldZip,
  encodeE3dWorldZip,
  toWorldSnapshot
} from "@openagentsinc/worlds"

vi.mock("electron", () => ({
  app: {
    isPackaged: false,
    getVersion: () => "1.0.0-test",
    getPath: (name: string) => path.join(os.tmpdir(), `oa-gb-test-${name}`),
    isReady: () => false,
    whenReady: () => new Promise(() => {})
  },
  BrowserWindow: class {},
  clipboard: { writeText: vi.fn() },
  dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  Notification: { isSupported: () => false }
}))

import {
  GAMEBUILDER_EMBEDDED_ROUTE,
  GAMEBUILDER_PROTOCOL_VERSION,
  createGameBuilderDesktopBridge,
  defaultGameBuilderWorldsDir,
  sanitizeGameBuilderMetaKey,
  sanitizeGameBuilderWorldId
} from "./gamebuilderBridge.ts"

const cleanupDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  return dir
}

afterEach(() => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Desktop GameBuilder native shell bridge (#14484)", () => {
  it("pins protocolVersion directly to CURRENT_PROTOCOL_VERSION from @openagentsinc/worlds", () => {
    const worldsDir = makeTempDir("oa-gb-worlds-")
    const bridge = createGameBuilderDesktopBridge({ worldsDir })
    const info = bridge.info()

    expect(GAMEBUILDER_PROTOCOL_VERSION).toBe(CURRENT_PROTOCOL_VERSION)
    expect(info.platform).toBe("desktop")
    expect(info.protocolVersion).toBe(CURRENT_PROTOCOL_VERSION)
    expect(info.worldsDir).toBe(path.resolve(worldsDir))
    expect(defaultGameBuilderWorldsDir({ OA_GAMEBUILDER_WORLDS_DIR: worldsDir })).toBe(
      path.resolve(worldsDir)
    )
    expect(defaultGameBuilderWorldsDir({})).toBe(path.join(os.homedir(), ".openagents", "worlds"))
  })

  it("round-trips persistent world snapshots and metadata while rejecting path traversal", async () => {
    const worldsDir = makeTempDir("oa-gb-storage-")
    const bridge = createGameBuilderDesktopBridge({ worldsDir })

    const worldA = createWorldState({
      worldId: "world_mars_alpha",
      name: "Mars Alpha",
      seed: "MARS-ALPHA",
      inviteCode: "ALPH01",
      ownerActorId: "desktop_host",
      ownerName: "Desktop Host"
    })
    const worldB = createWorldState({
      worldId: "world_mars_beta",
      name: "Mars Beta",
      seed: "MARS-BETA",
      inviteCode: "BETA02",
      ownerActorId: "desktop_host",
      ownerName: "Desktop Host"
    })

    const snapA = toWorldSnapshot(worldA)
    const snapB = toWorldSnapshot(worldB)

    await bridge.storage.writeWorld(snapA.manifest.worldId, JSON.stringify(snapA))
    await new Promise((r) => setTimeout(r, 15))
    await bridge.storage.writeWorld(snapB.manifest.worldId, JSON.stringify(snapB))
    await bridge.storage.writeMeta("last_world_id", snapB.manifest.worldId)

    expect(await bridge.storage.readMeta("last_world_id")).toBe("world_mars_beta")
    expect(await bridge.storage.listWorldIds()).toEqual(["world_mars_beta", "world_mars_alpha"])

    const loadedA = await bridge.storage.readWorld("world_mars_alpha")
    expect(loadedA).not.toBeNull()
    expect(JSON.parse(loadedA!).manifest.seed).toBe("MARS-ALPHA")

    // Delete round-trip
    expect(await bridge.storage.deleteWorld("world_mars_alpha")).toBe(true)
    expect(await bridge.storage.deleteWorld("world_mars_alpha")).toBe(false)
    expect(await bridge.storage.readWorld("world_mars_alpha")).toBeNull()
    expect(await bridge.storage.listWorldIds()).toEqual(["world_mars_beta"])

    // Path traversal & reserved names rejected
    expect(sanitizeGameBuilderWorldId("../escape")).toBeNull()
    expect(sanitizeGameBuilderWorldId("nested/path")).toBeNull()
    expect(sanitizeGameBuilderWorldId("_meta")).toBeNull()
    expect(sanitizeGameBuilderMetaKey("../bad")).toBeNull()
    expect(await bridge.storage.readWorld("../escape")).toBeNull()
    await expect(bridge.storage.writeWorld("../escape", "{}")).rejects.toThrow(/Invalid worldId/)
  })

  it("exports and imports real .e3dworld.zip archives through native save/open dialogs", async () => {
    const worldsDir = makeTempDir("oa-gb-zip-")
    const exportPath = path.join(worldsDir, "frontier-base.e3dworld.zip")

    const dialogStub = {
      showSaveDialog: vi.fn(
        async (): Promise<{ canceled: boolean; filePath?: string | undefined }> => ({
          canceled: false,
          filePath: exportPath
        })
      ),
      showOpenDialog: vi.fn(
        async (): Promise<{ canceled: boolean; filePaths: ReadonlyArray<string> }> => ({
          canceled: false,
          filePaths: [exportPath]
        })
      )
    }

    const bridge = createGameBuilderDesktopBridge({
      worldsDir,
      dialog: dialogStub
    })

    const world = createWorldState({
      worldId: "world_zip_roundtrip",
      name: "Frontier Base",
      seed: "FRONTIER-9",
      inviteCode: "FRNT09",
      ownerActorId: "desktop_player",
      ownerName: "Desktop Player"
    })
    const originalSnap = toWorldSnapshot(world)
    const zipBytes = encodeE3dWorldZip(originalSnap)

    const exportRes = await bridge.exportWorldZip({
      filename: "Frontier Base",
      bytes: zipBytes
    })
    expect(exportRes.ok).toBe(true)
    expect(exportRes.method).toBe("native")
    expect(exportRes.filePath).toBe(exportPath)
    expect(fs.existsSync(exportPath)).toBe(true)

    const importRes = await bridge.importWorldZip()
    expect(importRes.ok).toBe(true)
    expect(importRes.filename).toBe("frontier-base.e3dworld.zip")
    expect(importRes.bytesBase64).toBeTruthy()

    const decodedSnap = decodeE3dWorldZip(
      new Uint8Array(Buffer.from(importRes.bytesBase64!, "base64"))
    )
    expect(decodedSnap.manifest.worldId).toBe(originalSnap.manifest.worldId)
    expect(decodedSnap.manifest.seed).toBe("FRONTIER-9")
    expect(decodedSnap.manifest.name).toBe("Frontier Base")

    // Cancelled dialogs report cleanly
    dialogStub.showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath: undefined })
    const cancelledSave = await bridge.exportWorldZip({ filename: "skip", bytes: zipBytes })
    expect(cancelledSave.ok).toBe(false)
    expect(cancelledSave.cancelled).toBe(true)

    dialogStub.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] })
    const cancelledOpen = await bridge.importWorldZip()
    expect(cancelledOpen.ok).toBe(false)
    expect(cancelledOpen.cancelled).toBe(true)
  })

  it("shares invite links via native clipboard + notification and launches GameBuilder window URLs", async () => {
    const worldsDir = makeTempDir("oa-gb-window-")
    const distDir = path.join(worldsDir, "dist", "web")
    fs.mkdirSync(distDir, { recursive: true })
    const distIndex = path.join(distDir, "index.html")
    fs.writeFileSync(distIndex, "<!doctype html><title>GameBuilder</title>")

    const copied: Array<string> = []
    const notices: Array<{ title: string; body: string }> = []
    const openedUrls: Array<string> = []

    const bridge = createGameBuilderDesktopBridge({
      worldsDir,
      clipboard: { writeText: (t) => copied.push(t) },
      notify: (title, body) => {
        notices.push({ title, body })
        return true
      },
      openWindow: (targetUrl) => {
        openedUrls.push(targetUrl)
        return null
      },
      distWebCandidates: [distIndex]
    })

    const shareRes = await bridge.shareInvite({
      title: "Mars Solar Farm",
      text: "Join Mars Solar Farm",
      url: "https://gamebuilder.openagents.com/j/MARS42"
    })
    expect(shareRes.ok).toBe(true)
    expect(shareRes.method).toBe("native")
    expect(shareRes.notified).toBe(true)
    expect(copied).toEqual(["https://gamebuilder.openagents.com/j/MARS42"])
    expect(notices[0]?.title).toBe("Mars Solar Farm")

    // Resolves built local dist/web/index.html with query params
    const openLocal = bridge.openGameBuilderWindow({ worldId: "world_mars_alpha" })
    expect(openLocal.ok).toBe(true)
    expect(openLocal.protocolVersion).toBe(CURRENT_PROTOCOL_VERSION)
    expect(openLocal.url).toContain("index.html?world=world_mars_alpha")

    // Resolves explicit local host URL
    const openExplicit = bridge.openGameBuilderWindow({
      url: "http://127.0.0.1:5179",
      inviteCode: "ABC123"
    })
    expect(openExplicit.ok).toBe(true)
    expect(openExplicit.url).toBe("http://127.0.0.1:5179/?invite=ABC123")
    expect(openedUrls).toHaveLength(2)

    // Falls back to embedded openagents://app/gamebuilder/index.html when no dist exists
    const fallbackBridge = createGameBuilderDesktopBridge({
      worldsDir,
      env: {},
      distWebCandidates: [path.join(worldsDir, "missing/index.html")]
    })
    expect(fallbackBridge.resolveGameBuilderUrl()).toBe(GAMEBUILDER_EMBEDDED_ROUTE)
  })
})
