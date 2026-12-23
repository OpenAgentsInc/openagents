import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"
import {
  resolveDaemonSelfSpawnCommand,
  runDaemonCliCommand
} from "../src/server/client.ts"
import {
  getDaemonStateFilePath,
  readDaemonStateFile,
  writeDaemonStateFile
} from "../src/server/server.ts"
import { DAEMON_SCHEMA_VERSION } from "../src/server/types.ts"

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(TEST_DIR, "..")
const CLI_ENTRY = path.resolve(APP_DIR, "src/cli.ts")

const tempDirs: Array<string> = []
const spawnedPids: Array<number> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function runCli(args: ReadonlyArray<string>): {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
} {
  try {
    const stdout = execFileSync("bun", ["--conditions=development", CLI_ENTRY, ...args], {
      cwd: APP_DIR,
      encoding: "utf8",
      timeout: 15_000,
      stdio: ["ignore", "pipe", "pipe"]
    })
    return { code: 0, stdout, stderr: "" }
  } catch (err) {
    const execErr = err as {
      readonly status?: number | null
      readonly stdout?: string | Buffer
      readonly stderr?: string | Buffer
    }
    return {
      code: execErr.status ?? 1,
      stdout: typeof execErr.stdout === "string" ? execErr.stdout : execErr.stdout?.toString("utf8") ?? "",
      stderr: typeof execErr.stderr === "string" ? execErr.stderr : execErr.stderr?.toString("utf8") ?? ""
    }
  }
}

async function captureStdio(fn: () => Promise<number>): Promise<{
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}> {
  let stdout = ""
  let stderr = ""
  const origOut = process.stdout.write.bind(process.stdout)
  const origErr = process.stderr.write.bind(process.stderr)
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
    return true
  }) as typeof process.stdout.write
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
    return true
  }) as typeof process.stderr.write
  try {
    const code = await fn()
    return { code, stdout, stderr }
  } finally {
    process.stdout.write = origOut
    process.stderr.write = origErr
  }
}

afterEach(() => {
  while (spawnedPids.length > 0) {
    const pid = spawnedPids.pop()!
    try {
      process.kill(pid, "SIGKILL")
    } catch {
      // Already exited
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    const state = readDaemonStateFile(dir)
    if (state?.pid) {
      try {
        process.kill(state.pid, "SIGKILL")
      } catch {
        // Already exited
      }
    }
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("daemon CLI lifecycle — background detach and stale service.json cleanup", () => {
  it("resolves self-spawn command for compiled Bun binaries and script interpreters", () => {
    expect(
      resolveDaemonSelfSpawnCommand({
        execPath: "/usr/local/bin/psionic-code",
        argv: ["bun", "/$bunfs/root/psionic-code", "daemon", "start"]
      })
    ).toEqual({
      command: "/usr/local/bin/psionic-code",
      argsPrefix: []
    })

    expect(
      resolveDaemonSelfSpawnCommand({
        execPath: "C:\\bin\\psionic-code.exe",
        argv: ["bun", "B:\\~BUN\\root\\psionic-code.exe", "daemon", "start"]
      })
    ).toEqual({
      command: "C:\\bin\\psionic-code.exe",
      argsPrefix: []
    })

    expect(
      resolveDaemonSelfSpawnCommand({
        execPath: "/opt/homebrew/bin/bun",
        execArgv: ["--conditions=development"],
        argv: ["/opt/homebrew/bin/bun", "/repo/apps/psionic-code/src/cli.ts", "daemon", "start"],
        fileExists: (p) => p === "/repo/apps/psionic-code/src/cli.ts"
      })
    ).toEqual({
      command: "/opt/homebrew/bin/bun",
      argsPrefix: ["--conditions=development", "/repo/apps/psionic-code/src/cli.ts"]
    })
  })

  it("detaches daemon start in background, reports running status, and stops cleanly", () => {
    const daemonDir = makeTempDir("oa-daemon-detach-")

    const startRes = runCli(["daemon", "start", "--daemon-dir", daemonDir])
    expect(startRes.code).toBe(0)
    expect(startRes.stderr).toBe("")
    expect(startRes.stdout).toMatch(
      /Psionic Code daemon started on http:\/\/127\.0\.0\.1:\d+ \(pid \d+, state: .*service\.json\)\./
    )

    const state = readDaemonStateFile(daemonDir)
    expect(state).toBeDefined()
    if (state) spawnedPids.push(state.pid)

    // Starting again when already healthy prints already-running and exits 0
    const startAgain = runCli(["daemon", "start", "--daemon-dir", daemonDir])
    expect(startAgain.code).toBe(0)
    expect(startAgain.stdout).toContain("Psionic Code daemon is already running at")

    // Status reports running
    const statusRes = runCli(["daemon", "status", "--daemon-dir", daemonDir])
    expect(statusRes.code).toBe(0)
    expect(statusRes.stdout).toContain("Daemon running at http://127.0.0.1:")

    // Stop shuts down the background daemon cleanly and removes service.json
    const stopRes = runCli(["daemon", "stop", "--daemon-dir", daemonDir])
    expect(stopRes.code).toBe(0)
    expect(stopRes.stderr).toBe("")
    expect(stopRes.stdout).toContain("Stopped Psionic Code daemon at http://127.0.0.1:")
    expect(readDaemonStateFile(daemonDir)).toBeUndefined()

    // Status after stop reports stopped
    const statusAfter = runCli(["daemon", "status", "--daemon-dir", daemonDir])
    expect(statusAfter.code).toBe(0)
    expect(statusAfter.stdout).toContain("Daemon status: stopped")
  }, 20_000)

  it("removes stale service.json and exits 0 without raw fetch errors on daemon stop", async () => {
    const daemonDir = makeTempDir("oa-daemon-stale-")
    const deadPid = 999_999
    writeDaemonStateFile(daemonDir, {
      schemaVersion: DAEMON_SCHEMA_VERSION,
      pid: deadPid,
      host: "127.0.0.1",
      port: 1,
      url: "http://127.0.0.1:1",
      token: "stale-token-text",
      version: "0.6.0-rc.14",
      startedAt: new Date().toISOString()
    })
    const statePath = getDaemonStateFilePath(daemonDir)
    expect(fs.existsSync(statePath)).toBe(true)

    const stopRes = await captureStdio(() =>
      runDaemonCliCommand({ action: "stop", daemonDir })
    )
    expect(stopRes.code).toBe(0)
    expect(stopRes.stderr).toBe("")
    expect(stopRes.stdout).toBe(
      "Psionic Code daemon is not running (removed stale state file).\n"
    )
    expect(fs.existsSync(statePath)).toBe(false)

    // Verify JSON mode + CLI binary path with stale state file as well
    writeDaemonStateFile(daemonDir, {
      schemaVersion: DAEMON_SCHEMA_VERSION,
      pid: deadPid,
      host: "127.0.0.1",
      port: 1,
      url: "http://127.0.0.1:1",
      token: "stale-token-json",
      version: "0.6.0-rc.14",
      startedAt: new Date().toISOString()
    })
    expect(fs.existsSync(statePath)).toBe(true)

    const cliStopJson = runCli(["daemon", "stop", "--daemon-dir", daemonDir, "--json"])
    expect(cliStopJson.code).toBe(0)
    expect(cliStopJson.stderr).toBe("")
    expect(cliStopJson.stderr).not.toContain("Unable to connect")
    expect(JSON.parse(cliStopJson.stdout)).toEqual({
      stopped: true,
      staleStateFileRemoved: true,
      url: "http://127.0.0.1:1"
    })
    expect(fs.existsSync(statePath)).toBe(false)
  })
})
