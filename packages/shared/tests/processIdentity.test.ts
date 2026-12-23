import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  captureProcessIdentity,
  doesProcessIdentityMatch,
  isVerifiedProcessAlive,
  killVerifiedProcess,
  killVerifiedProcessGroup,
  parseLinuxProcStatIdentity,
  parsePosixPsIdentityLine,
  readProcessIdentityFileSync,
  writeProcessIdentityFileSync,
  type ProcessIdentity
} from "../src/node/processIdentity.ts"

const tempDirs: Array<string> = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe("processIdentity (#15044)", () => {
  it("parses Linux /proc/<pid>/stat safely even with spaces and parentheses in comm and rejects zombies", () => {
    const fieldsAfterComm = [
      "S", // 3 state
      "100", // 4 ppid
      "4200", // 5 pgrp
      "4200", // 6 session
      "0", // 7 tty_nr
      "-1", // 8 tpgid
      "4194304", // 9 flags
      "12", // 10 minflt
      "0", // 11 cminflt
      "0", // 12 majflt
      "0", // 13 cmajflt
      "5", // 14 utime
      "2", // 15 stime
      "0", // 16 cutime
      "0", // 17 cstime
      "20", // 18 priority
      "0", // 19 nice
      "1", // 20 num_threads
      "0", // 21 itrealvalue
      "987654321", // 22 starttime
      "10485760", // 23 vsize
      "512" // 24 rss
    ].join(" ")

    const statLine = `4242 (coax (worker) #2) ${fieldsAfterComm}\n`
    const parsed = parseLinuxProcStatIdentity(statLine, 4242, 1_700_000_000_000)
    expect(parsed).toEqual({
      pid: 4242,
      pgid: 4200,
      startTimeToken: "linux-ticks:987654321",
      startTimeTicks: "987654321",
      capturedAtMs: 1_700_000_000_000
    })

    const zombieLine = `4242 (coax (worker) #2) Z ${fieldsAfterComm.slice(2)}\n`
    expect(parseLinuxProcStatIdentity(zombieLine, 4242, 1_700_000_000_000)).toBeUndefined()
  })

  it("parses POSIX ps lstart output in UTC and matches cross-runtime Darwin tokens", () => {
    const line = "  7788   7700 S+   Wed Dec 23 06:33:32 2026\n"
    const parsed = parsePosixPsIdentityLine(line, 7788, 12345)
    expect(parsed).toBeDefined()
    expect(parsed?.pid).toBe(7788)
    expect(parsed?.pgid).toBe(7700)
    expect(parsed?.startTimeSec).toBe(1798007612)

    const highResBunToken: ProcessIdentity = {
      pid: 7788,
      pgid: 7700,
      startTimeToken: "darwin-tv:1798007612:868113",
      startTimeSec: 1798007612,
      capturedAtMs: 12340
    }
    expect(doesProcessIdentityMatch(highResBunToken, parsed!)).toBe(true)

    const recycledHighRes: ProcessIdentity = {
      pid: 7788,
      pgid: 7788,
      startTimeToken: "darwin-tv:1798007612:999999",
      startTimeSec: 1798007612,
      capturedAtMs: 12349
    }
    expect(doesProcessIdentityMatch(highResBunToken, recycledHighRes)).toBe(false)
  })

  it("blocks SIGTERM and SIGKILL when OS recycles PID or PGID (simulated PID-reuse negative tests)", () => {
    const signalsDelivered: Array<{ readonly pid: number; readonly signal: NodeJS.Signals | number }> = []
    const original: ProcessIdentity = {
      pid: 55100,
      pgid: 55100,
      startTimeToken: "linux-ticks:100500",
      startTimeTicks: "100500",
      capturedAtMs: 1_000
    }
    const recycledUnrelatedProcess: ProcessIdentity = {
      pid: 55100,
      pgid: 55100,
      startTimeToken: "linux-ticks:100509",
      startTimeTicks: "100509",
      capturedAtMs: 1_050
    }

    const resProc = killVerifiedProcess(original, "SIGKILL", {
      platform: "linux",
      selfPid: 999,
      selfPpid: 1,
      probeIdentity: () => recycledUnrelatedProcess,
      kill: (pid, signal) => {
        signalsDelivered.push({ pid, signal })
      }
    })
    expect(resProc.sent).toBe(false)
    expect(resProc.reason).toBe("pid_reused")
    expect(resProc.liveStartTimeToken).toBe("linux-ticks:100509")
    expect(signalsDelivered).toEqual([])

    const resGroup = killVerifiedProcessGroup(original, "SIGKILL", {
      platform: "linux",
      selfPid: 999,
      selfPpid: 1,
      probeIdentity: () => recycledUnrelatedProcess,
      kill: (pid, signal) => {
        signalsDelivered.push({ pid, signal })
      }
    })
    expect(resGroup.sent).toBe(false)
    expect(resGroup.reason).toBe("pid_reused")
    expect(signalsDelivered).toEqual([])

    // Simulated leader-exited + recycled PGID whose remaining member started AFTER maxMemberStartSec
    const resRecycledOrphanGroup = killVerifiedProcessGroup(
      {
        pid: 60200,
        pgid: 60200,
        startTimeToken: "darwin-sec:1700000100",
        startTimeSec: 1700000100,
        capturedAtMs: 1700000100_000
      },
      "SIGKILL",
      {
        platform: "darwin",
        selfPid: 999,
        selfPpid: 1,
        maxMemberStartSec: 1700000105,
        probeIdentity: () => undefined,
        listGroupMemberStartSecs: () => [1700000120],
        kill: (pid, signal) => {
          if (signal !== 0) {
            signalsDelivered.push({ pid, signal })
          }
        }
      }
    )
    expect(resRecycledOrphanGroup.sent).toBe(false)
    expect(resRecycledOrphanGroup.reason).toBe("pid_reused")
    expect(signalsDelivered).toEqual([])

    // Legitimate orphan grandchild (started at 1700000101 <= maxMemberStartSec 1700000105) IS reaped
    const resLegitOrphanGroup = killVerifiedProcessGroup(
      {
        pid: 60200,
        pgid: 60200,
        startTimeToken: "darwin-sec:1700000100",
        startTimeSec: 1700000100,
        capturedAtMs: 1700000100_000
      },
      "SIGKILL",
      {
        platform: "darwin",
        selfPid: 999,
        selfPpid: 1,
        maxMemberStartSec: 1700000105,
        probeIdentity: () => undefined,
        listGroupMemberStartSecs: () => [1700000101],
        kill: (pid, signal) => {
          if (signal !== 0) {
            signalsDelivered.push({ pid, signal })
          }
        }
      }
    )
    expect(resLegitOrphanGroup.sent).toBe(true)
    expect(resLegitOrphanGroup.reason).toBe("orphan_group_members")
    expect(signalsDelivered).toEqual([{ pid: -60200, signal: "SIGKILL" }])
  })

  it("captures real OS child process identity, persists .identity.json, and terminates verified process group", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-proc-id-"))
    tempDirs.push(dir)
    const idFile = path.join(dir, "port-8093.identity.json")

    const child = spawn("/bin/sh", ["-c", "sleep 30"], {
      detached: true,
      stdio: "ignore"
    })
    expect(child.pid).toBeDefined()
    const pid = child.pid!

    try {
      const identity = captureProcessIdentity(pid)
      expect(identity).toBeDefined()
      expect(identity?.pid).toBe(pid)
      expect(identity?.pgid).toBe(pid)
      expect(isVerifiedProcessAlive(identity!)).toBe(true)

      writeProcessIdentityFileSync(idFile, {
        ...identity!,
        executablePath: "/bin/sh"
      })
      const loaded = readProcessIdentityFileSync(idFile)
      expect(loaded).toBeDefined()
      expect(doesProcessIdentityMatch(identity!, loaded!)).toBe(true)

      // Negative check against a mutated startTimeToken on the live PID: must refuse to kill!
      const forgedStaleIdentity: ProcessIdentity = {
        ...identity!,
        startTimeToken: "darwin-sec:946684800",
        startTimeSec: 946684800,
        startTimeTicks: "1"
      }
      const refused = killVerifiedProcess(forgedStaleIdentity, "SIGKILL")
      expect(refused.sent).toBe(false)
      expect(refused.reason).toBe("pid_reused")
      expect(isVerifiedProcessAlive(identity!)).toBe(true)

      // Real verified kill succeeds and reaps the child
      const killed = killVerifiedProcessGroup(identity!, "SIGKILL")
      expect(killed.sent).toBe(true)
      expect(killed.reason).toBe("verified")

      await new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) {
          resolve()
          return
        }
        child.once("exit", () => resolve())
      })
      expect(isVerifiedProcessAlive(identity!)).toBe(false)
    } finally {
      try {
        process.kill(-pid, "SIGKILL")
      } catch {
        // already dead
      }
    }
  })
})
