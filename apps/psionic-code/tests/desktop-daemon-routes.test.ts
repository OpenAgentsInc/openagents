import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { handleDaemonCommandRequest } from "../src/server/commandRoutes.ts"
import { FenixDaemonService } from "../src/server/fenixRoutes.ts"
import { handleDaemonPluginRequest } from "../src/server/pluginRoutes.ts"

const tempDirs: string[] = []

function makeTempHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-desktop-daemon-routes-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Desktop Daemon Routes — /api/plugins, /api/commands, /api/fenix (TD-1 #15150)", () => {
  it("gates /api/commands strictly by trust-ledger plugin enablement and dispatches server-side", async () => {
    const homeDir = makeTempHome()

    // 1. Default state: /plugins and /exit present, /tbench hidden (opt-in plugin off by default)
    const defaultRes = await handleDaemonCommandRequest(new Request("http://127.0.0.1/api/commands"), { homeDir })
    expect(defaultRes?.status).toBe(200)
    const defaultJson = (await defaultRes!.json()) as {
      schema: string
      bareModelMode: boolean
      commands: Array<{ id: string }>
    }
    expect(defaultJson.schema).toBe("openagents.desktop.commands.v1")
    expect(defaultJson.bareModelMode).toBe(false)
    expect(defaultJson.commands.map((c) => c.id)).toContain("plugins")
    expect(defaultJson.commands.map((c) => c.id)).toContain("exit")
    expect(defaultJson.commands.map((c) => c.id)).not.toContain("tbench")

    // 2. Dispatching /tbench while disabled returns 403
    const deniedRes = await handleDaemonCommandRequest(
      new Request("http://127.0.0.1/api/commands/dispatch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ command: "/tbench" })
      }),
      { homeDir }
    )
    expect(deniedRes?.status).toBe(403)

    // 3. Enable psionic/oa-tbench via /api/plugins/toggle -> /tbench appears and dispatches
    const toggleRes = await handleDaemonPluginRequest(
      new Request("http://127.0.0.1/api/plugins/toggle", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pluginId: "psionic/oa-tbench", enabled: true })
      }),
      { homeDir }
    )
    expect(toggleRes?.status).toBe(200)

    const filteredRes = await handleDaemonCommandRequest(
      new Request("http://127.0.0.1/api/commands?q=tb"),
      { homeDir }
    )
    const filteredJson = (await filteredRes!.json()) as { commands: Array<{ id: string }> }
    expect(filteredJson.commands.map((c) => c.id)).toEqual(["tbench"])

    const okDispatch = await handleDaemonCommandRequest(
      new Request("http://127.0.0.1/api/commands/dispatch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ command: "/tbench interleaved-vigenere" })
      }),
      { homeDir }
    )
    expect(okDispatch?.status).toBe(200)
    const okJson = (await okDispatch!.json()) as { ok: boolean; id: string; action: string; args: string }
    expect(okJson).toMatchObject({
      ok: true,
      id: "tbench",
      action: "open_tbench",
      args: "interleaved-vigenere"
    })

    // 4. Bare Model Mode (disable-all) leaves only irreducible kernel commands (/plugins, /exit)
    await handleDaemonPluginRequest(
      new Request("http://127.0.0.1/api/plugins/disable-all", { method: "POST" }),
      { homeDir }
    )
    const bareRes = await handleDaemonCommandRequest(new Request("http://127.0.0.1/api/commands"), { homeDir })
    const bareJson = (await bareRes!.json()) as {
      bareModelMode: boolean
      commands: Array<{ id: string }>
    }
    expect(bareJson.bareModelMode).toBe(true)
    expect(bareJson.commands.map((c) => c.id)).toEqual(["plugins", "exit"])
  })

  it("executes Fenix CoW status, cow demo, diff, and reset over /api/fenix/*", async () => {
    const svc = new FenixDaemonService({
      cwd: process.cwd(),
      baseFiles: { "README.md": "# Base\n" }
    })

    const st0Res = await svc.handleRequest(new Request("http://127.0.0.1/api/fenix/status"))
    expect(st0Res?.status).toBe(200)
    const st0 = (await st0Res!.json()) as { hasDirtyOverlay: boolean; addedCount: number }
    expect(st0.hasDirtyOverlay).toBe(false)
    expect(st0.addedCount).toBe(0)

    const cowRes = await svc.handleRequest(
      new Request("http://127.0.0.1/api/fenix/command", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ command: "cow demo" })
      })
    )
    expect(cowRes?.status).toBe(200)
    const cowJson = (await cowRes!.json()) as {
      ok: boolean
      diffAdded: number
      patch: string
      status: { hasDirtyOverlay: boolean; addedCount: number }
    }
    expect(cowJson.ok).toBe(true)
    expect(cowJson.diffAdded).toBeGreaterThanOrEqual(4)
    expect(cowJson.patch).toContain("notes/fenix-cow-demo.md")
    expect(cowJson.status.hasDirtyOverlay).toBe(true)
    expect(cowJson.status.addedCount).toBe(1)

    const resetRes = await svc.handleRequest(
      new Request("http://127.0.0.1/api/fenix/command", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ command: "reset repo" })
      })
    )
    expect(resetRes?.status).toBe(200)
    const resetJson = (await resetRes!.json()) as {
      ok: boolean
      status: { hasDirtyOverlay: boolean; addedCount: number }
    }
    expect(resetJson.ok).toBe(true)
    expect(resetJson.status.hasDirtyOverlay).toBe(false)
    expect(resetJson.status.addedCount).toBe(0)
  })
})
