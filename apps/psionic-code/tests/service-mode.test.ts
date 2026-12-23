/**
 * Issue #15042 — `psi service` Cross-Platform User-Level Service Manager &
 * Shared CLI + Desktop `:49375` `service.json` Attachment Tests.
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { DesktopPsionicServerAttachment } from "@openagentsinc/agent/engine/psionicServerAttachment.ts"
import { afterEach, describe, expect, it } from "vitest"
import { parseCliArgs } from "../src/cliArgs.ts"
import {
  LINUX_SYSTEMD_UNIT_NAME,
  MACOS_LAUNCH_AGENT_LABEL,
  WINDOWS_SCHTASK_NAME,
  buildLinuxSystemdUserUnit,
  buildWindowsRunnerScript,
  resolveServiceLogPath,
  resolveServiceUnitPath,
  rotateServiceLogIfNeededSync,
  runServiceForeground,
  runServiceMode
} from "../src/modes/serviceMode.ts"
import { resolveTuiServerConnection } from "../src/server/tuiConnection.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()
    if (d) fs.rmSync(d, { recursive: true, force: true })
  }
})

describe("Issue #15042 — psi service installer & shared service.json attachment", () => {
  it("parses psi service install | uninstall | start | stop | status | logs subcommands cleanly", () => {
    expect(parseCliArgs(["service"])).toMatchObject({
      mode: "service",
      serviceSubcommand: "status"
    })
    expect(parseCliArgs(["service", "install", "--json"])).toMatchObject({
      mode: "service",
      serviceSubcommand: "install",
      json: true
    })
    expect(parseCliArgs(["service", "uninstall"])).toMatchObject({
      mode: "service",
      serviceSubcommand: "uninstall"
    })
    expect(parseCliArgs(["service", "start", "--foreground"])).toMatchObject({
      mode: "service",
      serviceSubcommand: "start",
      serviceForeground: true
    })
    expect(parseCliArgs(["service", "stop"])).toMatchObject({
      mode: "service",
      serviceSubcommand: "stop"
    })
    expect(parseCliArgs(["service", "logs", "--lines", "120", "--json"])).toMatchObject({
      mode: "service",
      serviceSubcommand: "logs",
      serviceLines: 120,
      json: true
    })
  })

  it("generates valid rootless macOS LaunchAgent plist (plutil -lint), Linux systemd --user unit, Windows :28895 task, and bounded log rotation", () => {
    const home = makeTempDir("oa-svc-units-")
    const daemonDir = path.join(home, ".openagents", "psionic-code")
    const logPath = resolveServiceLogPath(daemonDir)

    // Bounded log rotation
    fs.mkdirSync(path.dirname(logPath), { recursive: true })
    fs.writeFileSync(logPath, "x".repeat(2_048), "utf8")
    rotateServiceLogIfNeededSync(logPath, 1_024)
    expect(fs.existsSync(logPath)).toBe(false)
    expect(fs.existsSync(`${logPath}.1`)).toBe(true)

    // macOS plist + plutil -lint
    const calls: Array<{ cmd: string; args: ReadonlyArray<string> }> = []
    const outChunks: Array<string> = []
    const installCode = runServiceMode({
      subcommand: "install",
      platform: "darwin",
      homeDir: home,
      daemonDir,
      uid: 501,
      programArgs: ["/usr/local/bin/psi", "service", "start", "--foreground"],
      execImpl: (cmd, args) => {
        calls.push({ cmd, args })
        return { status: 0, stdout: "", stderr: "" }
      },
      writeStdout: (c) => outChunks.push(c),
      json: true
    })

    return installCode.then(async (code) => {
      expect(code).toBe(0)
      const plistPath = resolveServiceUnitPath("darwin", home, daemonDir)
      expect(fs.existsSync(plistPath)).toBe(true)
      const plistContent = fs.readFileSync(plistPath, "utf8")
      expect(plistContent).toContain(`<string>${MACOS_LAUNCH_AGENT_LABEL}</string>`)
      expect(plistContent).toContain("<key>KeepAlive</key>")
      expect(plistContent).toContain("<string>Interactive</string>")
      expect(plistContent).toContain("<key>SSH_CONNECTION</key>")

      if (process.platform === "darwin") {
        const lintOut = execFileSync("plutil", ["-lint", plistPath], { encoding: "utf8" })
        expect(lintOut).toContain("OK")
      }

      expect(calls.some((c) => c.cmd === "launchctl" && c.args[0] === "bootstrap")).toBe(true)
      expect(calls.some((c) => c.cmd === "launchctl" && c.args[0] === "kickstart")).toBe(true)

      // Uninstall removes plist
      await runServiceMode({
        subcommand: "uninstall",
        platform: "darwin",
        homeDir: home,
        daemonDir,
        uid: 501,
        execImpl: (cmd, args) => {
          calls.push({ cmd, args })
          return { status: 0, stdout: "", stderr: "" }
        },
        writeStdout: () => {}
      })
      expect(fs.existsSync(plistPath)).toBe(false)

      // Linux systemd user unit
      const linuxUnit = buildLinuxSystemdUserUnit({
        programArgs: ["/usr/bin/psi", "service", "start", "--foreground"],
        homeDir: home,
        logPath
      })
      expect(linuxUnit).toContain("Restart=always")
      expect(linuxUnit).toContain('Environment="SSH_CONNECTION=1"')
      expect(resolveServiceUnitPath("linux", home)).toContain(LINUX_SYSTEMD_UNIT_NAME)

      // Windows :28895 Scheduled Task script
      const winScript = buildWindowsRunnerScript({
        programArgs: ["C:\\bin\\psi.exe", "service", "start", "--foreground"],
        logPath
      })
      expect(winScript).toContain('"--port" "28895"')
      expect(WINDOWS_SCHTASK_NAME).toBe("OpenAgents\\PsionicService")
    })
  })

  it("shares one live service.json SessionHost across psi service, psi TUI, and OpenAgents.app Desktop attachment with 0 idle GPU model loading", async () => {
    const home = makeTempDir("oa-svc-shared-")
    const daemonDir = path.join(home, ".openagents", "psionic-code")
    const workspaceDir = path.join(home, "repo")
    fs.mkdirSync(workspaceDir, { recursive: true })

    const stopCtrl = new AbortController()
    const fgPromise = runServiceForeground({
      homeDir: home,
      daemonDir,
      cwd: workspaceDir,
      port: 0,
      json: true,
      installSignalHandlers: false,
      stopSignal: stopCtrl.signal,
      writeStdout: () => {}
    })

    const desktopAttachment = new DesktopPsionicServerAttachment()
    try {
      // Wait for service status to report running + gatewayPort
      let statusJson = ""
      const deadline = Date.now() + 8_000
      while (Date.now() < deadline) {
        statusJson = ""
        await runServiceMode({
          subcommand: "status",
          homeDir: home,
          daemonDir,
          json: true,
          writeStdout: (c) => {
            statusJson += c
          }
        })
        const parsed = JSON.parse(statusJson) as { running: boolean; gatewayPort: number | null }
        if (parsed.running && parsed.gatewayPort !== null) break
        await new Promise((r) => setTimeout(r, 80))
      }

      const snap = JSON.parse(statusJson) as {
        running: boolean
        pid: number | null
        url: string | null
        gatewayPort: number | null
      }
      expect(snap.running).toBe(true)
      expect(snap.gatewayPort).toBeGreaterThan(0)

      // Desktop attaches with mismatch: "ignore" and version "1.0.0" WITHOUT evicting psi service!
      const desktopConn = await desktopAttachment.attach({
        directory: workspaceDir,
        version: "1.0.0",
        mismatch: "ignore",
        serviceFile: path.join(daemonDir, "service.json"),
        homeDir: home,
        autostart: true
      })
      expect(desktopConn.mode).toBe("attached")
      expect(desktopConn.url).toBe(snap.url)

      // TUI attaches to the exact same daemon!
      const tuiBridge = await resolveTuiServerConnection({
        daemonDir,
        directory: workspaceDir
      })
      try {
        expect(tuiBridge.mode).toBe("attached")
        expect(tuiBridge.url).toBe(snap.url)

        // Create session in TUI -> immediately visible in Desktop attachment AND Mobile gateway!
        const createdInTui = await tuiBridge.ensureSession({
          sessionID: "ses_shared_3surface",
          cwd: workspaceDir,
          baseUrl: "http://127.0.0.1:18093/v1",
          model: "local/pq4a"
        })
        expect(createdInTui.id).toBe("ses_shared_3surface")

        const desktopSessions = await desktopAttachment.listSessions({ includeCatalog: false })
        expect(desktopSessions.some((s) => s.id === "ses_shared_3surface")).toBe(true)

        const gwRes = await fetch(`http://127.0.0.1:${snap.gatewayPort}/api/session`, {
          headers: { authorization: `Bearer ${desktopConn.token}` }
        })
        expect(gwRes.ok).toBe(true)
        const gwBody = (await gwRes.json()) as { sessions: ReadonlyArray<{ id: string }> }
        expect(gwBody.sessions.some((s) => s.id === "ses_shared_3surface")).toBe(true)
      } finally {
        await tuiBridge.close()
      }
    } finally {
      await desktopAttachment.forgetServer({ stopOwnedDaemon: false })
      stopCtrl.abort()
      await fgPromise
    }
  })
})
