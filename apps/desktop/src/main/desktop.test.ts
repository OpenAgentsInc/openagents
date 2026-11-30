// Firm reason: 6 (Electron desktop packaging, window-state, and persistence unit tests).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { getConfig } from "../../electron-builder.config.ts"
import { resolveWindowState } from "./windows/window-state.ts"
import { INSTITUTE_NOIR_BG } from "./windows/defaults.ts"
import { canonicalExistingDirectory, parseCliCwdArg } from "./state.ts"
import { formatUpdaterError } from "./updater-error.ts"

const prevChannel = process.env["OA_CHANNEL"]
const prevTarget = process.env["OA_TARGET"]

afterEach(() => {
  if (prevChannel === undefined) delete process.env["OA_CHANNEL"]
  else process.env["OA_CHANNEL"] = prevChannel
  if (prevTarget === undefined) delete process.env["OA_TARGET"]
  else process.env["OA_TARGET"] = prevTarget
})

describe("OpenAgents Electron packaging & setup", () => {
  it("preserves OpenAgents branding, icons, openagents:// protocol, and security fuses across channels", () => {
    process.env["OA_CHANNEL"] = "prod"
    const prod = getConfig()
    expect(prod.appId).toBe("com.openagents.desktop")
    expect(prod.productName).toBe("OpenAgents")
    expect(prod.mac?.icon).toBe("resources/icons/icon.icns")
    expect(prod.win?.icon).toBe("resources/icons/icon.ico")
    expect(prod.linux?.icon).toBe("resources/icons")
    expect(prod.linux?.executableName).toBe("com.openagents")
    expect(prod.electronFuses?.enableCookieEncryption).toBe(true)
    expect(prod.electronFuses?.runAsNode).toBe(false)
    expect(prod.electronFuses?.enableNodeCliInspectArguments).toBe(false)

    process.env["OA_CHANNEL"] = "beta"
    const beta = getConfig()
    expect(beta.appId).toBe("com.openagents.desktop.beta")
    expect(beta.productName).toBe("OpenAgents Beta")
    expect(beta.electronFuses?.enableNodeCliInspectArguments).toBe(true)

    process.env["OA_CHANNEL"] = "dev"
    const dev = getConfig()
    expect(dev.appId).toBe("com.openagents.desktop.dev")
    expect(dev.productName).toBe("OpenAgents Dev")
  })

  it("uses OpenAgents Institute Noir background color and clamps off-screen window bounds", () => {
    expect(INSTITUTE_NOIR_BG).toBe("#09090a")
    const display = { x: 0, y: 0, width: 1728, height: 1080 }
    const provider = {
      all: () => [display],
      primary: () => display,
      matching: () => display
    }

    const fresh = resolveWindowState(null, provider)
    expect(fresh.width).toBeGreaterThanOrEqual(960)
    expect(fresh.height).toBeGreaterThanOrEqual(680)
    expect(fresh.isMaximized).toBe(false)

    const offscreen = resolveWindowState(
      { x: 5000, y: 5000, width: 1200, height: 800, isMaximized: false },
      provider
    )
    expect(offscreen.x).toBeUndefined()
    expect(offscreen.y).toBeUndefined()
    expect(offscreen.width).toBe(1200)
  })

  it("parses --cwd / --folder arguments and canonicalizes directories", () => {
    expect(parseCliCwdArg(["OpenAgents", "--cwd", "/tmp"])).toBe("/tmp")
    expect(parseCliCwdArg(["OpenAgents", "--folder", "/var"])).toBe("/var")
    expect(parseCliCwdArg(["OpenAgents"])).toBeNull()

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-desktop-cwd-"))
    try {
      expect(canonicalExistingDirectory(tmp)).toBe(fs.realpathSync(tmp))
      expect(canonicalExistingDirectory(path.join(tmp, "missing-dir"))).toBeNull()
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("sanitizes electron-updater HttpError 404s and stack traces so raw headers never hit the UI", () => {
    const raw404 = new Error(
      'Cannot find channel "latest-mac.yml" update info: HttpError: 404 "method: GET url: https://openagents.com/update/api/prod/desktop/openagents/latest-mac.yml"\nHeaders: { "server": "Vercel" }\n    at createHttpError (/app.asar/httpExecutor.js:53:12)'
    )
    const parsed404 = formatUpdaterError(raw404)
    expect(parsed404.missingFeed).toBe(true)
    expect(parsed404.message).not.toContain("Headers:")
    expect(parsed404.message).not.toContain("httpExecutor")

    const netErr = formatUpdaterError(new Error("net::ERR_INTERNET_DISCONNECTED"))
    expect(netErr.missingFeed).toBe(false)
    expect(netErr.message).toBe("Unable to reach update server.")

    const stackErr = formatUpdaterError(new Error("Checksum mismatch Headers: {\"x\":1} at foo (/tmp/a.js:1:1)"))
    expect(stackErr.missingFeed).toBe(false)
    expect(stackErr.message).toBe("Checksum mismatch")
  })
})
