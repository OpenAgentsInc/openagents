import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  HttpSidecarSupervisor,
  findFreeLocalPort,
  sidecarBinarySupportsFlag,
} from "../HttpSidecarSupervisor.ts";
import {
  computeUsableDeviceBytes,
  evaluateHardwarePolicy,
  isNvidiaUnifiedMemoryDevice,
  type PsionicHardwareReport,
} from "../hardwarePolicy.ts";
import {
  estimateInferenceMemory,
  evaluateMemoryFit,
  isUnifiedMemoryHardware,
} from "../memoryEstimator.ts";
import { PsionicProcessSupervisor } from "../supervisor.ts";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  }
});

describe("AC-04 (#14852): --parent-pid sidecar supervision & NVIDIA GB10 unified memory policy", () => {
  it("appends --parent-pid <pid> in HttpSidecarSupervisor & PsionicProcessSupervisor when binary --help advertises --parent-pid, and omits it on legacy binaries", async () => {
    if (process.platform === "win32") return;

    const tmp = await makeTempDir("oa-sidecar-parent-pid-");
    const argsOutModern = path.join(tmp, "modern-args.json");
    const argsOutLegacy = path.join(tmp, "legacy-args.json");
    const modernBin = path.join(tmp, "psionic-inkling-serve-modern");
    const legacyBin = path.join(tmp, "psionic-inkling-serve-legacy");

    const writeFakeServeBin = async (
      binPath: string,
      argsOut: string,
      advertisesParentPid: boolean,
    ) => {
      const helpLine = advertisesParentPid
        ? "Usage: psionic-inkling-serve --model <gguf> --port <n> [--parent-pid <pid>]"
        : "Usage: psionic-inkling-serve --model <gguf> --port <n>";
      const script = [
        `#!${process.execPath}`,
        'const fs = require("node:fs");',
        'const http = require("node:http");',
        "const args = process.argv.slice(2);",
        'if (args.includes("--help") || args.includes("-h")) {',
        `  process.stdout.write(${JSON.stringify(helpLine + "\n")});`,
        "  process.exit(0);",
        "}",
        `fs.writeFileSync(${JSON.stringify(argsOut)}, JSON.stringify(args), "utf8");`,
        'const portIdx = args.indexOf("--port");',
        "const port = Number(args[portIdx + 1]);",
        "const server = http.createServer((req, res) => {",
        '  if (req.url === "/health") {',
        '    res.writeHead(200, { "content-type": "application/json" });',
        '    res.end(JSON.stringify({ status: "ok", engine: "psionic-metal", model: "model.gguf", lora_file: "", ctx: 8192 }));',
        "    return;",
        "  }",
        "  res.writeHead(404); res.end();",
        "});",
        'server.listen(port, "127.0.0.1");',
        'process.on("SIGTERM", () => server.close(() => process.exit(0)));',
      ].join("\n");
      await fsp.writeFile(binPath, script, { mode: 0o755 });
    };

    await writeFakeServeBin(modernBin, argsOutModern, true);
    await writeFakeServeBin(legacyBin, argsOutLegacy, false);

    expect(await sidecarBinarySupportsFlag(modernBin, "--parent-pid")).toBe(true);
    expect(await sidecarBinarySupportsFlag(legacyBin, "--parent-pid")).toBe(false);
    expect(await sidecarBinarySupportsFlag(process.execPath, "--parent-pid")).toBe(false);

    // 1. Modern binary via PsionicProcessSupervisor -> receives --parent-pid <process.pid>
    const port1 = await findFreeLocalPort();
    const modernSup = new PsionicProcessSupervisor({
      homeDir: tmp,
      runDir: path.join(tmp, "run-modern"),
      logFilePath: path.join(tmp, "logs", "modern.log"),
      binaryPath: modernBin,
      kernelsPath: null,
      defaultPort: port1,
      portRangeStart: port1,
      portRangeEnd: port1 + 10,
      healthPollMs: 25,
      bootTimeoutMs: 4_000,
      stopTimeoutMs: 1_500,
    });
    try {
      const snap = await modernSup.ensureReady({
        variantId: "inkling-2-mini",
        modelPath: path.join(tmp, "model.gguf"),
        ctxTokens: 8192,
      });
      expect(snap.state).toBe("ready");
      const modernArgs = JSON.parse(fs.readFileSync(argsOutModern, "utf8")) as string[];
      const parentIdx = modernArgs.indexOf("--parent-pid");
      expect(parentIdx).toBeGreaterThanOrEqual(0);
      expect(modernArgs[parentIdx + 1]).toBe(String(process.pid));
    } finally {
      await modernSup.stop();
    }

    // 2. Legacy binary via PsionicProcessSupervisor -> omits --parent-pid cleanly
    const port2 = await findFreeLocalPort();
    const legacySup = new PsionicProcessSupervisor({
      homeDir: tmp,
      runDir: path.join(tmp, "run-legacy"),
      logFilePath: path.join(tmp, "logs", "legacy.log"),
      binaryPath: legacyBin,
      kernelsPath: null,
      defaultPort: port2,
      portRangeStart: port2,
      portRangeEnd: port2 + 10,
      healthPollMs: 25,
      bootTimeoutMs: 4_000,
      stopTimeoutMs: 1_500,
    });
    try {
      const snap = await legacySup.ensureReady({
        variantId: "inkling-2-mini",
        modelPath: path.join(tmp, "model.gguf"),
        ctxTokens: 8192,
      });
      expect(snap.state).toBe("ready");
      const legacyArgs = JSON.parse(fs.readFileSync(argsOutLegacy, "utf8")) as string[];
      expect(legacyArgs).not.toContain("--parent-pid");
    } finally {
      await legacySup.stop();
    }

    // 3. HttpSidecarSupervisor with onLogLine streaming + custom parentPid + no duplicate injection
    const port3 = await findFreeLocalPort();
    const argsOutStream = path.join(tmp, "stream-args.json");
    const streamBin = path.join(tmp, "psionic-qwen4-serve-stream");
    await writeFakeServeBin(streamBin, argsOutStream, true);

    const httpSup = new HttpSidecarSupervisor({
      name: "psionic-qwen4-serve",
      parseHealth: (raw) =>
        typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : null,
      healthPollMs: 25,
      bootTimeoutMs: 4_000,
      parentPid: 424242,
    });
    try {
      const lines: string[] = [];
      await httpSup.spawnAndWaitForHealth({
        command: streamBin,
        args: ["--model", "/tmp/m.gguf", "--port", String(port3)],
        port: port3,
        logFilePath: path.join(tmp, "logs", "stream.log"),
        onLogLine: (line) => lines.push(line),
      });
      const streamArgs = JSON.parse(fs.readFileSync(argsOutStream, "utf8")) as string[];
      expect(streamArgs.slice(-2)).toEqual(["--parent-pid", "424242"]);
    } finally {
      await httpSup.stopProcess();
    }
  });

  it("treats NVIDIA GB10 / DGX Spark (sm_121, integratedIgpu: true, shared LPDDR5x) as unified memory without double-counting host + VRAM or recommending CPU layer offload", () => {
    const MIB = 1024 * 1024;
    const GIB = 1024 ** 3;

    expect(
      isNvidiaUnifiedMemoryDevice({
        vendor: "nvidia",
        name: "NVIDIA GB10",
        smMajor: 12,
        smMinor: 1,
        integratedIgpu: true,
        memoryType: "discrete",
      }),
    ).toBe(true);
    expect(
      isNvidiaUnifiedMemoryDevice({
        vendor: "nvidia",
        name: "NVIDIA DGX Spark",
        smMajor: 12,
        smMinor: 1,
      }),
    ).toBe(true);
    expect(
      isNvidiaUnifiedMemoryDevice({
        vendor: "nvidia",
        name: "NVIDIA GeForce RTX 5090",
        smMajor: 12,
        smMinor: 0,
        integratedIgpu: false,
        memoryType: "discrete",
      }),
    ).toBe(false);

    // Simulate raw CUDA cuMemGetInfo report on 128 GB DGX Spark (GB10, sm_121) where
    // CU_DEVICE_ATTRIBUTE_INTEGRATED=1 (`integratedIgpu: true`), `gpuVramTotalMB=131072`
    // mirrors the 128 GB LPDDR5x pool, and legacy `unifiedMemory` was false.
    const rawGb10CudaReport: PsionicHardwareReport = {
      schemaVersion: 2,
      ok: true,
      platform: "linux",
      arch: "arm64",
      binaryPath: "/usr/local/bin/psionic-qwen4-serve",
      backend: "cuda",
      deviceName: "NVIDIA GB10",
      unifiedMemory: false,
      systemRamMB: 131_072,
      systemRamGB: 128,
      workingSetMB: 0,
      appleFamily: 0,
      gpuVramTotalMB: 131_072,
      gpuVramTotalGB: 128,
      gpuVramFreeMB: 118_784,
      smMajor: 12,
      smMinor: 1,
      hasNvrtc: true,
      hasPtx: true,
      recommendedCtx: 32768,
      freeDiskBytes: 500 * GIB,
      driverVersion: "570.133.20",
      cudaDriverFloorOk: true,
      devices: [
        {
          index: 0,
          vendor: "nvidia",
          name: "NVIDIA GB10",
          memoryType: "discrete",
          vramTotalMB: 131_072,
          vramFreeMB: 118_784,
          vramUsedByOthersMB: 12_288,
          contentionWarning: true,
          smMajor: 12,
          smMinor: 1,
          appleFamily: 0,
          integratedIgpu: true,
          interconnectRank: 95,
          supportedByEngine: false,
          diagnosticCode: null,
        },
      ],
      probeError: null,
    };

    const budget = computeUsableDeviceBytes(rawGb10CudaReport);
    expect(budget.isUnifiedCuda).toBe(true);
    // Single 128 GiB pool (never 128 + 128 = 256 GiB) with 75% working-set ceiling (96 GiB = 98,304 MiB)
    expect(budget.vramTotalBytes).toBe(131_072 * MIB);
    expect(budget.uncontendedCapBytes).toBe(98_304 * MIB);
    expect(budget.usableDeviceBytes).toBe(98_304 * MIB);
    expect(budget.displayMarginBytes).toBe(32_768 * MIB);

    const policy = evaluateHardwarePolicy(rawGb10CudaReport, {
      id: "qwen4-35b-a3b-q4_k_m",
      name: "Qwen4 35B-A3B Q4_K_M",
      modelFamily: "qwen4-35b-a3b",
      minRamGB: 24,
      minVramGB: 16,
      expectedBytes: 36_007_915_136,
      gpuResidentBytes: 24_764_705_216,
      pleMmapBytes: 14_080_315_392,
    });
    expect(policy.verdict).toBe("LM_HW_OK");
    expect(policy.supported).toBe(true);
    expect(policy.recommendedCtx).toBe(262_144);
    expect(policy.unifiedMemoryPool).toBe(true);
    expect(policy.recommendCpuLayerOffload).toBe(false);
    expect(policy.reason).toContain("NVIDIA CUDA unified memory ready");

    // Memory estimator also treats GB10 (`sm_121` / `DGX Spark`) as unified memory even if `unifiedMemory: false`
    expect(
      isUnifiedMemoryHardware({
        backend: "cuda",
        vramTotalMB: 131_072,
        vramFreeMB: 120_000,
        workingSetMB: 0,
        systemRamMB: 131_072,
        unifiedMemory: false,
        deviceName: "NVIDIA GB10",
        smMajor: 12,
        smMinor: 1,
        integratedGpu: true,
      }),
    ).toBe(true);

    const qwen4Est = estimateInferenceMemory(
      {
        architecture: "qwen4exp",
        sizeBytes: 36_007_915_136,
        gpuResidentBytes: 24_764_705_216,
        pleMmapBytes: 14_080_315_392,
      },
      { ctxTokens: 262_144, kvCacheDtype: "q8_0" },
    );
    const gb10Fit = evaluateMemoryFit(qwen4Est, {
      backend: "cuda",
      vramTotalMB: 131_072,
      vramFreeMB: 120_000,
      workingSetMB: 0,
      systemRamMB: 131_072,
      unifiedMemory: false,
      deviceName: "NVIDIA GB10",
      smMajor: 12,
      smMinor: 1,
      integratedGpu: true,
    });
    expect(gb10Fit.fits).toBe(true);
    expect(gb10Fit.verdict).toBe("fits");
    expect(gb10Fit.unifiedMemory).toBe(true);
    expect(gb10Fit.recommendCpuLayerOffload).toBe(false);
    // 75% of 128 GiB = 96 GiB working-set ceiling (not 124.16 GiB discrete CUDA ceiling)
    expect(gb10Fit.capacityCeilingGiB).toBe(96);
    expect(gb10Fit.usableDeviceGiB).toBe(96);

    // Rejects a 108 GiB dense model on 128 GB GB10 because unified working set ceiling is 96 GiB
    // (would have falsely fit if treated as 124.16 GiB discrete CUDA VRAM + 128 GiB separate host RAM!)
    const oversized108GiB = estimateInferenceMemory(
      {
        architecture: "llama",
        sizeBytes: 108 * GIB,
        blockCount: 1,
        attentionLayerCount: 1,
        headCountKv: 1,
        keyLength: 64,
        valueLength: 64,
      },
      { ctxTokens: 4096, kvCacheDtype: "q8_0" },
    );
    const oversizedFit = evaluateMemoryFit(oversized108GiB, {
      backend: "cuda",
      vramTotalMB: 131_072,
      vramFreeMB: 125_000,
      workingSetMB: 0,
      systemRamMB: 131_072,
      unifiedMemory: false,
      deviceName: "NVIDIA DGX Spark (GB10)",
      smMajor: 12,
      smMinor: 1,
    });
    expect(oversizedFit.fits).toBe(false);
    expect(oversizedFit.verdict).toBe("insufficient_capacity");
    expect(oversizedFit.unifiedMemory).toBe(true);
    expect(oversizedFit.recommendCpuLayerOffload).toBe(false);
  });
});
