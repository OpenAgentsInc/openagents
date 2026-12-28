import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { BUILTIN_COMMANDS } from "../../contracts/command.ts"
import { runModelsCli } from "../../modes/setup/onboardingAndModelsCli.ts"
import { needsFirstRunOnboarding } from "../../modes/setup/typesAndProgress.ts"
import { saveStoredPreferences } from "../../chat/preferences.ts"
import {
  controlDaemonLocalJob,
  isHeadlessOrSshEnv,
  resolveActiveDaemonEndpoint,
  startDaemonCloudAuth,
  streamDaemonLocalJobEvents
} from "../daemonSetupClient.ts"

const tempDirs: Array<string> = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("M1c (#15122) Surface 2 — CLI / TUI Daemon Setup, SSH Device Flow & Quickstart Attach", () => {
  it("detects SSH and headless Linux sessions without hanging on browser launches", () => {
    expect(isHeadlessOrSshEnv({ SSH_CONNECTION: "10.0.0.1 54321 10.0.0.2 22" }, "darwin")).toBe(true)
    expect(isHeadlessOrSshEnv({ SSH_TTY: "/dev/pts/1" }, "darwin")).toBe(true)
    expect(isHeadlessOrSshEnv({}, "linux")).toBe(true)
    expect(isHeadlessOrSshEnv({ DISPLAY: ":0" }, "linux")).toBe(false)
    expect(isHeadlessOrSshEnv({}, "darwin")).toBe(false)
  })

  it("honors firstRunSkipped in needsFirstRunOnboarding and registers /local-models alias", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-m1c-prefs-"))
    tempDirs.push(tmpHome)

    expect(needsFirstRunOnboarding({ homeDir: tmpHome, env: {}, isTty: true })).toBe(true)
    saveStoredPreferences({ firstRunSkipped: true }, tmpHome)
    expect(needsFirstRunOnboarding({ homeDir: tmpHome, env: {}, isTty: true })).toBe(false)

    const modelsCmd = BUILTIN_COMMANDS.find((c) => c.name === "models")
    expect(modelsCmd?.aliases).toContain("local-models")
  })

  it("attaches to active daemon local-models job via SSE and synchronizes Pause/Resume + RFC 8628 start", async () => {
    const tmpDaemonDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-m1c-daemon-"))
    tempDirs.push(tmpDaemonDir)
    const token = "tok_test_m1c_daemon"
    const actionsSeen: Array<string> = []

    const srv = http.createServer((req, res) => {
      if (req.headers.authorization !== `Bearer ${token}`) {
        res.writeHead(401).end()
        return
      }
      if (req.url === "/api/health") {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ ok: true }))
        return
      }
      if (req.url === "/api/setup/status") {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(
          JSON.stringify({
            configured: false,
            firstRunSkipped: false,
            cloudAuthenticated: false,
            localReady: false,
            activeProvider: "openagents",
            activeModel: "psionic/zeratul",
            recommendedPath: "local",
            activeJob: {
              jobId: "job_live_1",
              status: "running",
              stage: "models",
              percent: 42,
              transferredBytes: 420_000_000,
              totalBytes: 1_000_000_000,
              speedBytesPerSec: 125_829_120,
              etaSeconds: 5
            }
          })
        )
        return
      }
      if (req.url === "/api/auth/cloud/start" && req.method === "POST") {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(
          JSON.stringify({
            attempt: {
              attemptId: "att_dev_1",
              method: "device_code",
              status: "pending",
              verificationUri: "https://openagents.com/device",
              userCode: "ABCD-EFGH",
              pollIntervalSeconds: 2,
              expiresInSeconds: 300
            }
          })
        )
        return
      }
      if (req.url?.startsWith("/api/local-models/jobs/job_live_1/") && req.method === "POST") {
        actionsSeen.push(req.url.split("/").pop()!)
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ ok: true }))
        return
      }
      if (req.url?.startsWith("/api/local-models/jobs/stream")) {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" })
        res.write(
          `data: ${JSON.stringify({
            job: {
              jobId: "job_live_1",
              status: "running",
              stage: "models",
              percent: 75,
              transferredBytes: 750_000_000,
              totalBytes: 1_000_000_000,
              speedBytesPerSec: 150_000_000,
              etaSeconds: 2
            }
          })}\n\n`
        )
        res.write(
          `data: ${JSON.stringify({
            job: {
              jobId: "job_live_1",
              status: "completed",
              stage: "ready",
              percent: 100,
              transferredBytes: 1_000_000_000,
              totalBytes: 1_000_000_000,
              speedBytesPerSec: 150_000_000,
              etaSeconds: 0
            }
          })}\n\n`
        )
        res.end()
        return
      }
      res.writeHead(404).end()
    })

    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()))
    const addr = srv.address() as { readonly port: number }
    fs.writeFileSync(
      path.join(tmpDaemonDir, "service.json"),
      JSON.stringify({ url: `http://127.0.0.1:${addr.port}`, token, pid: process.pid, version: "0.7.0" })
    )

    try {
      const ep = await resolveActiveDaemonEndpoint({ daemonDir: tmpDaemonDir, env: {} })
      expect(ep).toBeDefined()

      const devAttempt = await startDaemonCloudAuth(ep!, { method: "device_code", openBrowser: false })
      expect(devAttempt?.userCode).toBe("ABCD-EFGH")

      expect(await controlDaemonLocalJob(ep!, "job_live_1", "pause")).toBe(true)
      expect(await controlDaemonLocalJob(ep!, "job_live_1", "resume")).toBe(true)
      expect(actionsSeen).toEqual(["pause", "resume"])

      const seenPercents: Array<number> = []
      const finalJob = await streamDaemonLocalJobEvents(ep!, "job_live_1", (j) => seenPercents.push(j.percent))
      expect(seenPercents).toEqual([75, 100])
      expect(finalJob?.status).toBe("completed")

      let outBuf = ""
      const code = await runModelsCli({
        subcommand: "quickstart",
        daemonDir: tmpDaemonDir,
        env: {},
        writeOut: (c) => {
          outBuf += c
        },
        writeErr: () => {}
      })
      expect(code).toBe(0)
      expect(outBuf).toContain("Attaching to active local-models job job_live_1")
      expect(outBuf).toContain("Local runtime & weights ready")
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()))
    }
  })
})
