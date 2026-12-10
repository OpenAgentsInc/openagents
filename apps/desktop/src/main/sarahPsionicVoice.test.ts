import { describe, expect, it, vi } from "vitest"

vi.mock("electron", () => ({
  Notification: class {
    static isSupported() {
      return false
    }
    show() {}
  },
  clipboard: {
    _value: "hello-clipboard",
    readText() {
      return this._value
    },
    writeText(v: string) {
      this._value = v
    }
  },
  shell: {
    openExternal: vi.fn(async () => undefined),
    openPath: vi.fn(async () => ""),
    showItemInFolder: vi.fn(() => undefined)
  },
  systemPreferences: {
    getMediaAccessStatus: () => "granted",
    askForMediaAccess: async () => true
  },
  net: {
    fetch: vi.fn(async () => new Response(JSON.stringify({ ok: false }), { status: 503 }))
  }
}))

import {
  SARAH_DESKTOP_ENV_TOOL_DECLARATIONS,
  executeDesktopEnvTool
} from "./environmentControl.ts"
import {
  DEFAULT_DESKTOP_SARAH_VOICE,
  getDesktopSarahVoicePreset,
  setDesktopSarahVoicePreset
} from "./sarahPsionicVoice.ts"

describe("Desktop Sarah Environment Control & Local Psionic Voice", () => {
  it("declares core desktop environment tools for Qwen4-35B tool calling", () => {
    const names = SARAH_DESKTOP_ENV_TOOL_DECLARATIONS.map((t) => t.function.name)
    expect(names).toContain("get_environment_status")
    expect(names).toContain("open_application")
    expect(names).toContain("open_url")
    expect(names).toContain("control_volume")
    expect(names).toContain("clipboard_control")
    expect(names).toContain("set_appearance")
    expect(names).toContain("open_desktop_view")
    expect(names).toContain("run_local_command")
  })

  it("blocks destructive shell patterns in run_local_command", async () => {
    const res = await executeDesktopEnvTool(
      "run_local_command",
      { command: "rm -rf /" },
      { cwd: process.cwd() }
    )
    expect(res.ok).toBe(false)
    expect(res.summary).toContain("Blocked")
  })

  it("runs safe shell commands and switches desktop views cleanly", async () => {
    const cmdRes = await executeDesktopEnvTool(
      "run_local_command",
      { command: "echo sarah-online" },
      { cwd: process.cwd() }
    )
    expect(cmdRes.ok).toBe(true)
    expect(String(cmdRes.data?.["output"] ?? "")).toContain("sarah-online")

    let openedView: string | null = null
    const viewRes = await executeDesktopEnvTool(
      "open_desktop_view",
      { view: "settings" },
      {
        cwd: process.cwd(),
        openDesktopView: (v) => {
          openedView = v
        }
      }
    )
    expect(viewRes.ok).toBe(true)
    expect(openedView).toBe("settings")
  })

  it("reads/writes clipboard and rejects non-http URLs", async () => {
    const w = await executeDesktopEnvTool(
      "clipboard_control",
      { action: "write", text: "sarah-test-copy" },
      { cwd: process.cwd() }
    )
    expect(w.ok).toBe(true)
    const r = await executeDesktopEnvTool(
      "clipboard_control",
      { action: "read" },
      { cwd: process.cwd() }
    )
    expect(r.ok).toBe(true)
    expect(r.data?.["text"]).toBe("sarah-test-copy")

    const badUrl = await executeDesktopEnvTool(
      "open_url",
      { url: "file:///etc/passwd" },
      { cwd: process.cwd() }
    )
    expect(badUrl.ok).toBe(false)
  })

  it("defaults Sarah Desktop voice to Kokoro 256-dim Tactical Sarah blend and allows switching", () => {
    expect(getDesktopSarahVoicePreset()).toBe(DEFAULT_DESKTOP_SARAH_VOICE)
    expect(setDesktopSarahVoicePreset("csm:conversational_a")).toBe("csm:conversational_a")
    expect(setDesktopSarahVoicePreset(DEFAULT_DESKTOP_SARAH_VOICE)).toBe(DEFAULT_DESKTOP_SARAH_VOICE)
  })
})
