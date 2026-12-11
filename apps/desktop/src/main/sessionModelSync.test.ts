import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it, vi } from "vitest"
import { createDesktopStore } from "./storage.ts"

vi.mock("electron", () => ({
  app: { getPath: () => os.tmpdir(), getVersion: () => "1.0.0-rc17" },
  clipboard: { readText: () => "", writeText: () => {} },
  safeStorage: { isEncryptionAvailable: () => false },
  shell: { openExternal: async () => {}, openPath: async () => "" },
  BrowserWindow: { getAllWindows: () => [] }
}))

vi.mock("./updater.ts", () => ({
  checkForUpdatesNow: async () => ({ ok: true }),
  getBuildIdentity: () => ({ version: "1.0.0-rc17", channel: "prod", commit: "test" }),
  getDisplayAppVersion: () => "v1.0.0-rc17",
  getUpdateSnapshot: () => ({ status: "idle" }),
  isDesktopDevBuild: () => false
}))

import { handleSessionIdeInvoke } from "./ipc/session.ts"

describe("Desktop model preference sync regression guard", () => {
  it("ideSetPrefs persists and syncs the requested cloud model instead of overwriting with agent-q/agent-q", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-model-sync-"))
    try {
      const store = createDesktopStore(path.join(tmp, "desktop.sqlite"))
      const setModel = vi.fn()
      const handlePrefsChanged = vi.fn()
      const pushIdeEventToWeb = vi.fn()
      const rt = {
        prefs: store.getPrefs(),
        store,
        engine: { setModel },
        localModels: {
          handlePrefsChanged,
          buildSnapshot: () => ({ installed: false })
        },
        qwen4TelemetryHub: { notifySelectedModelChanged: vi.fn() }
      }
      const res = (await handleSessionIdeInvoke(
        {
          ensureRuntime: () => rt,
          pushIdeEventToWeb,
          pushEventToWeb: vi.fn(),
          ensureAuth: vi.fn()
        } as never,
        "ideSetPrefs",
        { selectedModel: "google/gemini-4-neon" }
      )) as { ok: boolean; prefs: { selectedModel: string } }

      expect(res.ok).toBe(true)
      expect(res.prefs.selectedModel).toBe("google/gemini-4-neon")
      expect(store.getPrefs().selectedModel).toBe("google/gemini-4-neon")
      expect(setModel).toHaveBeenCalledWith("google/gemini-4-neon")
      store.close()
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
