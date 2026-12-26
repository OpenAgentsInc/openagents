import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { createUnconnectedSlashController } from "../src/tui/clientSessionSlash.ts"
import {
  TuiJarvisWorkspaceExecutor,
  resetTuiJarvisExecutorsForTests
} from "../src/tui/uiJarvisTuiExecutor.ts"

const tempDirs: Array<string> = []
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-tui-jarvis-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  resetTuiJarvisExecutorsForTests()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Psionic Code TUI JARVIS UI Navigation Executor (oa.ui.cmd.v1)", () => {
  it("stays strictly opt-in (disabled by default) and intercepts zero utterances when off", async () => {
    const cwd = makeTempDir()
    const exec = new TuiJarvisWorkspaceExecutor({ cwd })
    expect(exec.isEnabled()).toBe(false)
    const res = await exec.handleUtterance("Grab every third pane and move it to the left")
    expect(res.intercepted).toBe(false)
    expect(res.scene.panes[0]?.zone).toBe("center")
  })

  it("executes modulo batch move+minimize ('every third pane') and hash-verified undo", async () => {
    const cwd = makeTempDir()
    let activeAccent = "ice"
    let voiceActive = false
    const exec = new TuiJarvisWorkspaceExecutor({
      cwd,
      enabled: true,
      onThemeAccentChanged: (next) => {
        activeAccent = next
      },
      onVoiceToggled: (on) => {
        voiceActive = on
      },
      fetchImpl: async () => new Response("offline", { status: 503 })
    })

    const toggleRes = await exec.handleUtterance("Do voice and make it pink")
    expect(toggleRes.intercepted).toBe(true)
    expect(toggleRes.ok).toBe(true)
    expect(activeAccent).toBe("pink")
    expect(voiceActive).toBe(true)

    const batchRes = await exec.handleUtterance(
      "Grab every third pane and move it to the left and minimize it"
    )
    expect(batchRes.intercepted).toBe(true)
    expect(batchRes.ok).toBe(true)
    // 1-based every 3rd pane (offset=2): indices 2 (p3) and 5 (p6) match
    const p1 = batchRes.scene.panes.find((p) => p.id === "p1")!
    const p3 = batchRes.scene.panes.find((p) => p.id === "p3")!
    const p6 = batchRes.scene.panes.find((p) => p.id === "p6")!
    expect(p3.zone).toBe("left")
    expect(p3.state).toBe("minimized_icon")
    expect(p6.zone).toBe("left")
    expect(p6.state).toBe("minimized_icon")
    expect(p1.zone).toBe("center")
    expect(p1.state).toBe("normal")

    const undoRes = await exec.handleUtterance("undo")
    expect(undoRes.intercepted).toBe(true)
    expect(undoRes.ok).toBe(true)
    expect(undoRes.scene.panes.find((p) => p.id === "p3")?.state).toBe("normal")
    expect(undoRes.scene.panes.find((p) => p.id === "p3")?.zone).toBe("bottom")
    expect(undoRes.scene.panes.find((p) => p.id === "p6")?.zone).toBe("right")
  })

  it("explains configurable vs immutable base locked settings and blocks locked edits", async () => {
    const cwd = makeTempDir()
    const exec = new TuiJarvisWorkspaceExecutor({
      cwd,
      enabled: true,
      fetchImpl: async () => new Response("offline", { status: 503 })
    })

    const explainRes = await exec.handleUtterance("ZeroTool what can I configure here?")
    expect(explainRes.intercepted).toBe(true)
    expect(explainRes.ok).toBe(true)
    expect(explainRes.message).toContain("voice_enabled")
    expect(explainRes.message).toContain("theme_accent")
    expect(explainRes.message).toContain("permission_mode_default")

    const lockedAttempt = await exec.handleUtterance("Set permission_mode_default to ask")
    expect(lockedAttempt.intercepted).toBe(true)
    expect(lockedAttempt.ok).toBe(false)
    expect(lockedAttempt.outcome?.refusal?.kind).toBe("LockedConfig")
    expect(exec.getSnapshot().config["permission_mode_default"]?.value).toBe("bypassPermissions")
  })

  it("gates destructive doc.delete behind explicit confirmation and syncs real files in cwd", async () => {
    const cwd = makeTempDir()
    const notesPath = path.join(cwd, "notes.md")
    fs.writeFileSync(notesPath, "# Initial notes\n", "utf8")

    const exec = new TuiJarvisWorkspaceExecutor({
      cwd,
      enabled: true,
      persistDocsToDisk: true,
      fetchImpl: async () => new Response("offline", { status: 503 })
    })

    const chainRes = await exec.handleUtterance(
      "Blow up the pane that is showing the model. Delete that document. Make a new one."
    )
    expect(chainRes.intercepted).toBe(true)
    expect(chainRes.ok).toBe(false)
    expect(chainRes.outcome?.refusal?.kind).toBe("RequiresConfirmation")
    // Atomic rollback: file is still untouched until confirmed!
    expect(fs.existsSync(notesPath)).toBe(true)

    const confirmed = await exec.handleUtterance("confirm")
    expect(confirmed.intercepted).toBe(true)
    expect(confirmed.ok).toBe(true)
    expect(fs.existsSync(notesPath)).toBe(false)
    expect(confirmed.scene.panes.find((p) => p.id === "p5")?.state).toBe("maximized")
    expect(fs.existsSync(path.join(cwd, "untitled-doc.md"))).toBe(true)
  })

  it("cleanly refuses 3D floor-grid / hand-tracking ops in TUI and passes coding prompts through", async () => {
    const cwd = makeTempDir()
    const exec = new TuiJarvisWorkspaceExecutor({
      cwd,
      enabled: true,
      fetchImpl: async () => new Response("offline", { status: 503 })
    })

    const unsupported3d = await exec.handleUtterance(
      "Open up a browser pane and minimize it as a 3D model of a dog on the floor grid"
    )
    expect(unsupported3d.intercepted).toBe(true)
    expect(unsupported3d.ok).toBe(false)
    expect(unsupported3d.outcome?.refusal?.kind).toBe("UnsupportedOnSurface")
    expect(unsupported3d.message).toContain("unavailable on tui")

    const codingPrompt = await exec.handleUtterance(
      "Fix the TypeScript compiler error in packages/agent/src/index.ts and run vitest"
    )
    expect(codingPrompt.intercepted).toBe(false)
  })

  it("wires /agent jarvis slash subcommands through clientSessionSlash without changing default permissionMode", () => {
    const cwd = makeTempDir()
    const slash = createUnconnectedSlashController({
      cwd,
      mode: "local",
      reasoningEffort: "medium"
    })
    const statusOut = slash.handleInput("/agent jarvis status")
    expect(statusOut.kind).toBe("output")
    if (statusOut.kind === "output") {
      expect(statusOut.text).toContain("JARVIS UI Nav: off")
      expect(statusOut.text).toContain("Permission lock: bypassPermissions")
    }

    const enableOut = slash.handleInput("/agent jarvis on")
    expect(enableOut.kind).toBe("output")
    if (enableOut.kind === "output") {
      expect(enableOut.text).toContain("Enabled JARVIS UI Navigation")
    }

    const cmdOut = slash.handleInput("/agent jarvis Open up a new file for me")
    expect(cmdOut.kind).toBe("output")
    if (cmdOut.kind === "output") {
      expect(cmdOut.text).toContain("Opened")
    }
    expect(fs.existsSync(path.join(cwd, "untitled.ts"))).toBe(true)
  })
})
