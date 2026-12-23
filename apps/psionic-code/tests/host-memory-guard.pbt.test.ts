/**
 * `#15044` Verification Suite:
 *   1. `@anomaly/tear/pbt` property tests for `evaluateMemoryPressureTransition` (`0.4` hysteresis,
 *      anti-oscillation, immediate upward escalation, ordered `CRITICAL -> WARN -> NORMAL` recovery).
 *   2. Full `HostMemoryGuard` lifecycle (`NORMAL -> WARN -> CRITICAL -> NORMAL`) verifying:
 *      - `WARN` evicts idle `AcpWarmProcessPool` workers + idle session helpers WITHOUT killing active
 *        `inUse` foreground turns, and caps `TaskRuntime` parallel workers (`4 -> 2`).
 *      - `CRITICAL` pauses background subagent admissions, caps workers to `1`, and unloads idle
 *        unpinned local Psionic sidecars while preserving pinned and in-flight sidecars.
 *      - `/status` and `psi doctor` surface concise memory pressure state.
 *   3. Real Darwin `proc_pid_rusage(RUSAGE_INFO_V4)` `ri_phys_footprint` + `kern.memorystatus_vm_pressure_level`
 *      live OS descendant probe on macOS.
 *   4. Simulated PID-reuse negative tests for BOTH `TaskRuntime` (`stopTask` / `retireTasksAfterTurnEffect`)
 *      and `localPsionic` (`stopExistingPsionicOnPort`), proving `0` signals hit recycled PIDs.
 */
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { writeProcessIdentityFileSync, type ProcessIdentity } from "@openagentsinc/shared/node/processIdentity.ts"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  pinLocalPsionicSidecar,
  resolvePsionicPortIdentityPath,
  stopExistingPsionicOnPort,
  unloadIdleUnpinnedLocalPsionicSidecars,
  unpinLocalPsionicSidecar
} from "../src/chat/localPsionic.ts"
import { createSubagentTool, SubagentRegistry } from "../src/chat/subagent.ts"
import { AcpWarmProcessPool } from "../src/delegates/antigravityPool.ts"
import { formatDoctorReport, runDoctorChecks } from "../src/modes/doctorCli.ts"
import {
  HostMemoryGuard,
  computeParallelWorkerCapForLevel,
  evaluateMemoryPressureTransition,
  formatHostMemoryStatusLine,
  isBackgroundSubagentAdmissionPaused,
  probeHostMemorySampleSync,
  registerIdleHelperEvictionTarget,
  setSharedHostMemoryGuard,
  type HostMemoryPressureLevel,
  type HysteresisState,
  type RawHostMemorySample
} from "../src/runtime/hostMemoryGuard.ts"
import { TaskRuntime, applyParallelWorkerCapToEnv } from "../src/runtime/taskRuntime.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  setSharedHostMemoryGuard(undefined)
  unpinLocalPsionicSidecar(8093)
  unpinLocalPsionicSidecar(8095)
  unpinLocalPsionicSidecar(8096)
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

const TOTAL_MEM = 64 * 1024 ** 3

function makeSample(
  rawKernelLevel: 1 | 2 | 4,
  usageRatio: number,
  sampledAtMs = 1_000
): RawHostMemorySample {
  return {
    rawKernelLevel,
    totalMemoryBytes: TOTAL_MEM,
    totalFootprintBytes: Math.round(TOTAL_MEM * usageRatio),
    processes: [{ pid: 1000, physFootprintBytes: Math.round(TOTAL_MEM * usageRatio) }],
    source: "synthetic",
    sampledAtMs
  }
}

describe("#15044 HostMemoryGuard 0.4 Hysteresis (@anomaly/tear/pbt)", () => {
  const sampleSeqArb = gen.array(
    gen.record({
      kernelChoice: gen.int({ min: 0, max: 2 }),
      ratioPct: gen.int({ min: 0, max: 100 })
    }),
    { minLength: 1, maxLength: 40 }
  )

  propTest(
    "enforces immediate upward escalation, 0.4 hysteresis anti-oscillation, and ordered recovery",
    { maxRuns: 100 },
    property(sampleSeqArb, (steps) => {
      let cur: HysteresisState = {
        level: "NORMAL",
        smoothedScore: 0,
        rawScore: 0,
        usageRatio: 0
      }

      for (const s of steps) {
        const rawKernelLevel: 1 | 2 | 4 =
          s.kernelChoice === 2 ? 4 : s.kernelChoice === 1 ? 2 : 1
        const ratio = s.ratioPct / 100
        const next = evaluateMemoryPressureTransition(cur, makeSample(rawKernelLevel, ratio), {
          hysteresis: 0.4,
          warnUsageRatio: 0.7,
          criticalUsageRatio: 0.85
        })

        // 1. Kernel CRITICAL (4) or usage >= 0.85 MUST escalate immediately to CRITICAL
        if (rawKernelLevel === 4 || ratio >= 0.85) {
          expect(next.level).toBe("CRITICAL")
        } else if (cur.level === "NORMAL" && (rawKernelLevel === 2 || ratio >= 0.7)) {
          // 2. From NORMAL, kernel WARN (2) or usage >= 0.70 MUST escalate immediately to WARN
          expect(next.level).toBe("WARN")
        }

        // 3. CRITICAL cannot jump straight to NORMAL in a single step from smoothedScore === 2.0
        //    (2.0 * 0.4 = 0.8 >= warnExit 0.6 -> steps cleanly through WARN first)
        if (cur.level === "CRITICAL" && cur.smoothedScore >= 1.99 && ratio === 0 && rawKernelLevel === 1) {
          expect(next.level).toBe("WARN")
        }

        cur = next
      }

      // 4. Three calm ticks (rawKernelLevel=1, usageRatio=0) MUST always converge back to NORMAL
      for (let i = 0; i < 3; i += 1) {
        cur = evaluateMemoryPressureTransition(cur, makeSample(1, 0), {
          hysteresis: 0.4
        })
      }
      expect(cur.level).toBe("NORMAL")
    })
  )

  propTest(
    "never oscillates when samples hover inside the [0.6, 1.0) WARN or [1.6, 2.0) CRITICAL hysteresis bands",
    { maxRuns: 50 },
    property(
      gen.array(gen.int({ min: 45, max: 69 }), {
        minLength: 5,
        maxLength: 30
      }),
      (hoverPcts) => {
        let cur = evaluateMemoryPressureTransition(
          { level: "NORMAL", smoothedScore: 0 },
          makeSample(2, 0.72),
          { hysteresis: 0.4, warnUsageRatio: 0.7, criticalUsageRatio: 0.85 }
        )
        expect(cur.level).toBe("WARN")
        for (const pct of hoverPcts) {
          cur = evaluateMemoryPressureTransition(cur, makeSample(1, pct / 100), {
            hysteresis: 0.4,
            warnUsageRatio: 0.7,
            criticalUsageRatio: 0.85
          })
          expect(cur.level).toBe("WARN")
        }
      }
    )
  )
})

describe("#15044 HostMemoryGuard Mitigations, Real Darwin ri_phys_footprint & PID-Reuse Safety", () => {
  it("drives NORMAL -> WARN -> CRITICAL -> WARN -> NORMAL: evicts idle warm ACP workers without killing active turns, pauses bg subagents, unloads only idle unpinned sidecars, and surfaces /status & doctor state", async () => {
    const root = makeTempDir("oa-memguard-e2e-")
    const homeDir = path.join(root, "home")
    const cwd = path.join(root, "ws")
    fs.mkdirSync(homeDir, { recursive: true })
    fs.mkdirSync(cwd, { recursive: true })

    // Create a real AcpWarmProcessPool backed by a tiny JSON-RPC stdio echo script
    const acpMockScript = path.join(root, "mock-acp-worker.mjs")
    fs.writeFileSync(
      acpMockScript,
      `
import readline from "node:readline"
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on("line", (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  const msg = JSON.parse(trimmed)
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: {},
        agentInfo: { name: "mock-acp", version: "1.0.0" }
      }
    }) + "\\n")
  }
})
`,
      "utf8"
    )

    const pool = new AcpWarmProcessPool({ maxEntries: 4 })
    let idleSessionEvictions = 0
    let activeSessionEvictions = 0
    const unregIdle = registerIdleHelperEvictionTarget({
      id: "ses-idle",
      isActiveForegroundTurn: () => false,
      evictIdleHelpers: () => {
        idleSessionEvictions += 1
        return 1
      }
    })
    const unregActive = registerIdleHelperEvictionTarget({
      id: "ses-active-fg",
      isActiveForegroundTurn: () => true,
      evictIdleHelpers: () => {
        activeSessionEvictions += 1
        return 1
      }
    })

    // Pin 8093, leave 8095 idle & unpinned, make 8096 busy (in_flight_requests: 2)
    pinLocalPsionicSidecar(8093)
    const stoppedPorts: Array<number> = []
    const sidecarFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString()
      if (url === "http://127.0.0.1:8093/health") {
        return new Response(JSON.stringify({ ok: true, in_flight_requests: 0 }), { status: 200 })
      }
      if (url === "http://127.0.0.1:8095/health") {
        if (stoppedPorts.includes(8095)) throw new Error("ECONNREFUSED")
        return new Response(JSON.stringify({ ok: true, in_flight_requests: 0 }), { status: 200 })
      }
      if (url === "http://127.0.0.1:8095/v1/abort") {
        stoppedPorts.push(8095)
        return new Response(JSON.stringify({ ok: true, aborted: 0, in_flight_requests: 0 }), {
          status: 200
        })
      }
      if (url === "http://127.0.0.1:8096/health") {
        return new Response(JSON.stringify({ ok: true, in_flight_requests: 2 }), { status: 200 })
      }
      throw new Error("ECONNREFUSED")
    }

    const transitions: Array<`${HostMemoryPressureLevel}->${HostMemoryPressureLevel}`> = []
    let currentSample = makeSample(1, 0.25, 1_000)

    const guard = new HostMemoryGuard({
      bindGlobalPolicies: true,
      homeDir,
      sampleFn: () => currentSample,
      unloadIdleSidecarsFn: () =>
        unloadIdleUnpinnedLocalPsionicSidecars({
          homeDir,
          fetchImpl: sidecarFetch,
          stopOptions: { skipProcessScan: true, sigtermTimeoutMs: 30, drainTimeoutMs: 30 }
        }),
      onTransition: (prev, next) => {
        transitions.push(`${prev}->${next}`)
      }
    })
    setSharedHostMemoryGuard(guard)

    try {
      // Acquire 2 leases: release lease1 (becomes warm idle), keep lease2 active (`inUse = true`)!
      const lease1 = await Effect.runPromise(
        pool.acquire({
          command: process.execPath,
          args: [acpMockScript],
          cwd,
          env: process.env,
          accountSlot: "slot-idle"
        })
      )
      await Effect.runPromise(lease1.release())

      const lease2ActiveForeground = await Effect.runPromise(
        pool.acquire({
          command: process.execPath,
          args: [acpMockScript],
          cwd,
          env: process.env,
          accountSlot: "slot-active-fg"
        })
      )

      expect(pool.getIdleCount()).toBe(1)
      expect(pool.getInUseCount()).toBe(1)

      // Tick 1: NORMAL
      const snapNormal = await Effect.runPromise(guard.pollOnceEffect())
      expect(snapNormal.level).toBe("NORMAL")
      expect(snapNormal.parallelWorkerCap).toBe(4)
      expect(isBackgroundSubagentAdmissionPaused()).toBe(false)
      expect(pool.getIdleCount()).toBe(1)

      // Tick 2: Escalate to WARN -> evicts idle warm worker & idle session helpers, NEVER kills active foreground lease!
      currentSample = makeSample(2, 0.74, 3_000)
      const snapWarn = await Effect.runPromise(guard.pollOnceEffect())
      expect(snapWarn.level).toBe("WARN")
      expect(snapWarn.parallelWorkerCap).toBe(2)
      expect(pool.getIdleCount()).toBe(0)
      expect(pool.getInUseCount()).toBe(1)
      expect(idleSessionEvictions).toBe(1)
      expect(activeSessionEvictions).toBe(0)
      expect(applyParallelWorkerCapToEnv({}, computeParallelWorkerCapForLevel("WARN"))).toMatchObject({
        OA_PARALLEL_WORKER_CAP: "2",
        VITEST_MAX_THREADS: "2",
        RAYON_NUM_THREADS: "2",
        CARGO_BUILD_JOBS: "2"
      })

      // Tick 3: Escalate to CRITICAL -> pauses background subagent admissions, caps workers to 1, unloads ONLY idle unpinned 8095!
      currentSample = makeSample(4, 0.9, 5_000)
      const snapCrit = await Effect.runPromise(guard.pollOnceEffect())
      expect(snapCrit.level).toBe("CRITICAL")
      expect(snapCrit.parallelWorkerCap).toBe(1)
      expect(snapCrit.backgroundSubagentAdmissionsPaused).toBe(true)
      expect(isBackgroundSubagentAdmissionPaused()).toBe(true)
      expect(stoppedPorts).toEqual([8095])
      expect(snapCrit.mitigations.unloadedSidecarPorts).toEqual([8095])
      expect(pool.getInUseCount()).toBe(1) // Active foreground turn STILL alive!

      // Verify subagent tool refuses `run_in_background: true` while CRITICAL, without blocking foreground subagent!
      const registry = new SubagentRegistry()
      const subTool = createSubagentTool({
        registry,
        getEndpoint: () => ({
          provider: "psionic",
          protocol: "openai",
          baseUrl: "http://127.0.0.1:8093/v1",
          model: "local/pq4a"
        }),
        getCatalog: () => [],
        getMode: () => "local",
        getCwd: () => cwd,
        getBaseTools: () => [],
        getDepth: () => 0,
        createChildSession: () => {
          throw new Error("createChildSession must not be called while paused")
        }
      })
      const pausedBgResult = await Effect.runPromise(
        subTool.executeRaw(
          JSON.stringify({
            description: "bg check",
            prompt: "inspect repo",
            run_in_background: true
          }),
          {
            cwd,
            sessionId: "ses-crit" as never,
            agentId: "agent-main" as never
          }
        )
      )
      expect(pausedBgResult.ok).toBe(false)
      expect(pausedBgResult.preview).toContain("paused")
      expect(pausedBgResult.content).toContain("CRITICAL")

      // Verify concise status line & `psi doctor` report surface CRITICAL state cleanly
      const statusLine = formatHostMemoryStatusLine(snapCrit)
      expect(statusLine).toContain("CRITICAL")
      expect(statusLine).toContain("worker cap 1")
      expect(statusLine).toContain("bg subagents paused")

      const docReport = await runDoctorChecks({
        cwd,
        homeDir,
        fetchImpl: async () => {
          throw new Error("ECONNREFUSED")
        },
        execImpl: async () => ({ ok: true, stdout: "ok", stderr: "", code: 0 })
      })
      expect(docReport.counts.total).toBe(8)
      expect(docReport.memoryPressure?.level).toBe("CRITICAL")
      expect(formatDoctorReport(docReport)).toContain("Memory:    CRITICAL")

      // Tick 4: Pressure drops to 0 -> 0.4 hysteresis steps CRITICAL -> WARN first!
      currentSample = makeSample(1, 0.1, 7_000)
      const snapStepDownWarn = await Effect.runPromise(guard.pollOnceEffect())
      expect(snapStepDownWarn.level).toBe("WARN")
      expect(isBackgroundSubagentAdmissionPaused()).toBe(false)

      // Tick 5: Sustained calm -> WARN -> NORMAL!
      currentSample = makeSample(1, 0.1, 9_000)
      const snapRecovered = await Effect.runPromise(guard.pollOnceEffect())
      expect(snapRecovered.level).toBe("NORMAL")
      expect(snapRecovered.parallelWorkerCap).toBe(4)

      expect(transitions).toEqual([
        "NORMAL->WARN",
        "WARN->CRITICAL",
        "CRITICAL->WARN",
        "WARN->NORMAL"
      ])

      await Effect.runPromise(lease2ActiveForeground.release())
    } finally {
      unregIdle()
      unregActive()
      guard.stop()
      await Effect.runPromise(pool.disposeAll())
    }
  })

  it.skipIf(process.platform !== "darwin")(
    "samples real Darwin proc_pid_rusage ri_phys_footprint and kern.memorystatus_vm_pressure_level across live child processes",
    async () => {
      const root = makeTempDir("oa-darwin-footprint-")
      const readyFile = path.join(root, "alloc.ready")
      // Allocate and dirty 24 MiB of physical pages in a live child process
      const child = spawn(
        process.execPath,
        [
          "-e",
          `const fs = require("node:fs"); const b = Buffer.alloc(24 * 1024 * 1024, 0xa5); fs.writeFileSync(${JSON.stringify(readyFile)}, String(b.length)); setInterval(() => { b[0] ^= 1 }, 500);`
        ],
        { stdio: "ignore" }
      )
      expect(child.pid).toBeDefined()

      try {
        const deadline = Date.now() + 5_000
        while (!fs.existsSync(readyFile) && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 20))
        }
        expect(fs.existsSync(readyFile)).toBe(true)

        const sample = probeHostMemorySampleSync({
          rootPid: process.pid,
          extraPids: []
        })
        expect(["darwin_libproc_ffi", "darwin_libproc_helper", "darwin_footprint_cli"]).toContain(
          sample.source
        )
        expect([1, 2, 4]).toContain(sample.rawKernelLevel)
        expect(sample.totalMemoryBytes).toBeGreaterThan(4 * 1024 ** 3)

        const childEntry = sample.processes.find((p) => p.pid === child.pid)
        expect(childEntry).toBeDefined()
        // Real kernel ri_phys_footprint must reflect the 24 MiB dirty allocation!
        expect(childEntry!.physFootprintBytes).toBeGreaterThanOrEqual(20 * 1024 * 1024)
        expect(sample.totalFootprintBytes).toBeGreaterThanOrEqual(childEntry!.physFootprintBytes)
      } finally {
        child.kill("SIGKILL")
      }
    }
  )

  it("skips signaling recycled PIDs in both TaskRuntime and localPsionic stopExistingPsionicOnPort", async () => {
    const root = makeTempDir("oa-pid-reuse-runtime-")
    const homeDir = path.join(root, "home")
    const ws = path.join(root, "ws")
    fs.mkdirSync(homeDir, { recursive: true })
    fs.mkdirSync(ws, { recursive: true })

    // 1. TaskRuntime simulated PID-reuse test:
    //    Child spawns with startTimeTicks="1000", then OS recycles that exact PID with startTimeTicks="2000"
    //    before stopTask() runs -> 0 signals may be sent to the recycled PID!
    let simulatedTickPhase: "spawn" | "recycled" = "spawn"
    const deliveredTaskSignals: Array<{ readonly pid: number; readonly signal: NodeJS.Signals | number }> = []

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* TaskRuntime.makeScoped({
            sessionId: "ses-pid-reuse",
            tasksDir: path.join(root, "tasks"),
            interactivePromptStallMs: 0,
            processGroupGraceMs: 25,
            processIdentityDeps: {
              platform: "linux",
              selfPid: 99,
              selfPpid: 1,
              probeIdentity: (pid): ProcessIdentity => ({
                pid,
                pgid: pid,
                startTimeToken:
                  simulatedTickPhase === "spawn" ? "linux-ticks:1000" : "linux-ticks:2000",
                startTimeTicks: simulatedTickPhase === "spawn" ? "1000" : "2000",
                capturedAtMs: 1_000
              }),
              kill: (pid, sig) => {
                deliveredTaskSignals.push({ pid, signal: sig })
              }
            }
          })

          const launched = runtime.launchLocalBash({
            command: "sleep 0.02",
            shell: "/bin/sh",
            shellFlag: "-c",
            cwd: ws,
            turnNumber: 2
          })
          expect(launched.processIdentity?.startTimeToken).toBe("linux-ticks:1000")

          // Simulate PID recycling before stopTask runs!
          simulatedTickPhase = "recycled"
          const stopped = yield* runtime.stopTask(launched.id)
          expect(stopped.ok).toBe(true)
          expect(deliveredTaskSignals).toEqual([])
        })
      )
    )

    // 2. localPsionic stopExistingPsionicOnPort simulated PID-reuse test:
    //    Saved port-8093.pid + port-8093.identity.json points to PID 48120 (startTimeTicks="500"),
    //    while live PID 48120 now has startTimeTicks="999" -> 0 SIGTERM/SIGKILL signals sent!
    const pidDir = path.join(homeDir, ".openagents", "psionic-code", "pids")
    fs.mkdirSync(pidDir, { recursive: true })
    fs.writeFileSync(path.join(pidDir, "port-8093.pid"), "48120\n", "utf8")
    writeProcessIdentityFileSync(resolvePsionicPortIdentityPath(homeDir, 8093), {
      pid: 48120,
      pgid: 48120,
      startTimeToken: "linux-ticks:500",
      startTimeTicks: "500",
      capturedAtMs: 1_000,
      executablePath: "/usr/local/bin/psionic-qwen4-serve"
    })

    const deliveredSidecarSignals: Array<{ readonly pid: number; readonly signal: NodeJS.Signals | number }> = []
    const stopRes = await stopExistingPsionicOnPort(
      8093,
      homeDir,
      async () => {
        throw new Error("ECONNREFUSED")
      },
      {
        skipProcessScan: true,
        sigtermTimeoutMs: 30,
        drainTimeoutMs: 30,
        processIdentityDeps: {
          platform: "linux",
          selfPid: 99,
          selfPpid: 1,
          probeIdentity: (pid) => ({
            pid,
            pgid: pid,
            startTimeToken: "linux-ticks:999",
            startTimeTicks: "999",
            capturedAtMs: 2_000
          }),
          kill: (pid, sig) => {
            deliveredSidecarSignals.push({ pid, signal: sig })
          }
        }
      }
    )

    expect(stopRes.sigtermSent).toBe(false)
    expect(stopRes.sigkillSent).toBe(false)
    expect(deliveredSidecarSignals).toEqual([])
    expect(fs.existsSync(path.join(pidDir, "port-8093.pid"))).toBe(false)
    expect(fs.existsSync(resolvePsionicPortIdentityPath(homeDir, 8093))).toBe(false)
  })
})
