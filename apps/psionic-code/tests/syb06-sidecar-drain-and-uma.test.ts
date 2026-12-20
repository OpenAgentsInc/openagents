import { spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  ChatSession,
  buildInferenceTheoryReport,
  clearPsionicServerProbeCachesForTests,
  evaluateBenchEnvGuard,
  evaluateInterleavedPromotion,
  evaluateResidencyCapWatchdog,
  executeStatusSlashCommand,
  fetchServerResidencyInfo,
  parseServerRooflineInfo,
  probePsionicServerInfo,
  stopExistingPsionicOnPort,
  type BenchEnvSnapshot,
  type ChatEndpoint
} from "../src/index.ts"
import { formatDoctorReport, runDoctorChecks } from "../src/modes/doctorCli.ts"

const tempDirs: Array<string> = []
const spawnedChildren: Array<ChildProcess> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

async function allocateEphemeralLoopbackPort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const srv = net.createServer()
    srv.once("error", reject)
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as net.AddressInfo).port
      srv.close(() => resolve(port))
    })
  })
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

afterEach(() => {
  clearPsionicServerProbeCachesForTests()
  while (spawnedChildren.length > 0) {
    const child = spawnedChildren.pop()
    if (child?.pid && isPidAlive(child.pid)) {
      try {
        process.kill(child.pid, "SIGKILL")
      } catch {
        // already reaped
      }
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("SYB-06 (#14881) in Psionic Code: localPsionic drain, doctor & /status UMA residency, and pq4aBench watchdog", () => {
  it("executes POST /v1/abort -> /health (in_flight_requests === 0) -> SIGTERM against a real child sidecar in stopExistingPsionicOnPort", async () => {
    if (process.platform === "win32") return

    const homeDir = makeTempDir("oa-psi-syb06-drain-")
    const pidDir = path.join(homeDir, ".openagents", "psionic-code", "pids")
    fs.mkdirSync(pidDir, { recursive: true })
    const port = await allocateEphemeralLoopbackPort()
    const tracePath = path.join(homeDir, "drain-trace.json")
    const serverScript = path.join(homeDir, "mock-qwen4-sidecar.cjs")

    fs.writeFileSync(
      serverScript,
      [
        'const fs = require("node:fs");',
        'const http = require("node:http");',
        `const port = ${port};`,
        `const tracePath = ${JSON.stringify(tracePath)};`,
        "const trace = [];",
        "let inFlight = 2;",
        "let draining = false;",
        "const save = () => fs.writeFileSync(tracePath, JSON.stringify(trace), 'utf8');",
        "const srv = http.createServer((req, res) => {",
        '  if (req.method === "POST" && req.url === "/v1/abort") {',
        '    let body = "";',
        '    req.on("data", (c) => { body += c; });',
        '    req.on("end", () => {',
        "      draining = true;",
        '      trace.push({ step: "abort", parsed: JSON.parse(body || "{}"), inFlight }); save();',
        "      setTimeout(() => { inFlight = 1; save(); }, 60);",
        "      setTimeout(() => { inFlight = 0; trace.push({ step: 'drained_zero', inFlight: 0 }); save(); }, 130);",
        '      res.writeHead(200, { "content-type": "application/json" });',
        '      res.end(JSON.stringify({ ok: true, aborted: 2, in_flight_requests: inFlight, draining: true }));',
        "    });",
        "    return;",
        "  }",
        '  if (req.url === "/health") {',
        '    trace.push({ step: "health", inFlight, draining }); save();',
        '    res.writeHead(200, { "content-type": "application/json" });',
        '    res.end(JSON.stringify({ ok: true, status: "ok", in_flight_requests: inFlight, draining, gpu_resident_bytes: 20401094656, host_anon_bytes: 805306368, peak_footprint_bytes: 21474836480 }));',
        "    return;",
        "  }",
        "  res.writeHead(404); res.end();",
        "});",
        'srv.listen(port, "127.0.0.1", () => {',
        '  trace.push({ step: "listening", inFlight }); save();',
        "});",
        'process.on("SIGTERM", () => {',
        '  trace.push({ step: "sigterm", inFlight }); save();',
        "  srv.close(() => process.exit(0));",
        "});"
      ].join("\n"),
      "utf8"
    )

    const child = spawn(process.execPath, [serverScript], {
      stdio: "ignore"
    })
    spawnedChildren.push(child)
    expect(child.pid).toBeDefined()
    fs.writeFileSync(path.join(pidDir, `port-${port}.pid`), `${child.pid}\n`, "utf8")

    // Wait for ephemeral sidecar to bind
    const readyDeadline = Date.now() + 4_000
    while (Date.now() < readyDeadline) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/health`, {
          signal: AbortSignal.timeout(250)
        })
        if (res.ok) break
      } catch {
        // retry
      }
      await new Promise((r) => setTimeout(r, 25))
    }

    const stopRes = await stopExistingPsionicOnPort(port, homeDir, fetch, {
      skipProcessScan: true,
      drainTimeoutMs: 3_000,
      drainPollMs: 40,
      sigtermTimeoutMs: 2_000
    })

    expect(stopRes.abortOutcome).toBe("draining")
    expect(stopRes.abortedRequests).toBe(2)
    expect(stopRes.drained).toBe(true)
    expect(stopRes.drainTimedOut).toBe(false)
    expect(stopRes.sigtermSent).toBe(true)
    expect(stopRes.sigkillSent).toBe(false)
    expect(stopRes.residency?.gpuResidentBytes).toBe(20_401_094_656)
    expect(isPidAlive(child.pid!)).toBe(false)
    expect(fs.existsSync(path.join(pidDir, `port-${port}.pid`))).toBe(false)

    const trace = JSON.parse(fs.readFileSync(tracePath, "utf8")) as Array<{
      readonly step: string
      readonly inFlight: number
      readonly parsed?: Record<string, unknown>
    }>
    const abortIdx = trace.findIndex((t) => t.step === "abort")
    const drainedIdx = trace.findIndex((t) => t.step === "drained_zero")
    const sigtermIdx = trace.findIndex((t) => t.step === "sigterm")
    expect(abortIdx).toBeGreaterThanOrEqual(0)
    expect(trace[abortIdx]?.parsed).toEqual({ abort_all: true })
    expect(drainedIdx).toBeGreaterThan(abortIdx)
    expect(sigtermIdx).toBeGreaterThan(drainedIdx)
    expect(trace[sigtermIdx]?.inFlight).toBe(0)

    // (b) Legacy pre-SYB-06 sidecar returning 404 on POST /v1/abort -> immediate SIGTERM without SIGKILL
    const legacyPort = await allocateEphemeralLoopbackPort()
    const legacyScript = path.join(homeDir, "legacy-404.cjs")
    fs.writeFileSync(
      legacyScript,
      [
        'const http = require("node:http");',
        "const srv = http.createServer((req, res) => {",
        '  if (req.url === "/health") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ok: true })); return; }',
        "  res.writeHead(404); res.end();",
        "});",
        `srv.listen(${legacyPort}, "127.0.0.1");`,
        'process.on("SIGTERM", () => { srv.closeAllConnections?.(); srv.close(() => process.exit(0)); });'
      ].join("\n"),
      "utf8"
    )
    const legacyChild = spawn(process.execPath, [legacyScript], { stdio: "ignore" })
    spawnedChildren.push(legacyChild)
    fs.writeFileSync(path.join(pidDir, `port-${legacyPort}.pid`), `${legacyChild.pid}\n`, "utf8")
    const legacyReadyDeadline = Date.now() + 3_000
    while (Date.now() < legacyReadyDeadline) {
      try {
        const res = await fetch(`http://127.0.0.1:${legacyPort}/health`, { signal: AbortSignal.timeout(200) })
        if (res.ok) break
      } catch {
        // retry
      }
      await new Promise((r) => setTimeout(r, 20))
    }
    const legacyRes = await stopExistingPsionicOnPort(legacyPort, homeDir, fetch, {
      skipProcessScan: true,
      drainTimeoutMs: 5_000,
      sigtermTimeoutMs: 1_500
    })
    expect(legacyRes.abortOutcome).toBe("unsupported")
    expect(legacyRes.drainElapsedMs).toBe(0)
    expect(legacyRes.sigtermSent).toBe(true)
    expect(legacyRes.sigkillSent).toBe(false)
    expect(isPidAlive(legacyChild.pid!)).toBe(false)

    // (c) Wedged sidecar ignoring drain and SIGTERM -> bounded SIGKILL fallback
    const wedgedPort = await allocateEphemeralLoopbackPort()
    const wedgedScript = path.join(homeDir, "wedged.cjs")
    fs.writeFileSync(
      wedgedScript,
      [
        'const http = require("node:http");',
        "const srv = http.createServer((req, res) => {",
        '  if (req.method === "POST" && req.url === "/v1/abort") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ok: true, aborted: 1, in_flight_requests: 1, draining: true })); return; }',
        '  if (req.url === "/health") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ok: true, in_flight_requests: 1, draining: true })); return; }',
        "  res.writeHead(404); res.end();",
        "});",
        `srv.listen(${wedgedPort}, "127.0.0.1");`,
        'process.on("SIGTERM", () => {});'
      ].join("\n"),
      "utf8"
    )
    const wedgedChild = spawn(process.execPath, [wedgedScript], { stdio: "ignore" })
    spawnedChildren.push(wedgedChild)
    fs.writeFileSync(path.join(pidDir, `port-${wedgedPort}.pid`), `${wedgedChild.pid}\n`, "utf8")
    const wedgedReadyDeadline = Date.now() + 3_000
    while (Date.now() < wedgedReadyDeadline) {
      try {
        const res = await fetch(`http://127.0.0.1:${wedgedPort}/health`, { signal: AbortSignal.timeout(200) })
        if (res.ok) break
      } catch {
        // retry
      }
      await new Promise((r) => setTimeout(r, 20))
    }
    const wedgedRes = await stopExistingPsionicOnPort(wedgedPort, homeDir, fetch, {
      skipProcessScan: true,
      abortTimeoutMs: 150,
      drainTimeoutMs: 200,
      drainPollMs: 40,
      sigtermTimeoutMs: 160,
      sigkillWaitMs: 500
    })
    expect(wedgedRes.drainTimedOut).toBe(true)
    expect(wedgedRes.sigtermSent).toBe(true)
    expect(wedgedRes.sigkillSent).toBe(true)
    expect(isPidAlive(wedgedChild.pid!)).toBe(false)
  })

  it("surfaces zero-sudo gpu_resident_bytes, host_anon_bytes, peak_footprint_bytes, in_flight_requests, and draining in /doctor and /status", async () => {
    const tmp = makeTempDir("oa-psi-syb06-doctor-status-")
    const cwd = path.join(tmp, "repo")
    const managedDir = path.join(tmp, "managed")
    fs.mkdirSync(cwd, { recursive: true })
    fs.mkdirSync(managedDir, { recursive: true })

    const gpuResidentBytes = 20_937_965_568 // ~19.50 GiB
    const hostAnonBytes = 1_342_177_280 // 1.25 GiB
    const peakFootprintBytes = 22_817_013_760 // 21.25 GiB

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (url.startsWith("http://127.0.0.1:8093/v1/models")) {
        return new Response(JSON.stringify({ data: [{ id: "local/pq4a" }] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      if (url.startsWith("http://127.0.0.1:8093/server_info")) {
        return new Response(
          JSON.stringify({
            ok: true,
            status: "ok",
            active_backend: "metal",
            engine_build: "psionic-qwen4-syb06",
            model_id: "local/pq4a",
            kv_dtype: "kv_q8",
            max_ctx: 131_072,
            max_slots: 2,
            in_flight_requests: 1,
            draining: false,
            gpu_resident_bytes: gpuResidentBytes,
            host_anon_bytes: hostAnonBytes,
            peak_footprint_bytes: peakFootprintBytes,
            kernel_cache_hit: true,
            compile_ms: 17,
            kernel_cache_timeout_fallbacks: 0,
            sandbox: {
              confined: true,
              mechanism: "seatbelt",
              trust_manifest_sha256: "a".repeat(64)
            }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return new Response("not found", { status: 404 })
    }

    const probed = await probePsionicServerInfo("http://127.0.0.1:8093/v1", {
      fetchImpl: mockFetch,
      enforceLocalOnly: true
    })
    expect(probed?.props.gpuResidentBytes).toBe(gpuResidentBytes)
    expect(probed?.props.hostAnonBytes).toBe(hostAnonBytes)
    expect(probed?.props.peakFootprintBytes).toBe(peakFootprintBytes)
    expect(probed?.props.inFlightRequests).toBe(1)
    expect(probed?.props.draining).toBe(false)
    expect(probed?.props.kernelCacheTimeoutFallbacks).toBe(0)
    expect(probed?.props.sandbox).toEqual({
      confined: true,
      mechanism: "seatbelt",
      trustManifestSha256: "a".repeat(64)
    })

    // 1. psionic-code doctor (human + verbose + json)
    const report = await runDoctorChecks({
      cwd,
      homeDir: tmp,
      managedSettingsDir: managedDir,
      fetchImpl: mockFetch,
      execImpl: async (cmd) => {
        if (cmd === "rg") return { ok: true, stdout: "ripgrep 14.1.0", stderr: "", code: 0 }
        if (cmd === "git") return { ok: true, stdout: "main", stderr: "", code: 0 }
        return { ok: true, stdout: "ok", stderr: "", code: 0 }
      }
    })
    const portsCheck = report.checks.find((c) => c.id === "psionic-ports")
    expect(portsCheck?.status).toBe("pass")
    expect(portsCheck?.summary).toContain("gpu 19.50 GiB")
    expect(portsCheck?.summary).toContain("host anon 1.25 GiB")
    expect(portsCheck?.summary).toContain("peak 21.25 GiB")
    expect(portsCheck?.summary).toContain("confined:seatbelt")
    expect(portsCheck?.detail).toContain(`gpu_resident_bytes=${gpuResidentBytes}`)
    expect(portsCheck?.detail).toContain(`host_anon_bytes=${hostAnonBytes}`)
    expect(portsCheck?.detail).toContain(`peak_footprint_bytes=${peakFootprintBytes}`)
    expect(portsCheck?.detail).toContain(
      `sandbox: confined=true · mechanism=seatbelt · trust_manifest_sha256=${"a".repeat(64)}`
    )

    const formattedDefault = formatDoctorReport(report)
    expect(formattedDefault).toContain("gpu 19.50 GiB · host anon 1.25 GiB · peak 21.25 GiB")
    expect(formattedDefault).toContain("confined:seatbelt")
    const formattedVerbose = formatDoctorReport(report, { verbose: true })
    expect(formattedVerbose).toContain(`gpu_resident_bytes=${gpuResidentBytes}`)
    expect(formattedVerbose).toContain("mechanism=seatbelt")

    // 2. /status formatting via ChatSession
    const ep: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "local/pq4a"
    }
    const session = new ChatSession(
      ep,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      cwd,
      undefined,
      { persistGoal: false }
    )
    const adapter = (
      session as unknown as {
        createCommandAdapter(): Parameters<typeof executeStatusSlashCommand>[0]
      }
    ).createCommandAdapter()
    const statusRes = await executeStatusSlashCommand(adapter, "", { fetchImpl: mockFetch })
    expect(statusRes.text).toContain(
      "Residency:    gpu 19.50 GiB · host anon 1.25 GiB · peak 21.25 GiB · in-flight 1 · kernel-cache hit · compile 17ms"
    )
  })

  it("enforces UMA residency memory-cap watchdog & receipt fields in pq4aBench.ts", async () => {
    const GIB = 1024 ** 3
    const serverPayload = {
      model_id: "local/pq4a",
      backend: "psionic-metal",
      kernel_cache_hit: true,
      compile_ms: 22,
      in_flight_requests: 0,
      draining: false,
      gpu_resident_bytes: 19 * GIB,
      host_anon_bytes: 1.5 * GIB,
      peak_footprint_bytes: 21.5 * GIB,
      roofline: {
        source: "cached",
        gemm_source: "metal_f16",
        bandwidth_gbs: 540,
        peak_tflops_4k: 60,
        sustained_tflops_8k: 42,
        c1_step_bytes: 2_800_000_000,
        verify_bytes: 2_650_000_000,
        draft_bytes: 150_000_000,
        ceiling_c1_tok_s: 215,
        ceiling_cN_tok_s: 500,
        ceiling_prefill_4k_tok_s: 2400,
        ceiling_prefill_32k_tok_s: 1950,
        max_full_ctx_slots: 2,
        last_c1_tok_s: 90,
        pct_of_c1_ceiling: 41.9
      }
    }

    const rf = parseServerRooflineInfo(serverPayload)
    expect(rf?.gpuResidentBytes).toBe(19 * GIB)
    expect(rf?.hostAnonBytes).toBe(1.5 * GIB)
    expect(rf?.peakFootprintBytes).toBe(21.5 * GIB)
    expect(rf?.compileMs).toBe(22)

    const theory = buildInferenceTheoryReport({
      loopId: "rsi-uma-1",
      objective: "Reach 110 tok/s decode",
      roofline: rf
    })
    expect(theory.markdown).toContain("Self-Reported UMA Residency")
    expect(theory.markdown).toContain("19.00 GiB")
    expect(theory.markdown).toContain("21.50 GiB")

    const mockFetch: typeof fetch = async () =>
      new Response(JSON.stringify(serverPayload), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    const liveResidency = await fetchServerResidencyInfo({
      baseUrl: "http://127.0.0.1:8093/v1",
      fetchImpl: mockFetch
    })
    expect(liveResidency?.gpuResidentBytes).toBe(19 * GIB)
    expect(liveResidency?.hostAnonBytes).toBe(1.5 * GIB)
    expect(liveResidency?.peakFootprintBytes).toBe(21.5 * GIB)

    // Within 27 GiB cap -> ok
    const okCap = evaluateResidencyCapWatchdog({
      residency: liveResidency,
      admittedCapBytes: 27 * GIB
    })
    expect(okCap.ok).toBe(true)
    expect(okCap.exceeded).toBe(false)
    expect(okCap.flags).toEqual([])

    // Exceeding 20 GiB cap -> FOOTPRINT_EXCEEDED & voided wave!
    const overCap = evaluateResidencyCapWatchdog({
      residency: liveResidency,
      admittedCapBytes: 20 * GIB
    })
    expect(overCap.ok).toBe(false)
    expect(overCap.exceeded).toBe(true)
    expect(overCap.flags).toEqual(["FOOTPRINT_EXCEEDED"])

    const acSnap: BenchEnvSnapshot = {
      platform: "darwin",
      powerSource: "ac",
      onBattery: false,
      thermalLevel: 0,
      observedAtMs: 1000
    }
    const envGuard = evaluateBenchEnvGuard(acSnap, acSnap, {
      gpuResidentBytes: 19 * GIB,
      hostAnonBytes: 1.5 * GIB,
      peakFootprintBytes: 21.5 * GIB,
      admittedCapBytes: 20 * GIB
    })
    expect(envGuard.voided).toBe(true)
    expect(envGuard.flags).toContain("FOOTPRINT_EXCEEDED")

    const rejectedPromo = evaluateInterleavedPromotion({
      ctlPre: {
        repCount: 6,
        failedCount: 0,
        primaryMedian: 85,
        peakFootprintBytes: 19 * GIB,
        admittedCapBytes: 20 * GIB
      },
      cand: {
        repCount: 6,
        failedCount: 0,
        primaryMedian: 95,
        gpuResidentBytes: 19 * GIB,
        hostAnonBytes: 1.5 * GIB,
        peakFootprintBytes: 21.5 * GIB,
        admittedCapBytes: 20 * GIB
      },
      ctlPost: {
        repCount: 6,
        failedCount: 0,
        primaryMedian: 86,
        peakFootprintBytes: 19 * GIB,
        admittedCapBytes: 20 * GIB
      }
    })
    expect(rejectedPromo.promoted).toBe(false)
    expect(rejectedPromo.verdict).toBe("voided_env")
    expect(rejectedPromo.reason).toContain("FOOTPRINT_EXCEEDED")
  })
})
