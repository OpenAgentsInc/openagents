import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  evaluateHostResourceBackpressure,
  probeLocalHostResourceTelemetry
} from "../src/harness/resourceBackpressure.ts"
import {
  ProviderStartupPhaseTracker,
  SyntheticStartupPhaseError
} from "../src/harness/startupPhase.ts"
import {
  computeWorktreeScriptSha256,
  WorktreeScriptGate
} from "../src/harness/worktreeScriptGate.ts"
import {
  captureProcessIdentity,
  parseLinuxProcStat,
  signalVerifiedProcess
} from "../src/os/processIdentity.ts"

describe("Wave T3-N5 — Kernel Process Identity, Worktree Script Gate, Resource Backpressure & Startup Phase (#14420)", () => {
  it("captures live OS process identity, terminates verified child cleanly, and blocks PID-0/1 and recycled-PID kills", async () => {
    // Rejects PID <= 1 immediately
    expect(captureProcessIdentity(0)).toBeNull()
    expect(captureProcessIdentity(1)).toBeNull()
    expect(captureProcessIdentity(-10)).toBeNull()

    // Spawn real sleeper subprocess and verify capture + verified SIGTERM
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: "ignore"
    })
    const pid = child.pid
    expect(typeof pid).toBe("number")
    if (!pid) throw new Error("Failed to spawn sleeper child")

    try {
      const exitPromise = new Promise<NodeJS.Signals | number | null>((resolve) => {
        child.once("exit", (code, sig) => resolve(sig ?? code))
      })

      const identity = captureProcessIdentity(pid)
      expect(identity).not.toBeNull()
      expect(identity!.pid).toBe(pid)
      expect(identity!.ppid).toBe(process.pid)
      expect(identity!.startHash).not.toBe(0)
      expect(identity!.startToken).toMatch(/^[0-9a-f]{64}$/)

      const signalled = signalVerifiedProcess(identity!, "SIGTERM")
      expect(signalled).toEqual({ signalled: true, pid, signal: "SIGTERM" })

      const exitOutcome = await exitPromise
      expect(exitOutcome).toBe("SIGTERM")

      // After exit, re-signalling refuses cleanly with pid_reused_or_exited
      const afterExit = signalVerifiedProcess(identity!, "SIGKILL")
      expect(afterExit).toEqual({ signalled: false, reason: "pid_reused_or_exited" })
    } finally {
      try {
        child.kill("SIGKILL")
      } catch {
        // already exited
      }
    }

    // Linux /proc/<pid>/stat field-22 parser handles parens/spaces inside comm and rejects zombies (Z)
    const buildLinuxStat = (state: string, ppid: number, startTicks: number, comm = "agy (worker) 1") => {
      // Fields 3..22: state(0), ppid(1), pgrp(2)..itrealvalue(18), starttime(19)
      const tail = Array.from({ length: 25 }, (_, i) => {
        if (i === 0) return state
        if (i === 1) return String(ppid)
        if (i === 19) return String(startTicks)
        return "0"
      })
      return `48219 (${comm}) ${tail.join(" ")}`
    }

    const parsedLinux = parseLinuxProcStat(buildLinuxStat("S", 900, 123456789))
    expect(parsedLinux).toEqual({
      ppid: 900,
      state: "S",
      startFingerprint: "linux-starttime:123456789:ppid:900"
    })
    expect(parseLinuxProcStat(buildLinuxStat("Z", 900, 123456789))).toBeNull()

    // Simulate OS recycling PID 48219 to a new process (different starttime ticks): killFn MUST NOT fire!
    let currentTicks = 123456789
    const killCalls: Array<{ pid: number; signal: NodeJS.Signals | number }> = []
    const linuxId = captureProcessIdentity(48219, {
      platform: "linux",
      readProcStat: () => buildLinuxStat("S", 900, currentTicks),
      readProcExe: () => "/usr/local/bin/psionic-qwen4-serve"
    })
    expect(linuxId).not.toBeNull()
    expect(linuxId?.executablePath).toBe("/usr/local/bin/psionic-qwen4-serve")

    // Recycled to a different process at tick 123456999
    currentTicks = 123456999
    const refused = signalVerifiedProcess(linuxId!, "SIGKILL", {
      platform: "linux",
      readProcStat: () => buildLinuxStat("S", 1, currentTicks),
      killFn: (p, s) => {
        killCalls.push({ pid: p, signal: s })
        return true
      }
    })
    expect(refused).toEqual({ signalled: false, reason: "pid_reused_or_exited" })
    expect(killCalls).toHaveLength(0)
  })

  it("gates repo worktree setup scripts via 0600 JSON store and invalidates on 1-byte edit or repo mismatch (#42386)", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-n5-wtgate-"))
    try {
      const repoA = path.join(tmpRoot, "repo-a")
      const repoB = path.join(tmpRoot, "repo-b")
      const symlinkRepoA = path.join(tmpRoot, "repo-a-link")
      fs.mkdirSync(path.join(repoA, ".coder"), { recursive: true })
      fs.mkdirSync(path.join(repoB, ".coder"), { recursive: true })
      fs.symlinkSync(repoA, symlinkRepoA)

      const scriptV1 = "pnpm install --frozen-lockfile && ./vendor/coax/coax/build.sh"
      fs.writeFileSync(
        path.join(repoA, ".coder", "worktree.json"),
        JSON.stringify({ setup: scriptV1 }),
        "utf8"
      )

      const storePath = path.join(tmpRoot, "security", "worktree-script-approvals.json")
      const gate = new WorktreeScriptGate({ storePath })

      // Empty/missing script -> decision "none"
      const emptyRes = gate.evaluateRepoConfig(repoB)
      expect(emptyRes.decision).toBe("none")
      expect(emptyRes.scriptSha256).toBeNull()

      // Unapproved script -> decision "ask_approval"
      const unapproved = gate.evaluateRepoConfig(repoA)
      expect(unapproved.decision).toBe("ask_approval")
      expect(unapproved.scriptSha256).toBe(computeWorktreeScriptSha256(scriptV1))

      // Approve for repoA -> writes 0600 file and admits both canonical and symlinked paths
      gate.approve({
        repoRoot: repoA,
        scriptCommand: scriptV1,
        approvedBy: "acct_local_user"
      })
      const mode = fs.statSync(storePath).mode & 0o777
      expect(mode).toBe(0o600)

      expect(gate.evaluateRepoConfig(repoA).decision).toBe("allow")
      expect(gate.evaluateRepoConfig(symlinkRepoA).decision).toBe("allow")

      // Same script in a DIFFERENT repo (repoB) is still unapproved!
      expect(gate.evaluate({ repoRoot: repoB, scriptCommand: scriptV1 }).decision).toBe(
        "ask_approval"
      )

      // 1-byte modification to repoA's setup script invalidates grant immediately!
      const scriptMutated = `${scriptV1}\necho pwned`
      fs.writeFileSync(
        path.join(repoA, ".coder", "worktree.json"),
        JSON.stringify({ setup: scriptMutated }),
        "utf8"
      )
      const afterEdit = gate.evaluateRepoConfig(repoA)
      expect(afterEdit.decision).toBe("ask_approval")
      expect(afterEdit.scriptSha256).toBe(computeWorktreeScriptSha256(scriptMutated))
      expect(afterEdit.scriptSha256).not.toBe(unapproved.scriptSha256)

      // Explicit revocation clears approval
      expect(gate.revoke(repoA)).toBe(true)
      expect(gate.evaluate({ repoRoot: repoA, scriptCommand: scriptV1 }).decision).toBe(
        "ask_approval"
      )
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it("evaluates host RAM/VRAM/disk backpressure and emits <context_delta kind='host_load_pressure'> only when elevated/critical (#44713)", () => {
    // Healthy load -> clamped 1..8, zero contextDeltaXml (Snapshot B prefix untouched!)
    const normal = evaluateHostResourceBackpressure({
      freeRamMb: 12_288,
      freeVramMb: 8_192,
      freeDiskMb: 50_000,
      requestedMaxSubagents: 6
    })
    expect(normal).toEqual({
      maxConcurrentSubagents: 6,
      pressureLevel: "normal",
      contextDeltaXml: null,
      reasons: []
    })

    // Unified memory (freeVramMb: null) with healthy RAM/Disk stays normal and clamps >8 to 8
    const unifiedHealthy = evaluateHostResourceBackpressure({
      freeRamMb: 8_192,
      freeVramMb: null,
      freeDiskMb: 16_384,
      requestedMaxSubagents: 16
    })
    expect(unifiedHealthy.maxConcurrentSubagents).toBe(8)
    expect(unifiedHealthy.pressureLevel).toBe("normal")
    expect(unifiedHealthy.contextDeltaXml).toBeNull()

    // Elevated VRAM (< 1536 MB) caps subagents to 1 and emits tail <context_delta>
    const elevatedVram = evaluateHostResourceBackpressure({
      freeRamMb: 8_192,
      freeVramMb: 1_024,
      freeDiskMb: 16_384,
      requestedMaxSubagents: 6
    })
    expect(elevatedVram.maxConcurrentSubagents).toBe(1)
    expect(elevatedVram.pressureLevel).toBe("elevated")
    expect(elevatedVram.contextDeltaXml).toContain('<context_delta kind="host_load_pressure" level="elevated"')
    expect(elevatedVram.contextDeltaXml).toContain("free_vram_mb=1024<1536")

    // Critical RAM (< 1024 MB) or Disk (< 1024 MB) blocks subagents (0) and emits critical warning
    const criticalRam = evaluateHostResourceBackpressure({
      freeRamMb: 768,
      freeVramMb: 4_096,
      freeDiskMb: 20_000,
      requestedMaxSubagents: 4
    })
    expect(criticalRam.maxConcurrentSubagents).toBe(0)
    expect(criticalRam.pressureLevel).toBe("critical")
    expect(criticalRam.contextDeltaXml).toContain('level="critical"')
    expect(criticalRam.contextDeltaXml).toContain('maxConcurrentSubagents="0"')

    const liveProbe = probeLocalHostResourceTelemetry(process.cwd())
    expect(liveProbe.freeRamMb).toBeGreaterThanOrEqual(0)
    expect(liveProbe.freeDiskMb).toBeGreaterThan(0)
  })

  it("tracks signal-only ProviderStartupPhaseTracker transitions, isolates shared-runtime threadIds, clears on Token 1, and rejects synthetic timers (#41928, #42626)", () => {
    const tracker = new ProviderStartupPhaseTracker()
    expect(tracker.getSnapshot()).toEqual({
      startupPhase: null,
      startupPhaseThreadId: null,
      seq: 0
    })

    // Rejects timer / synthetic transitions immediately
    expect(() =>
      tracker.transition({
        phase: "loading_weights",
        signal: { kind: "timer", method: "setTimeout_500ms" }
      })
    ).toThrow(SyntheticStartupPhaseError)
    expect(() =>
      tracker.transition({
        phase: "initializing",
        signal: { kind: "acp_initialize", synthetic: true }
      })
    ).toThrow(SyntheticStartupPhaseError)

    // Progresses monotonically across real protocol signals scoped by threadId
    tracker.transition({
      phase: "launching",
      threadId: "thr_alpha",
      signal: { kind: "process_spawn", method: "spawn:agy" }
    })
    tracker.transition({
      phase: "initializing",
      threadId: "thr_alpha",
      signal: { kind: "acp_initialize", method: "initialize" }
    })
    tracker.transition({
      phase: "authenticating",
      threadId: "thr_alpha",
      signal: { kind: "auth_handshake", method: "authenticate" }
    })
    tracker.transition({
      phase: "attaching_mcp",
      threadId: "thr_alpha",
      signal: { kind: "mcp_attach", method: "session/new:mcpServers" }
    })
    const alphaSnap = tracker.transition({
      phase: "loading_weights",
      threadId: "thr_alpha",
      signal: { kind: "psionic_load_weights", method: "psionic/load" }
    })
    expect(alphaSnap.startupPhase).toBe("loading_weights")
    expect(alphaSnap.startupPhaseThreadId).toBe("thr_alpha")

    // Sibling thread on shared runtime is unaffected until it receives its own protocol signal
    expect(tracker.getPhase("thr_beta")).toBeNull()
    tracker.transition({
      phase: "attaching_mcp",
      threadId: "thr_beta",
      signal: { kind: "mcp_attach", method: "session/load:mcp" }
    })
    expect(tracker.getPhase("thr_beta")).toBe("attaching_mcp")

    // First output delta on thr_alpha clears thr_alpha immediately while keeping thr_beta intact!
    tracker.onActivity({ kind: "output_delta", threadId: "thr_alpha" })
    expect(tracker.getPhase("thr_alpha")).toBeNull()
    expect(tracker.getPhase("thr_beta")).toBe("attaching_mcp")
    expect(tracker.getSnapshot().startupPhase).toBe("attaching_mcp")
    expect(tracker.getSnapshot().startupPhaseThreadId).toBe("thr_beta")

    // Open/active turn on thr_alpha ignores late startup notifications until turn settles (`03_providers.md`)
    tracker.transition({
      phase: "launching",
      threadId: "thr_alpha",
      signal: { kind: "process_spawn" }
    })
    expect(tracker.getPhase("thr_alpha")).toBeNull()

    // Stop clears active phase on thr_beta AND allows subsequent turn startup on thr_alpha after turn_completed
    tracker.onActivity({ kind: "stop", threadId: "thr_beta" })
    expect(tracker.getPhase("thr_beta")).toBeNull()

    tracker.onActivity({ kind: "turn_completed", threadId: "thr_alpha" })
    tracker.transition({
      phase: "launching",
      threadId: "thr_alpha",
      signal: { kind: "process_spawn" }
    })
    expect(tracker.getPhase("thr_alpha")).toBe("launching")

    // Process exit clears all threads
    tracker.onActivity({ kind: "process_exit" })
    expect(tracker.getPhase("thr_alpha")).toBeNull()
    expect(tracker.getSnapshot().startupPhase).toBeNull()
  })
})
