import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  buildHostResourcesSnapshot,
  buildPublicHealthProjection,
  DEFAULT_HOST_MEMORY_HYSTERESIS,
  evaluateMemoryPressureWithPsi,
  filterVerifiedProcessFootprints,
  MAX_HOST_RESOURCE_PROCESSES,
  MAX_HOST_RESOURCE_QUOTA_WINDOWS,
  parseLinuxMemoryPsi,
  sampleLinuxMemoryPsi,
  TrackedProcessIdentityRegistry,
  verifyTrackedProcessIdentity,
  type HostMemoryGuardSnapshot,
  type ProcessStartTimeIdentity,
  type RawHostMemorySample
} from "../hostMemoryPressure.ts"
import {
  computeGateCommandSha256,
  CronScheduler,
  DEFAULT_DURABLE_CRON_REL_PATH,
  isGateCommandHashValid
} from "../scheduler.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe("#15068 — (pid, startTime) PID-reuse verification guard", () => {
  it("accepts matching (pid, startTimeToken) and rejects reused or dead PIDs", () => {
    const liveTable = new Map<number, { pgid: number; startTimeToken: string }>([
      [1234, { pgid: 1234, startTimeToken: "darwin-tv:1700000000:100" }],
      [5678, { pgid: 5678, startTimeToken: "darwin-tv:1700009999:999" }]
    ])

    const deps = {
      probeIdentity: (pid: number) => {
        const hit = liveTable.get(pid)
        if (!hit) return undefined
        return {
          pid,
          pgid: hit.pgid,
          startTimeToken: hit.startTimeToken,
          capturedAtMs: 1_000
        }
      }
    }

    const okCheck = verifyTrackedProcessIdentity(
      { pid: 1234, startTimeToken: "darwin-tv:1700000000:100" },
      deps
    )
    expect(okCheck.verified).toBe(true)
    expect(okCheck.reason).toBe("matched")

    const reusedCheck = verifyTrackedProcessIdentity(
      { pid: 5678, startTimeToken: "darwin-tv:1700000001:50" },
      deps
    )
    expect(reusedCheck.verified).toBe(false)
    expect(reusedCheck.reason).toBe("pid_reused")

    const deadCheck = verifyTrackedProcessIdentity(
      { pid: 9999, startTimeToken: "darwin-tv:1700000000:0" },
      deps
    )
    expect(deadCheck.verified).toBe(false)
    expect(deadCheck.reason).toBe("not_running")

    const expected = new Map<number, ProcessStartTimeIdentity>([
      [1234, { pid: 1234, startTimeToken: "darwin-tv:1700000000:100" }],
      [5678, { pid: 5678, startTimeToken: "darwin-tv:1700000001:50" }],
      [9999, { pid: 9999, startTimeToken: "darwin-tv:1700000000:0" }]
    ])

    const filtered = filterVerifiedProcessFootprints(
      [
        { pid: 1234, physFootprintBytes: 256 * 1024 * 1024 },
        { pid: 5678, physFootprintBytes: 900 * 1024 * 1024 },
        { pid: 9999, physFootprintBytes: 128 * 1024 * 1024 }
      ],
      expected,
      deps
    )

    expect(filtered.verified).toEqual([
      {
        pid: 1234,
        physFootprintBytes: 256 * 1024 * 1024,
        startTimeToken: "darwin-tv:1700000000:100"
      }
    ])
    expect(filtered.totalFootprintBytes).toBe(256 * 1024 * 1024)
    expect(filtered.rejected.map((r) => [r.pid, r.reason])).toEqual([
      [5678, "pid_reused"],
      [9999, "not_running"]
    ])
  })

  it("drops reused PIDs across polling ticks in TrackedProcessIdentityRegistry", () => {
    let token = "linux-stat:1000"
    const deps = {
      probeIdentity: (pid: number) => ({
        pid,
        pgid: pid,
        startTimeToken: token,
        capturedAtMs: 1_000
      })
    }
    const registry = new TrackedProcessIdentityRegistry()
    const baseSample: RawHostMemorySample = {
      rawKernelLevel: 1,
      totalMemoryBytes: 16 * 1024 ** 3,
      totalFootprintBytes: 512 * 1024 ** 2,
      processes: [{ pid: 4242, physFootprintBytes: 512 * 1024 ** 2 }],
      source: "darwin_libproc_ffi",
      sampledAtMs: 1_000
    }

    const first = registry.reconcileSample(baseSample, deps)
    expect(first.processes).toHaveLength(1)
    expect(first.totalFootprintBytes).toBe(512 * 1024 ** 2)

    // Same PID now has a different kernel startTimeToken (PID reuse)
    token = "linux-stat:9999"
    const second = registry.reconcileSample(baseSample, deps)
    expect(second.processes).toHaveLength(0)
    expect(second.totalFootprintBytes).toBe(0)
  })
})

describe("#15068 — Linux /proc/pressure/memory PSI parser", () => {
  it("parses some and full PSI rows including avg10/avg60/avg300/total", () => {
    const raw = [
      "some avg10=12.45 avg60=6.20 avg300=1.05 total=987654",
      "full avg10=3.50 avg60=1.10 avg300=0.25 total=12345"
    ].join("\n")

    const parsed = parseLinuxMemoryPsi(raw)
    expect(parsed.some).toEqual({
      avg10: 12.45,
      avg60: 6.2,
      avg300: 1.05,
      total: 987654
    })
    expect(parsed.full).toEqual({
      avg10: 3.5,
      avg60: 1.1,
      avg300: 0.25,
      total: 12345
    })
  })

  it("ignores malformed or empty PSI output and returns undefined on non-Linux", () => {
    expect(parseLinuxMemoryPsi("")).toEqual({})
    expect(parseLinuxMemoryPsi("some malformed=oops\nfull avg10=notanumber")).toEqual({})
    expect(sampleLinuxMemoryPsi({ platform: "darwin" })).toBeUndefined()

    const sampled = sampleLinuxMemoryPsi({
      platform: "linux",
      readFileSync: () => "some avg10=4.20 avg60=2.10 avg300=0.50 total=42\n"
    })
    expect(sampled?.some?.avg10).toBe(4.2)
  })
})

describe("#15068 — 0.4 hysteresis transitions and PSI escalation", () => {
  const totalBytes = 32 * 1024 ** 3

  it("escalates NORMAL -> WARN -> CRITICAL and recovers smoothly with 0.4 hysteresis", () => {
    expect(DEFAULT_HOST_MEMORY_HYSTERESIS).toBe(0.4)

    let state = evaluateMemoryPressureWithPsi(
      { level: "NORMAL", smoothedScore: 0 },
      { rawKernelLevel: 1, totalMemoryBytes: totalBytes, totalFootprintBytes: 4 * 1024 ** 3 }
    )
    expect(state.level).toBe("NORMAL")

    // PSI some.avg10 >= 10 escalates immediately to WARN
    state = evaluateMemoryPressureWithPsi(state, {
      rawKernelLevel: 1,
      totalMemoryBytes: totalBytes,
      totalFootprintBytes: 4 * 1024 ** 3,
      psiMemoryAvg10: 12
    })
    expect(state.level).toBe("WARN")

    // PSI full.avg10 >= 10 escalates immediately to CRITICAL
    state = evaluateMemoryPressureWithPsi(state, {
      rawKernelLevel: 1,
      totalMemoryBytes: totalBytes,
      totalFootprintBytes: 4 * 1024 ** 3,
      psiMemoryAvg10: 15,
      psiMemoryFullAvg10: 11
    })
    expect(state.level).toBe("CRITICAL")

    // Single calm tick must NOT jump directly from CRITICAL -> NORMAL (0.4 hysteresis holds)
    state = evaluateMemoryPressureWithPsi(state, {
      rawKernelLevel: 1,
      totalMemoryBytes: totalBytes,
      totalFootprintBytes: 0,
      psiMemoryAvg10: 0,
      psiMemoryFullAvg10: 0
    })
    expect(state.level).toBe("WARN")
    expect(state.smoothedScore).toBeCloseTo(0.8, 5)

    // Next calm tick decays below 0.6 (1.0 - 0.4) -> NORMAL
    state = evaluateMemoryPressureWithPsi(state, {
      rawKernelLevel: 1,
      totalMemoryBytes: totalBytes,
      totalFootprintBytes: 0,
      psiMemoryAvg10: 0,
      psiMemoryFullAvg10: 0
    })
    expect(state.level).toBe("NORMAL")
  })
})

describe("#15068 — bounded HostResourcesSnapshot and privacy-safe public health projection", () => {
  it("caps processes/quotas and strips PIDs & quotas from unauthenticated health projection", () => {
    const processes = Array.from({ length: 40 }, (_, i) => ({
      pid: 1000 + i,
      physFootprintBytes: (i + 1) * 10 * 1024 * 1024
    }))
    const quotaWindows = Array.from({ length: 20 }, (_, i) => ({
      id: `q-${i}`,
      label: `Window ${i}`,
      usedPercent: i * 5,
      resetAtMs: 1_700_000_000_000 + i * 60_000
    }))

    const guardSnapshot: HostMemoryGuardSnapshot = {
      level: "WARN",
      smoothedScore: 1.1,
      rawScore: 1.1,
      usageRatio: 0.72,
      rawKernelLevel: 2,
      totalMemoryBytes: 32 * 1024 ** 3,
      availableMemoryBytes: 9 * 1024 ** 3,
      psiMemoryAvg10: 11.2,
      totalFootprintBytes: 23 * 1024 ** 3,
      processCount: processes.length,
      processes,
      parallelWorkerCap: 2,
      backgroundSubagentAdmissionsPaused: false,
      source: "linux_proc_cgroup",
      sampledAtMs: 1_700_000_000_000,
      mitigations: {
        warnTransitions: 1,
        criticalTransitions: 0,
        normalRecoveries: 0,
        evictedWarmWorkers: 2,
        evictedIdleHelperSessions: 1,
        unloadedSidecarPorts: []
      }
    }

    const resources = buildHostResourcesSnapshot({ guardSnapshot, quotaWindows, warmIdleCount: 3 })
    expect(resources.level).toBe("WARN")
    expect(resources.processes.length).toBe(MAX_HOST_RESOURCE_PROCESSES)
    expect(resources.quotaWindows.length).toBe(MAX_HOST_RESOURCE_QUOTA_WINDOWS)
    // Sorted descending by footprint
    expect(resources.processes[0]!.physFootprintBytes).toBeGreaterThan(
      resources.processes[1]!.physFootprintBytes
    )

    const publicHealth = buildPublicHealthProjection(resources)
    expect(publicHealth).toEqual({ ok: true, level: "WARN" })
    expect("processes" in publicHealth).toBe(false)
    expect("quotaWindows" in publicHealth).toBe(false)
  })
})

describe("#15068 — CronScheduler gateCommandSha256 fail-closed approval", () => {
  it("marks durable tasks with missing or mismatched gateCommandSha256 as pending_approval and never executes shell or LLM", async () => {
    const cwd = makeTempDir("oa-15068-cron-")
    const storePath = path.join(cwd, DEFAULT_DURABLE_CRON_REL_PATH)
    fs.mkdirSync(path.dirname(storePath), { recursive: true })

    const nowMs = Date.parse("2026-12-23T01:00:00.000Z")
    const dueSlotMs = Date.parse("2026-12-23T00:59:00.000Z")

    fs.writeFileSync(
      storePath,
      JSON.stringify({
        schemaVersion: 1,
        tasks: [
          {
            id: "task_missing_hash",
            expression: "* * * * *",
            prompt: "Run audit",
            label: "Missing hash",
            gateCommand: "echo should-not-run",
            scope: "durable",
            enabled: true,
            createdAtMs: dueSlotMs - 60_000,
            nextSlotMs: dueSlotMs,
            nextFireAtMs: dueSlotMs,
            maxJitterMs: 0
          },
          {
            id: "task_bad_hash",
            expression: "* * * * *",
            prompt: "Run tampered check",
            label: "Bad hash",
            gateCommand: "echo tampered",
            gateCommandSha256: "0".repeat(64),
            scope: "durable",
            enabled: true,
            createdAtMs: dueSlotMs - 60_000,
            nextSlotMs: dueSlotMs,
            nextFireAtMs: dueSlotMs,
            maxJitterMs: 0
          }
        ]
      })
    )

    let shellCalls = 0
    let llmCalls = 0
    const skipped: Array<string> = []

    const scheduler = new CronScheduler({
      cwd,
      sessionId: "ses_15068",
      now: () => nowMs,
      runGateCommand: async () => {
        shellCalls += 1
        return { exitCode: 0, timedOut: false, outputSummary: "ok" }
      },
      onFire: () => {
        llmCalls += 1
      },
      onGateSkipped: (entry) => {
        skipped.push(`${entry.taskId}:${entry.outcome}`)
      }
    })

    try {
      const summariesBefore = scheduler.listTaskSummaries()
      expect(summariesBefore).toHaveLength(2)
      expect(summariesBefore.every((s) => s.approvalStatus === "pending_approval")).toBe(true)
      expect(summariesBefore.every((s) => s.zeroTokenGated)).toBe(true)

      const fired = await scheduler.tick(nowMs)
      expect(fired).toHaveLength(0)
      expect(shellCalls).toBe(0)
      expect(llmCalls).toBe(0)
      expect(skipped).toEqual([
        "task_missing_hash:pending_approval",
        "task_bad_hash:pending_approval"
      ])

      // Manual runTaskNow also stays fail-closed until explicitly approved
      const manualBlocked = await scheduler.runTaskNow("task_missing_hash", nowMs)
      expect(manualBlocked.ok).toBe(true)
      expect(manualBlocked.fired).toBe(false)
      expect(manualBlocked.skippedReason).toBe("pending_approval")
      expect(shellCalls).toBe(0)
      expect(llmCalls).toBe(0)

      // Toggle helper works cleanly
      const toggledOff = scheduler.toggleTask("task_bad_hash")
      expect(toggledOff.ok).toBe(true)
      expect(toggledOff.task?.enabled).toBe(false)

      // Explicit approval stores valid SHA-256 and unlocks execution
      const approved = scheduler.approveTaskGateCommand("task_missing_hash")
      expect(approved.ok).toBe(true)
      expect(approved.task?.gateApprovalStatus).toBe("approved")
      expect(approved.task?.gateCommandSha256).toBe(
        computeGateCommandSha256("echo should-not-run")
      )
      expect(
        isGateCommandHashValid("echo should-not-run", approved.task?.gateCommandSha256)
      ).toBe(true)

      const manualAllowed = await scheduler.runTaskNow("task_missing_hash", nowMs)
      expect(manualAllowed.ok).toBe(true)
      expect(manualAllowed.fired).toBe(true)
      expect(shellCalls).toBe(1)
      expect(llmCalls).toBe(1)
    } finally {
      scheduler.dispose()
    }
  })
})
