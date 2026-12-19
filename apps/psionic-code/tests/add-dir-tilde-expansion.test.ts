import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  addSessionDirectory,
  canonicalizeDirForSession,
  removeSessionDirectory
} from "../src/chat/toolSurfaceAssembler.ts"
import { ChatSession } from "../src/chat/session.ts"
import { PsionicDaemonServer, resolveTuiServerConnection } from "../src/server/index.ts"
import { connectTuiClientSession } from "../src/tui/clientSession.ts"
import { createUiEffectRunner } from "../src/tui/uiEffectRunner.ts"

const tempDirs: Array<string> = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Tilde (~) home directory expansion in /add-dir and workspace directory helpers", () => {
  it("expands ~ and ~/... against os.homedir() instead of joining under cwd", () => {
    const cwd = makeTempDir("oa-tilde-cwd-")
    const realHome = fs.realpathSync(os.homedir())
    const additionalDirs: Array<string> = []

    const added = addSessionDirectory(cwd, additionalDirs, "~")
    expect(added.ok).toBe(true)
    expect(added.path).toBe(realHome)
    expect(additionalDirs).toEqual([realHome])

    expect(canonicalizeDirForSession(cwd, "~")).toBe(realHome)
    expect(removeSessionDirectory(cwd, additionalDirs, "~")).toBe(true)
    expect(additionalDirs).toEqual([])

    const missingSub = addSessionDirectory(cwd, additionalDirs, "~/__oa_nonexistent_tilde_dir__")
    expect(missingSub.ok).toBe(false)
    expect(missingSub.error).toContain(path.join(path.resolve(os.homedir()), "__oa_nonexistent_tilde_dir__"))
    expect(missingSub.error).not.toContain(path.join(cwd, "~"))
  })

  it("expands ~ in ChatSession /add-dir and thin-client HTTP daemon /add-dir", async () => {
    const tmpDir = makeTempDir("oa-tilde-session-")
    const daemonDir = path.join(tmpDir, "daemon")
    const wsDir = path.join(tmpDir, "ws")
    fs.mkdirSync(wsDir, { recursive: true })
    const realHome = fs.realpathSync(os.homedir())

    const session = new ChatSession(
      {
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "local/pq4a"
      },
      undefined,
      [],
      "local",
      undefined,
      [],
      wsDir,
      undefined,
      { decisionSettings: { enabled: false }, loadSettingsPermissions: false }
    )
    const directAction = session.handleInput("/add-dir ~")
    expect(directAction.kind).toBe("output")
    if (directAction.kind === "output") {
      expect(directAction.text).toContain(`Authorized additional workspace directory: ${realHome}`)
    }
    expect(session.getAdditionalDirs()).toContain(realHome)

    // Thin-client over real HTTP daemon (getRawSession === undefined)
    const daemon = new PsionicDaemonServer({
      daemonDir,
      port: 0,
      defaultEndpoint: {
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "local/pq4a"
      },
      defaultSessionOptions: {
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false
      }
    })
    const uiEffectRunner = createUiEffectRunner({ onError: () => {} })
    let bridge: Awaited<ReturnType<typeof resolveTuiServerConnection>> | undefined
    try {
      const state = await daemon.start()
      bridge = await resolveTuiServerConnection({
        server: state.url,
        token: state.token,
        directory: wsDir
      })
      const controller = await connectTuiClientSession({
        uiEffectRunner,
        cwd: wsDir,
        endpoint: {
          provider: "psionic-pq4a",
          protocol: "openai",
          baseUrl: "http://127.0.0.1:8093/v1",
          model: "local/pq4a"
        },
        catalog: [],
        mode: "local",
        reasoningEffort: "medium",
        trustedWorkspace: true,
        serverBridge: bridge
      })

      const res = controller.handleInput("/add-dir ~")
      expect(res.kind).toBe("output")
      if (res.kind === "output") {
        expect(res.text).toContain(`Authorized additional workspace directory: ${realHome}`)
      }
      expect(controller.getAdditionalDirs()).toContain(realHome)

      const badRes = controller.handleInput("/add-dir ~/__oa_nonexistent_tilde_dir__")
      expect(badRes.kind).toBe("output")
      if (badRes.kind === "output") {
        expect(badRes.text).toContain(path.join(path.resolve(os.homedir()), "__oa_nonexistent_tilde_dir__"))
        expect(badRes.text).not.toContain(path.join(wsDir, "~"))
      }
    } finally {
      await uiEffectRunner.disposeAll()
      await bridge?.close()
      await daemon.stop()
    }
  })
})
