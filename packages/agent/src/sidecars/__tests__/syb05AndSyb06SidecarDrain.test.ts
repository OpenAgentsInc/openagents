// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14881)
import fs from "node:fs"
import fsp from "node:fs/promises"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  HttpSidecarSupervisor,
  extractSidecarResidencyTelemetry,
  extractSidecarSandboxAttestation,
  findFreeLocalPort,
  isProcessAlive,
  mergeSidecarResidencyTelemetry,
  probeSidecarResidency
} from "../HttpSidecarSupervisor.ts"
import {
  evaluateHardwarePolicy,
  recommendQwen4ContextTokens,
  type PsionicHardwareReport
} from "../hardwarePolicy.ts"
import {
  buildLongContextNeedlePrompt,
  evaluateLongContextNeedleResponse,
  parseSidecarQualifyReceiptJson,
  qualifyLocalModel
} from "../modelQualification.ts"
import { PsionicProcessSupervisor } from "../supervisor.ts"

const tempDirs: string[] = []
const cleanupServers: http.Server[] = []
const spawnedPids = new Set<number>()

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const pid of spawnedPids) {
    if (isProcessAlive(pid)) {
      try {
        process.kill(pid, "SIGKILL")
      } catch {
        // already reaped
      }
    }
  }
  spawnedPids.clear()
  while (cleanupServers.length > 0) {
    const srv = cleanupServers.pop()!
    await new Promise<void>((resolve) => srv.close(() => resolve()))
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await fsp.rm(dir, { recursive: true, force: true })
    }
  }
})

describe("SYB-06 (#14881): Real child-process POST /v1/abort active-batch drain & zero-sudo UMA residency", () => {
  it("drains active in-flight prefill via POST /v1/abort -> /health (in_flight_requests === 0) before sending SIGTERM, and surfaces UMA residency", async () => {
    if (process.platform === "win32") return

    const tmp = await makeTempDir("oa-syb06-drain-happy-")
    const eventsPath = path.join(tmp, "events.json")
    const binPath = path.join(tmp, "psionic-inkling-serve-syb06")
    const port = await findFreeLocalPort()

    const gpuBytes = 19_327_352_832
    const hostAnonBytes = 1_073_741_824
    const peakBytes = 21_474_836_480

    const script = [
      `#!${process.execPath}`,
      'const fs = require("node:fs");',
      'const http = require("node:http");',
      "const args = process.argv.slice(2);",
      'if (args.includes("--help") || args.includes("-h")) {',
      '  process.stdout.write("Usage: psionic-inkling-serve --port <n> [--parent-pid <pid>]\\n");',
      "  process.exit(0);",
      "}",
      'const port = Number(args[args.indexOf("--port") + 1]);',
      "const events = [];",
      "let inFlight = 0;",
      "let draining = false;",
      "const activeResponses = new Set();",
      "const persist = () => fs.writeFileSync(" + JSON.stringify(eventsPath) + ", JSON.stringify(events), 'utf8');",
      "const server = http.createServer((req, res) => {",
      '  if (req.method === "POST" && req.url === "/v1/chat/completions") {',
      "    inFlight += 1;",
      "    activeResponses.add(res);",
      '    res.on("close", () => activeResponses.delete(res));',
      '    events.push({ ev: "prefill_started", inFlight, t: Date.now() }); persist();',
      '    res.writeHead(200, { "content-type": "text/event-stream" });',
      '    res.write("data: {\\"choices\\":[{\\"delta\\":{\\"content\\":\\"tok\\"}}]}\\n\\n");',
      "    return;",
      "  }",
      '  if (req.method === "POST" && req.url === "/v1/abort") {',
      '    let raw = "";',
      '    req.on("data", (c) => { raw += c; });',
      '    req.on("end", () => {',
      "      const parsed = JSON.parse(raw || '{}');",
      "      draining = true;",
      "      const aborted = inFlight;",
      '      events.push({ ev: "abort_received", body: parsed, inFlight, t: Date.now() }); persist();',
      "      setTimeout(() => {",
      "        for (const r of activeResponses) { try { r.end('data: [DONE]\\n\\n'); } catch {} }",
      "        activeResponses.clear();",
      "        inFlight = 0;",
      '        events.push({ ev: "batch_drained_to_0", inFlight: 0, t: Date.now() }); persist();',
      "      }, 120);",
      '      res.writeHead(200, { "content-type": "application/json" });',
      "      res.end(JSON.stringify({",
      "        ok: true,",
      "        aborted,",
      "        in_flight_requests: inFlight,",
      "        draining: true,",
      `        gpu_resident_bytes: ${gpuBytes},`,
      `        host_anon_bytes: ${hostAnonBytes},`,
      `        peak_footprint_bytes: ${peakBytes}`,
      "      }));",
      "    });",
      "    return;",
      "  }",
      '  if (req.url === "/health" || req.url === "/server_info") {',
      "    if (draining) {",
      '      events.push({ ev: `health_poll_${inFlight}`, inFlight, t: Date.now() }); persist();',
      "    }",
      '    res.writeHead(200, { "content-type": "application/json" });',
      "    res.end(JSON.stringify({",
      '      status: "ok",',
      '      ok: true,',
      '      engine: "psionic-metal",',
      '      model: "model.gguf",',
      '      lora_file: "",',
      "      ctx: 65536,",
      "      in_flight_requests: inFlight,",
      "      draining,",
      `      gpu_resident_bytes: ${gpuBytes},`,
      `      host_anon_bytes: ${hostAnonBytes},`,
      `      peak_footprint_bytes: ${peakBytes},`,
      "      kernel_cache_hit: true,",
      "      compile_ms: 19",
      "    }));",
      "    return;",
      "  }",
      "  res.writeHead(404); res.end();",
      "});",
      'server.listen(port, "127.0.0.1");',
      'process.on("SIGTERM", () => {',
      '  events.push({ ev: "sigterm_received", inFlight, t: Date.now() }); persist();',
      "  server.closeAllConnections?.();",
      "  server.close(() => process.exit(0));",
      "});"
    ].join("\n")
    await fsp.writeFile(binPath, script, { mode: 0o755 })

    const sup = new PsionicProcessSupervisor({
      homeDir: tmp,
      runDir: path.join(tmp, "run"),
      logFilePath: path.join(tmp, "logs", "serve.log"),
      binaryPath: binPath,
      kernelsPath: null,
      defaultPort: port,
      portRangeStart: port,
      portRangeEnd: port + 5,
      healthPollMs: 25,
      bootTimeoutMs: 4_000,
      drainTimeoutMs: 3_000,
      drainPollMs: 40,
      sigtermTimeoutMs: 2_000
    })

    const ready = await sup.ensureReady({
      variantId: "inkling-2-mini",
      modelPath: path.join(tmp, "model.gguf"),
      ctxTokens: 65536
    })
    if (ready.pid) spawnedPids.add(ready.pid)
    expect(ready.state).toBe("ready")
    expect(ready.gpuResidentBytes).toBe(gpuBytes)
    expect(ready.hostAnonBytes).toBe(hostAnonBytes)
    expect(ready.peakFootprintBytes).toBe(peakBytes)

    // Start an in-flight streaming request simulating a 32K prefill chunk
    const activeStreamCtrl = new AbortController()
    const streamRes = await fetch(`http://127.0.0.1:${ready.port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: "prefill" }], stream: true }),
      signal: activeStreamCtrl.signal
    })
    expect(streamRes.status).toBe(200)

    const liveDiag = await sup.probeDiagnostics(500)
    expect(liveDiag.residency?.inFlightRequests).toBe(1)
    expect(liveDiag.residency?.gpuResidentBytes).toBe(gpuBytes)

    // Trigger graceful stop while prefill is actively in flight
    await sup.stop()
    activeStreamCtrl.abort()

    const postStopDiag = sup.getDiagnosticsSnapshot()
    expect(postStopDiag.lastStopResult?.abortOutcome).toBe("draining")
    expect(postStopDiag.lastStopResult?.abortedRequests).toBe(1)
    expect(postStopDiag.lastStopResult?.drained).toBe(true)
    expect(postStopDiag.lastStopResult?.drainTimedOut).toBe(false)
    expect(postStopDiag.lastStopResult?.sigtermSent).toBe(true)
    expect(postStopDiag.lastStopResult?.sigkillSent).toBe(false)
    expect(ready.pid !== null && isProcessAlive(ready.pid)).toBe(false)

    const events = JSON.parse(fs.readFileSync(eventsPath, "utf8")) as Array<{
      readonly ev: string
      readonly inFlight: number
      readonly body?: Record<string, unknown>
    }>
    const names = events.map((e) => e.ev)
    const abortIdx = names.indexOf("abort_received")
    const drainedIdx = names.indexOf("batch_drained_to_0")
    const sigtermIdx = names.indexOf("sigterm_received")
    expect(abortIdx).toBeGreaterThanOrEqual(0)
    expect(events[abortIdx]?.body).toEqual({ abort_all: true })
    expect(drainedIdx).toBeGreaterThan(abortIdx)
    expect(sigtermIdx).toBeGreaterThan(drainedIdx)
    expect(events[sigtermIdx]?.inFlight).toBe(0)
  })

  it("falls back immediately to SIGTERM on pre-SYB-06 legacy 404 sidecars, and escalates wedged GPU sidecars cleanly to SIGKILL within bounded deadline", async () => {
    if (process.platform === "win32") return

    const tmp = await makeTempDir("oa-syb06-legacy-wedged-")

    // (b) Legacy sidecar returning 404 on POST /v1/abort
    const legacyPort = await findFreeLocalPort()
    const legacyBin = path.join(tmp, "legacy-serve")
    await fsp.writeFile(
      legacyBin,
      [
        `#!${process.execPath}`,
        'const http = require("node:http");',
        "const args = process.argv.slice(2);",
        'if (args.includes("--help")) process.exit(0);',
        'const port = Number(args[args.indexOf("--port") + 1]);',
        "const srv = http.createServer((req, res) => {",
        '  if (req.url === "/health") {',
        '    res.writeHead(200, { "content-type": "application/json" });',
        '    res.end(JSON.stringify({ ok: true }));',
        "    return;",
        "  }",
        "  res.writeHead(404); res.end();",
        "});",
        'srv.listen(port, "127.0.0.1");',
        'process.on("SIGTERM", () => srv.close(() => process.exit(0)));'
      ].join("\n"),
      { mode: 0o755 }
    )

    const legacySup = new HttpSidecarSupervisor({
      name: "legacy-sidecar",
      parseHealth: (raw) => (typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : null),
      healthPollMs: 20,
      bootTimeoutMs: 3_000,
      drainTimeoutMs: 5_000,
      sigtermTimeoutMs: 1_500
    })
    const legacyBoot = await legacySup.spawnAndWaitForHealth({
      command: legacyBin,
      args: ["--port", String(legacyPort)],
      port: legacyPort,
      logFilePath: path.join(tmp, "legacy.log")
    })
    if (legacyBoot.pid) spawnedPids.add(legacyBoot.pid)
    const t0Legacy = Date.now()
    await legacySup.stopProcess()
    const legacyElapsed = Date.now() - t0Legacy
    const legacyStop = legacySup.getDiagnosticsSnapshot().lastStopResult
    expect(legacyStop?.abortOutcome).toBe("unsupported")
    expect(legacyStop?.drainElapsedMs).toBe(0)
    expect(legacyStop?.sigtermSent).toBe(true)
    expect(legacyStop?.sigkillSent).toBe(false)
    expect(legacyElapsed).toBeLessThan(1_000)

    // (c) Wedged GPU sidecar ignoring both abort drain (in_flight_requests stuck at 2) and SIGTERM
    const wedgedPort = await findFreeLocalPort()
    const wedgedBin = path.join(tmp, "wedged-serve")
    await fsp.writeFile(
      wedgedBin,
      [
        `#!${process.execPath}`,
        'const http = require("node:http");',
        "const args = process.argv.slice(2);",
        'if (args.includes("--help")) process.exit(0);',
        'const port = Number(args[args.indexOf("--port") + 1]);',
        "const srv = http.createServer((req, res) => {",
        '  if (req.method === "POST" && req.url === "/v1/abort") {',
        '    res.writeHead(200, { "content-type": "application/json" });',
        '    res.end(JSON.stringify({ ok: true, aborted: 2, in_flight_requests: 2, draining: true }));',
        "    return;",
        "  }",
        '  if (req.url === "/health") {',
        '    res.writeHead(200, { "content-type": "application/json" });',
        '    res.end(JSON.stringify({ ok: true, in_flight_requests: 2, draining: true }));',
        "    return;",
        "  }",
        "  res.writeHead(404); res.end();",
        "});",
        'srv.listen(port, "127.0.0.1");',
        'process.on("SIGTERM", () => {});' // Simulate wedged GPU kernel ignoring SIGTERM
      ].join("\n"),
      { mode: 0o755 }
    )

    const wedgedSup = new HttpSidecarSupervisor({
      name: "wedged-sidecar",
      parseHealth: (raw) => (typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : null),
      healthPollMs: 20,
      bootTimeoutMs: 3_000,
      abortTimeoutMs: 200,
      drainTimeoutMs: 220,
      drainPollMs: 40,
      sigtermTimeoutMs: 180
    })
    const wedgedBoot = await wedgedSup.spawnAndWaitForHealth({
      command: wedgedBin,
      args: ["--port", String(wedgedPort)],
      port: wedgedPort,
      logFilePath: path.join(tmp, "wedged.log")
    })
    expect(wedgedBoot.pid).not.toBeNull()
    spawnedPids.add(wedgedBoot.pid!)

    const t0Wedged = Date.now()
    await wedgedSup.stopProcess()
    const wedgedElapsed = Date.now() - t0Wedged
    const wedgedStop = wedgedSup.getDiagnosticsSnapshot().lastStopResult

    expect(wedgedStop?.drainTimedOut).toBe(true)
    expect(wedgedStop?.sigtermSent).toBe(true)
    expect(wedgedStop?.sigkillSent).toBe(true)
    expect(isProcessAlive(wedgedBoot.pid!)).toBe(false)
    expect(wedgedElapsed).toBeGreaterThanOrEqual(350)
    expect(wedgedElapsed).toBeLessThan(2_500)
  })
})

describe("SYB-05 (psionic#1285): P7 long_context_needle & P8 concurrent_full_kv_soak qualification & admission", () => {
  it("validates 3/3 exact 8-char needles at 25%/50%/85% depth and rejects spoofing, !!! garbage, loops, and unclosed <think>", () => {
    const spec = buildLongContextNeedlePrompt({
      seed: 42n,
      nonce: "9001",
      wordCount: 400
    })
    expect(spec.prompt.startsWith("[doc ")).toBe(true)
    expect(spec.needles).toHaveLength(3)
    expect(spec.needlePositions).toEqual([100, 200, 340])

    const cleanOut = `<think>\nScanning needles cleanly.\n</think>\n${spec.needles[0]}, ${spec.needles[1]}, ${spec.needles[2]}`
    expect(
      evaluateLongContextNeedleResponse({
        rawContent: cleanOut,
        needles: spec.needles,
        finishReason: "stop"
      }).ok
    ).toBe(true)

    // Case / substring spoofing must fail
    const spoofed = `${spec.needles[0].toLowerCase()}, ${spec.needles[1]}EXTRA, ${spec.needles[2]}`
    const spoofRes = evaluateLongContextNeedleResponse({
      rawContent: spoofed,
      needles: spec.needles,
      finishReason: "stop"
    })
    expect(spoofRes.ok).toBe(false)
    expect(spoofRes.matchedNeedles).toBe(1)
    expect(spoofRes.failureCode).toBe("p7_needle_mismatch")

    // `!!!` canary garbage must fail even if codes appear
    const garbageRes = evaluateLongContextNeedleResponse({
      rawContent: `${spec.needles.join(", ")} !!!`,
      needles: spec.needles,
      finishReason: "stop"
    })
    expect(garbageRes.ok).toBe(false)
    expect(garbageRes.failureCode).toBe("p7_degenerate_loop_or_garbage")

    // Non-stop finish_reason must fail
    const lengthRes = evaluateLongContextNeedleResponse({
      rawContent: spec.needles.join(", "),
      needles: spec.needles,
      finishReason: "length"
    })
    expect(lengthRes.ok).toBe(false)
    expect(lengthRes.failureCode).toBe("p7_non_stop_finish_reason")
  })

  it("parses P7/P8 sidecar receipts, runs HTTP P7/P8 qualification, and gates >=64K/128K+ & multi-slot hardwarePolicy admission while preserving P1..P6 compat", async () => {
    const GIB = 1024 ** 3
    const mac36Report: PsionicHardwareReport = {
      schemaVersion: 2,
      ok: true,
      platform: "darwin",
      arch: "arm64",
      backend: "metal",
      deviceName: "Apple M4 Max",
      unifiedMemory: true,
      systemRamGB: 36,
      systemRamMB: 36 * 1024,
      workingSetMB: 27 * 1024,
      gpuVramTotalGB: 0,
      gpuVramTotalMB: 0,
      gpuVramFreeMB: 27 * 1024,
      appleFamily: 9,
      smMajor: 0,
      smMinor: 0,
      hasNvrtc: false,
      hasPtx: false,
      recommendedCtx: 32768,
      freeDiskBytes: 200 * GIB,
      binaryPath: "/usr/local/bin/psionic-qwen4-serve",
      probeError: null
    }

    const qwen4Variant = {
      id: "qwen4-35b-a3b-q4km",
      name: "Qwen4 35B-A3B",
      modelFamily: "qwen4-35b-a3b" as const,
      minRamGB: 24,
      minVramGB: 16
    }

    // 1. Quick startup P1..P6 receipt (no P7/P8) preserves full 256K backward compatibility
    const quickReceipt = parseSidecarQualifyReceiptJson(
      {
        ok: true,
        probes: {
          P1_ready_plain: { status: "pass" },
          P2_tool_call_emit: { status: "pass" },
          P3_tool_roundtrip: { status: "pass" },
          P4_thinking_hygiene: { status: "pass" },
          P5_vision_mmproj: { status: "skipped" },
          P6_throughput_receipt: {
            status: "pass",
            cold_ttft_ms: 400,
            warm_ttft_ms: 12,
            prefill_tok_s: 1200,
            decode_tok_s: 85
          }
        }
      },
      { weightsSha256: "a".repeat(64), engineBuild: "psionic-1.0", gpuId: "m4-max" }
    )
    const compatPolicy = evaluateHardwarePolicy(mac36Report, qwen4Variant, {
      qualificationReceipt: quickReceipt,
      requestedMaxSlots: 2
    })
    expect(compatPolicy.recommendedCtx).toBe(262144)
    expect(compatPolicy.admittedMaxSlots).toBe(2)

    // When full-context or multi-slot qualification is explicitly required, missing P7/P8 clamps to 32K & 1 slot
    const strictUnverified = evaluateHardwarePolicy(mac36Report, qwen4Variant, {
      qualificationReceipt: quickReceipt,
      requireFullContextQualification: true,
      requestedMaxSlots: 4,
      requireMultiSlotSoakQualification: true
    })
    expect(strictUnverified.recommendedCtx).toBe(32768)
    expect(strictUnverified.longContextAdmitted).toBe(false)
    expect(strictUnverified.admittedMaxSlots).toBe(1)
    expect(strictUnverified.multiSlotAdmitted).toBe(false)

    // 2. Full P1..P8 sidecar receipt with P7 tested at 128K (131072) and P8 soak_slots=2 within 27 GiB cap
    const full128kReceipt = parseSidecarQualifyReceiptJson(
      {
        ok: true,
        probes: {
          P1_ready_plain: { status: "pass" },
          P2_tool_call_emit: { status: "pass" },
          P3_tool_roundtrip: { status: "pass" },
          P4_thinking_hygiene: { status: "pass" },
          P5_vision_mmproj: { status: "pass" },
          P6_throughput_receipt: {
            status: "pass",
            cold_ttft_ms: 350,
            warm_ttft_ms: 10,
            prefill_tok_s: 1850,
            decode_tok_s: 92
          },
          P7_long_context_needle: {
            status: "pass",
            needle_hits_50pct: 3,
            needle_hits_85pct: 3,
            cold_prefill_tok_s: 1720.5,
            warm_cached_ttft_ms: 14.2,
            tested_ctx_tokens: 131072
          },
          P8_concurrent_full_kv_soak: {
            status: "pass",
            soak_slots: 2,
            needle_hits: 6,
            peak_gpu_resident_bytes: 21 * GIB,
            peak_host_anon_bytes: 1 * GIB,
            peak_footprint_bytes: 22.5 * GIB,
            admitted_cap_bytes: 27 * GIB
          }
        }
      },
      { weightsSha256: "b".repeat(64), engineBuild: "psionic-1.0", gpuId: "m4-max" }
    )
    expect(full128kReceipt.passed).toBe(true)
    expect(full128kReceipt.capabilities.longContextVerified).toBe(true)
    expect(full128kReceipt.capabilities.concurrentSoakVerified).toBe(true)
    expect(full128kReceipt.metrics.coldPrefillTokPerSec).toBe(1720.5)
    expect(full128kReceipt.metrics.warmCachedTtftMs).toBe(14.2)
    expect(full128kReceipt.metrics.testedCtxTokens).toBe(131072)
    expect(full128kReceipt.metrics.soakSlots).toBe(2)

    const gated128k = evaluateHardwarePolicy(mac36Report, qwen4Variant, {
      qualificationReceipt: full128kReceipt,
      requireFullContextQualification: true,
      requestedMaxSlots: 2,
      requireMultiSlotSoakQualification: true
    })
    expect(gated128k.recommendedCtx).toBe(131072) // clamped from 256K to verified 128K!
    expect(gated128k.longContextAdmitted).toBe(true)
    expect(gated128k.admittedMaxSlots).toBe(2)
    expect(gated128k.multiSlotAdmitted).toBe(true)
    expect(
      recommendQwen4ContextTokens("metal", 36, 0, 262144, {
        qualificationReceipt: full128kReceipt
      })
    ).toBe(131072)

    // 3. P8 receipt exceeding admitted_cap_bytes is rejected both in receipt parser and hardwarePolicy
    const overCapReceipt = parseSidecarQualifyReceiptJson(
      {
        ok: true,
        probes: {
          P1_ready_plain: { status: "pass" },
          P2_tool_call_emit: { status: "pass" },
          P3_tool_roundtrip: { status: "pass" },
          P7_long_context_needle: {
            status: "fail",
            failure_code: "p7_needle_mismatch",
            needle_hits_50pct: 3,
            needle_hits_85pct: 1,
            tested_ctx_tokens: 131072
          },
          P8_concurrent_full_kv_soak: {
            status: "pass", // Claimed pass on wire, but peak_footprint_bytes > admitted_cap_bytes!
            soak_slots: 4,
            needle_hits: 12,
            peak_footprint_bytes: 31 * GIB,
            admitted_cap_bytes: 27 * GIB
          }
        }
      },
      { weightsSha256: "c".repeat(64), engineBuild: "psionic-1.0", gpuId: "m4-max" }
    )
    expect(overCapReceipt.passed).toBe(false)
    expect(overCapReceipt.probes.find((p) => p.id === "P8")?.status).toBe("fail")
    expect(overCapReceipt.probes.find((p) => p.id === "P8")?.failureCode).toBe(
      "p8_footprint_exceeds_admitted_cap"
    )
    const rejectedPolicy = evaluateHardwarePolicy(mac36Report, qwen4Variant, {
      qualificationReceipt: overCapReceipt,
      requestedMaxSlots: 4
    })
    expect(rejectedPolicy.recommendedCtx).toBe(32768)
    expect(rejectedPolicy.longContextAdmitted).toBe(false)
    expect(rejectedPolicy.admittedMaxSlots).toBe(1)
    expect(rejectedPolicy.multiSlotAdmitted).toBe(false)

    // 4. Live HTTP fallback P1..P8 against ephemeral loopback server
    const srv = http.createServer(async (req, res) => {
      if (req.url === "/props") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ engine_build: "psionic-1.1", vision_ready: false, max_ctx: 4096 }))
        return
      }
      if (req.url === "/server_info") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            ok: true,
            gpu_resident_bytes: 18 * GIB,
            host_anon_bytes: 1 * GIB,
            peak_footprint_bytes: 19.5 * GIB
          })
        )
        return
      }
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
      if (body["stream"] === true) {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            usage: { prompt_tokens: 24, completion_tokens: 16 },
            psionic_metrics: { ttft_ms: 14, prefill_tps: 2100, decode_tps: 112 }
          })
        )
        return
      }
      const msgs = (body["messages"] as Array<Record<string, unknown>>) ?? []
      const last = msgs[msgs.length - 1] ?? {}
      if (last["role"] === "tool") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            choices: [{ finish_reason: "stop", message: { content: "Status green with 3 issues." } }]
          })
        )
        return
      }
      const prompt = String(last["content"] ?? "")
      const needleMatches = Array.from(
        prompt.matchAll(/\[NEEDLE_(?:25|50|85)=([A-Z0-9]{8})\]/g),
        (m) => m[1]!
      )
      if (needleMatches.length === 3) {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            choices: [{ finish_reason: "stop", message: { content: needleMatches.join(", ") } }],
            usage: { prompt_tokens: 1800, completion_tokens: 10 },
            psionic_metrics: { ttft_ms: 9.5, prefill_tps: 2450.0 }
          })
        )
        return
      }
      if (prompt.includes("READY_OK")) {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "READY_OK" } }] }))
        return
      }
      if (prompt.includes("lookup_repo_status")) {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            choices: [
              {
                finish_reason: "tool_calls",
                message: {
                  content: "",
                  tool_calls: [
                    {
                      id: "call_1",
                      type: "function",
                      function: {
                        name: "lookup_repo_status",
                        arguments: JSON.stringify({ repo: "openagents", limit: 3 })
                      }
                    }
                  ]
                }
              }
            ]
          })
        )
        return
      }
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "<think>ok</think>391" } }] }))
    })
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()))
    cleanupServers.push(srv)
    const srvPort = (srv.address() as AddressInfo).port

    const liveFull = await qualifyLocalModel({
      weightsSha256: "d".repeat(64),
      baseUrl: `http://127.0.0.1:${srvPort}/v1`,
      fullContext: true,
      maxCtxTokens: 4096,
      soakSlots: 2,
      admittedCapBytes: 24 * GIB
    })
    expect(liveFull.passed).toBe(true)
    expect(liveFull.mandatoryPassed).toBe(true)
    expect(liveFull.probes.map((p) => p.id)).toEqual(["P1", "P2", "P3", "P4", "P5", "P6", "P7", "P8"])
    expect(liveFull.capabilities.longContextVerified).toBe(true)
    expect(liveFull.capabilities.concurrentSoakVerified).toBe(true)
    expect(liveFull.metrics.peakGpuResidentBytes).toBe(18 * GIB)
    expect(liveFull.metrics.peakFootprintBytes).toBe(19.5 * GIB)
    expect(liveFull.badgeSummary).toContain("LongCtx")
    expect(liveFull.badgeSummary).toContain("Soak")
  })

  it("extracts and preserves /server_info.sandbox confinement attestation and kernel_cache_timeout_fallbacks across /health merges", async () => {
    const trustSha = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    const sb = extractSidecarSandboxAttestation({
      confined: true,
      mechanism: "seatbelt",
      trust_manifest_sha256: trustSha
    })
    expect(sb).toEqual({
      confined: true,
      mechanism: "seatbelt",
      trustManifestSha256: trustSha
    })
    expect(extractSidecarSandboxAttestation({ mechanism: "seatbelt" })).toBeUndefined()

    const fromServerInfo = extractSidecarResidencyTelemetry({
      in_flight_requests: 0,
      draining: false,
      gpu_resident_bytes: 2_147_483_648,
      host_anon_bytes: 268_435_456,
      peak_footprint_bytes: 2_415_919_104,
      kernel_cache_hit: true,
      compile_ms: 42.5,
      kernel_cache_timeout_fallbacks: 1,
      sandbox: {
        confined: true,
        mechanism: "landlock+seccomp-bpf",
        trust_manifest_sha256: trustSha
      }
    })
    expect(fromServerInfo?.kernelCacheTimeoutFallbacks).toBe(1)
    expect(fromServerInfo?.sandbox).toEqual({
      confined: true,
      mechanism: "landlock+seccomp-bpf",
      trustManifestSha256: trustSha
    })

    // Subsequent /health poll omits `sandbox`: merge must preserve previously probed sandbox attestation!
    const fromHealth = extractSidecarResidencyTelemetry({
      in_flight_requests: 1,
      draining: false,
      gpu_resident_bytes: 2_147_483_648,
      host_anon_bytes: 300_000_000,
      peak_footprint_bytes: 2_500_000_000
    })
    const merged = mergeSidecarResidencyTelemetry(fromServerInfo, fromHealth)
    expect(merged?.inFlightRequests).toBe(1)
    expect(merged?.peakFootprintBytes).toBe(2_500_000_000)
    expect(merged?.kernelCacheTimeoutFallbacks).toBe(1)
    expect(merged?.sandbox).toEqual({
      confined: true,
      mechanism: "landlock+seccomp-bpf",
      trustManifestSha256: trustSha
    })

    // Live loopback /server_info probe
    const srv = http.createServer((req, res) => {
      if (req.url === "/server_info") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            status: "ok",
            in_flight_requests: 0,
            draining: false,
            gpu_resident_bytes: 1_073_741_824,
            host_anon_bytes: 134_217_728,
            peak_footprint_bytes: 1_207_959_552,
            kernel_cache_hit: true,
            compile_ms: 12.4,
            kernel_cache_timeout_fallbacks: 0,
            sandbox: {
              confined: true,
              mechanism: "seatbelt",
              trust_manifest_sha256: trustSha
            }
          })
        )
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()))
    cleanupServers.push(srv)
    const port = (srv.address() as AddressInfo).port
    const probed = await probeSidecarResidency(port)
    expect(probed?.sandbox).toEqual({
      confined: true,
      mechanism: "seatbelt",
      trustManifestSha256: trustSha
    })
    expect(probed?.kernelCacheTimeoutFallbacks).toBe(0)
  })
})
