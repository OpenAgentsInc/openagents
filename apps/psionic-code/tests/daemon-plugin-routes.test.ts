import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  buildDesktopPluginSnapshot,
  handleDaemonPluginRequest
} from "../src/server/pluginRoutes.ts"

const tempHomes: Array<string> = []

function makeTempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), "oa-daemon-plugins-"))
  tempHomes.push(dir)
  return dir
}

afterEach(() => {
  while (tempHomes.length > 0) {
    const dir = tempHomes.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe("daemon Zero-Core /api/plugins routes", () => {
  it("defaults all 7 desktop-ui plugins OFF and core plugins ON", async () => {
    const homeDir = makeTempHome()
    const res = await handleDaemonPluginRequest(
      new Request("http://127.0.0.1/api/plugins", { method: "GET" }),
      { homeDir }
    )
    expect(res).not.toBeNull()
    expect(res!.status).toBe(200)
    const snap = (await res!.json()) as ReturnType<typeof buildDesktopPluginSnapshot>
    expect(snap.schema).toBe("openagents.desktop.plugins.v1")
    expect(snap.bareModelMode).toBe(false)

    const uiPlugins = snap.plugins.filter((p) => p.category === "desktop-ui")
    expect(uiPlugins).toHaveLength(11)
    expect(uiPlugins.every((p) => !p.defaultEnabled && !p.enabled)).toBe(true)
    expect(snap.enabledPluginIds).not.toContain("psionic/oa-tbench")
    expect(snap.enabledPluginIds).not.toContain("psionic/oa-daytoday-dev")
    expect(snap.enabledPluginIds).not.toContain("psionic/oa-fenix-sandbox")
    expect(snap.enabledPluginIds).toContain("psionic/core-shell")
  })

  it("toggles desktop-ui plugins, switches to Bare Model Mode, and resets defaults", async () => {
    const homeDir = makeTempHome()

    // 1. Enable psionic/oa-tbench
    const togRes = await handleDaemonPluginRequest(
      new Request("http://127.0.0.1/api/plugins/toggle", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pluginId: "psionic/oa-tbench", enabled: true })
      }),
      { homeDir }
    )
    expect(togRes!.status).toBe(200)
    const afterEnable = (await togRes!.json()) as ReturnType<typeof buildDesktopPluginSnapshot>
    expect(afterEnable.enabledPluginIds).toContain("psionic/oa-tbench")

    // 2. Disable all -> Bare Model Mode (0 plugins enabled)
    const bareRes = await handleDaemonPluginRequest(
      new Request("http://127.0.0.1/api/plugins/disable-all", { method: "POST" }),
      { homeDir }
    )
    expect(bareRes!.status).toBe(200)
    const bareSnap = (await bareRes!.json()) as ReturnType<typeof buildDesktopPluginSnapshot>
    expect(bareSnap.bareModelMode).toBe(true)
    expect(bareSnap.enabledPluginIds).toHaveLength(0)

    // 3. Reset defaults -> core ON, desktop-ui OFF
    const resetRes = await handleDaemonPluginRequest(
      new Request("http://127.0.0.1/api/plugins/reset-defaults", { method: "POST" }),
      { homeDir }
    )
    expect(resetRes!.status).toBe(200)
    const resetSnap = (await resetRes!.json()) as ReturnType<typeof buildDesktopPluginSnapshot>
    expect(resetSnap.bareModelMode).toBe(false)
    expect(resetSnap.enabledPluginIds).not.toContain("psionic/oa-tbench")
    expect(resetSnap.enabledPluginIds).toContain("psionic/core-shell")
  })

  it("exposes GET/POST /api/plugins/daytoday profile, budget, and 1-click companion suite sync", async () => {
    const homeDir = makeTempHome()

    const initialRes = await handleDaemonPluginRequest(
      new Request("http://127.0.0.1/api/plugins/daytoday", { method: "GET" }),
      { homeDir }
    )
    expect(initialRes!.status).toBe(200)
    const initial = (await initialRes!.json()) as {
      enabled: boolean
      profile: string
      budgetUsd: number
      companionsEnabled: { issueCloser: boolean; chatForensics: boolean; fleetOps: boolean }
    }
    expect(initial.enabled).toBe(false)
    expect(initial.profile).toBe("balanced")
    expect(initial.budgetUsd).toBe(25)
    expect(initial.companionsEnabled).toEqual({
      issueCloser: false,
      chatForensics: false,
      fleetOps: false
    })

    const updateRes = await handleDaemonPluginRequest(
      new Request("http://127.0.0.1/api/plugins/daytoday", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          enabled: true,
          enableCompanions: true,
          profile: "max-speed",
          budgetUsd: 50
        })
      }),
      { homeDir }
    )
    expect(updateRes!.status).toBe(200)
    const updated = (await updateRes!.json()) as {
      enabled: boolean
      profile: string
      budgetUsd: number
      companionsEnabled: { issueCloser: boolean; chatForensics: boolean; fleetOps: boolean }
    }
    expect(updated.enabled).toBe(true)
    expect(updated.profile).toBe("max-speed")
    expect(updated.budgetUsd).toBe(50)
    expect(updated.companionsEnabled).toEqual({
      issueCloser: true,
      chatForensics: true,
      fleetOps: true
    })
  })
})
