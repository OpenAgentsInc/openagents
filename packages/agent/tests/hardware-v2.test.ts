// Firm reason: 6 (Unit tests for decoupled Psionic hardware probe v2, multi-GPU sysfs/SMI fallback, GB10 unified CUDA, NPU/iGPU filtering, contention, and driver floor #14358).
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkNvidiaDriverFloor,
  isVramContended,
  normalizeGpuDevices,
  parseNvidiaDriverMajor,
  parseNvidiaSmiCsv,
  probeHardware,
  probeLinuxSysfsGpus,
  psionicQwen4ExeName,
  resolvePsionicProbeBinary,
  selectPrimaryGpuDevice,
} from "../src/sidecars/hardware.ts";

describe("Decoupled Multi-GPU & OS-Fallback Hardware Probe v2 (#14358)", () => {
  it("resolves psionic-qwen4-serve(.exe) in strict precedence order before legacy psionic-inkling-serve", () => {
    expect(psionicQwen4ExeName("win32")).toBe("psionic-qwen4-serve.exe");
    expect(psionicQwen4ExeName("darwin")).toBe("psionic-qwen4-serve");
    expect(psionicQwen4ExeName("linux")).toBe("psionic-qwen4-serve");

    const allPresent = new Set<string>([
      "/env/psionic-qwen4-serve",
      "/app/resources/psionic/psionic-qwen4-serve",
      "/repo/psionic/build/psionic-qwen4-serve",
      "/Users/christopherdavid/work/psionic/psionic/build/psionic-qwen4-serve",
      "/home/u/.openagents/bin/psionic-qwen4-serve",
      "/home/u/.openagents/bin/psionic-inkling-serve",
    ]);

    const baseOpts = {
      platform: "darwin" as const,
      arch: "arm64",
      resourcesPath: "/app/resources",
      isPackaged: false,
      repoRoot: "/repo",
      homeDir: "/home/u",
    };

    // 1. OA_PSIONIC_QWEN4_BIN
    expect(
      resolvePsionicProbeBinary({
        ...baseOpts,
        env: { OA_PSIONIC_QWEN4_BIN: "/env/psionic-qwen4-serve" },
        existsSync: (p) => allPresent.has(p),
      }),
    ).toBe("/env/psionic-qwen4-serve");

    // 2. <resourcesPath>/psionic/psionic-qwen4-serve
    allPresent.delete("/env/psionic-qwen4-serve");
    expect(
      resolvePsionicProbeBinary({
        ...baseOpts,
        env: {},
        existsSync: (p) => allPresent.has(p),
      }),
    ).toBe("/app/resources/psionic/psionic-qwen4-serve");

    // 3a. <repoRoot>/psionic/build/psionic-qwen4-serve
    allPresent.delete("/app/resources/psionic/psionic-qwen4-serve");
    expect(
      resolvePsionicProbeBinary({
        ...baseOpts,
        env: {},
        existsSync: (p) => allPresent.has(p),
      }),
    ).toBe("/repo/psionic/build/psionic-qwen4-serve");

    // 3b. Dev worktree fallback (/Users/christopherdavid/work/psionic/psionic/build/psionic-qwen4-serve)
    allPresent.delete("/repo/psionic/build/psionic-qwen4-serve");
    expect(
      resolvePsionicProbeBinary({
        ...baseOpts,
        env: {},
        existsSync: (p) => allPresent.has(p),
      }),
    ).toBe("/Users/christopherdavid/work/psionic/psionic/build/psionic-qwen4-serve");

    // 4. ~/.openagents/bin/psionic-qwen4-serve
    allPresent.delete("/Users/christopherdavid/work/psionic/psionic/build/psionic-qwen4-serve");
    expect(
      resolvePsionicProbeBinary({
        ...baseOpts,
        env: {},
        existsSync: (p) => allPresent.has(p),
      }),
    ).toBe("/home/u/.openagents/bin/psionic-qwen4-serve");

    // 5. Legacy fallback to psionic-inkling-serve
    allPresent.delete("/home/u/.openagents/bin/psionic-qwen4-serve");
    expect(
      resolvePsionicProbeBinary({
        ...baseOpts,
        env: {},
        existsSync: (p) => allPresent.has(p),
      }),
    ).toBe("/home/u/.openagents/bin/psionic-inkling-serve");
  });

  it("probes cleanly when ONLY psionic-qwen4-serve is present on disk (psionic-inkling-serve absent)", async () => {
    const qwenBin = "/home/u/.openagents/bin/psionic-qwen4-serve";
    const invokedCmds: Array<{ file: string; args: readonly string[] }> = [];

    const report = await probeHardware({
      platform: "darwin",
      arch: "arm64",
      env: {},
      resourcesPath: "/missing",
      isPackaged: true,
      repoRoot: null,
      homeDir: "/home/u",
      diskProbePath: os.tmpdir(),
      existsSync: (p) => p === qwenBin || p === os.tmpdir(),
      execFileFn: async (file, args) => {
        invokedCmds.push({ file, args });
        return {
          stdout: JSON.stringify({
            schema_version: 2,
            ok: true,
            backend: "metal",
            device_name: "Apple M4 Max",
            unified_memory: true,
            system_ram_mb: 65536,
            working_set_mb: 49152,
            apple_family: 9,
            gpu_vram_total_mb: 0,
            gpu_vram_free_mb: 0,
            sm_major: 0,
            sm_minor: 0,
            has_nvrtc: false,
            has_ptx: false,
            recommended_ctx: 32768,
            error: null,
          }),
          stderr: "",
        };
      },
    });

    expect(invokedCmds).toEqual([{ file: qwenBin, args: ["--probe-hw"] }]);
    expect(report.schemaVersion).toBe(2);
    expect(report.ok).toBe(true);
    expect(report.binaryPath).toBe(qwenBin);
    expect(report.backend).toBe("metal");
    expect(report.deviceName).toBe("Apple M4 Max");
    expect(report.devices).toHaveLength(1);
    expect(report.devices[0]).toMatchObject({
      vendor: "apple",
      memoryType: "unified",
      vramTotalMB: 65536,
      vramFreeMB: 49152,
      supportedByEngine: true,
      integratedIgpu: false,
      diagnosticCode: null,
    });
  });

  it("falls back to bounded read-only OS probes (<= 3000 ms, windowsHide: true) on darwin-arm64 and linux/win32 when neither sidecar is staged", async () => {
    const seenCalls: Array<{ file: string; timeout: number; windowsHide: boolean }> = [];

    const macFallback = await probeHardware({
      platform: "darwin",
      arch: "arm64",
      env: {},
      isPackaged: true,
      resourcesPath: "/empty",
      homeDir: "/empty",
      totalMemBytes: 48 * 1024 ** 3,
      timeoutMs: 9000, // OS fallback must still clamp to <= 3000 ms
      diskProbePath: os.tmpdir(),
      existsSync: (p) => p === os.tmpdir(),
      execFileFn: async (file, _args, options) => {
        seenCalls.push({ file, timeout: options.timeout, windowsHide: options.windowsHide });
        return { stdout: "Apple M4 Pro\n", stderr: "" };
      },
    });

    expect(seenCalls).toHaveLength(1);
    expect(seenCalls[0]!.file).toBe("sysctl");
    expect(seenCalls[0]!.timeout).toBeLessThanOrEqual(3000);
    expect(seenCalls[0]!.windowsHide).toBe(true);
    expect(macFallback.ok).toBe(true);
    expect(macFallback.binaryPath).toBeNull();
    expect(macFallback.backend).toBe("metal");
    expect(macFallback.deviceName).toBe("Apple M4 Pro");
    expect(macFallback.workingSetMB).toBe(36864);
    expect(macFallback.appleFamily).toBe(9);
    expect(macFallback.probeError).toBeNull();

    // Linux nvidia-smi multi-GPU OS fallback with no sidecar binary on disk
    const linuxCalls: Array<{ file: string; timeout: number; windowsHide: boolean }> = [];
    const linuxReport = await probeHardware({
      platform: "linux",
      arch: "x64",
      env: {},
      isPackaged: true,
      resourcesPath: "/empty",
      homeDir: "/empty",
      drmRootPath: "/nonexistent-drm",
      totalMemBytes: 64 * 1024 ** 3,
      diskProbePath: os.tmpdir(),
      existsSync: (p) => p === os.tmpdir(),
      readdirSyncFn: () => {
        throw new Error("ENOENT");
      },
      execFileFn: async (file, _args, options) => {
        linuxCalls.push({ file, timeout: options.timeout, windowsHide: options.windowsHide });
        return {
          stdout: [
            "0, NVIDIA GeForce RTX 3060, 12288, 11800, 8.6, 570.124.04",
            "1, NVIDIA GeForce RTX 4090, 24564, 14000, 8.9, 570.124.04",
          ].join("\n"),
          stderr: "",
        };
      },
    });

    expect(linuxCalls[0]!.file).toBe("nvidia-smi");
    expect(linuxCalls[0]!.timeout).toBeLessThanOrEqual(3000);
    expect(linuxCalls[0]!.windowsHide).toBe(true);
    expect(linuxReport.schemaVersion).toBe(2);
    expect(linuxReport.ok).toBe(true);
    expect(linuxReport.backend).toBe("cuda");
    expect(linuxReport.driverVersion).toBe("570.124.04");
    expect(linuxReport.cudaDriverFloorOk).toBe(true);
    // Selects higher-capability RTX 4090 as primary
    expect(linuxReport.deviceName).toBe("NVIDIA GeForce RTX 4090");
    expect(linuxReport.gpuVramTotalGB).toBe(24);
    expect(linuxReport.gpuVramFreeMB).toBe(14000);
    expect(linuxReport.devices).toHaveLength(2);
    const rtx4090 = linuxReport.devices.find((d) => d.index === 1)!;
    expect(rtx4090.vramUsedByOthersMB).toBe(10564);
    expect(rtx4090.contentionWarning).toBe(true);
  });

  it("classifies lone arm64 NVIDIA GB10 / GB200 with [N/A] dedicated VRAM as unified memory with 0.75 * systemRamMB free", async () => {
    const gb10Report = await probeHardware({
      platform: "linux",
      arch: "arm64",
      env: {},
      isPackaged: true,
      resourcesPath: "/empty",
      homeDir: "/empty",
      totalMemBytes: 128 * 1024 ** 3, // 131,072 MB
      diskProbePath: os.tmpdir(),
      existsSync: (p) => p === os.tmpdir(),
      readdirSyncFn: () => [],
      execFileFn: async () => ({
        stdout: "0, NVIDIA GB10, [N/A], [N/A], 12.1, 570.133.20\n",
        stderr: "",
      }),
    });

    expect(gb10Report.ok).toBe(true);
    expect(gb10Report.backend).toBe("cuda");
    expect(gb10Report.unifiedMemory).toBe(true);
    expect(gb10Report.systemRamMB).toBe(131072);
    expect(gb10Report.gpuVramTotalMB).toBe(131072);
    expect(gb10Report.gpuVramFreeMB).toBe(Math.round(131072 * 0.75));
    expect(gb10Report.workingSetMB).toBe(98304);
    expect(gb10Report.cudaDriverFloorOk).toBe(true);
    expect(gb10Report.devices).toHaveLength(1);
    expect(gb10Report.devices[0]).toMatchObject({
      vendor: "nvidia",
      name: "NVIDIA GB10",
      memoryType: "unified",
      vramTotalMB: 131072,
      vramFreeMB: 98304,
      contentionWarning: false,
      smMajor: 12,
      smMinor: 1,
      supportedByEngine: true,
      diagnosticCode: null,
    });
  });

  it("filters out Windows-on-Arm [N/A] phantom NPU rows and excludes secondary 2-CU iGPUs next to discrete GPUs", () => {
    const parsedSmi = parseNvidiaSmiCsv(
      [
        "0, [N/A], [N/A], [N/A], [N/A], 572.16",
        "1, NVIDIA GeForce RTX 4070 Laptop GPU, 8188, 7900, 8.9, 572.16",
      ].join("\n"),
    );

    const winArmDevices = normalizeGpuDevices({
      rawDevices: [
        ...parsedSmi.devices,
        {
          index: 2,
          vendor: "amd",
          name: "AMD Radeon Graphics (2-CU Raphael)",
          vramTotalMB: 512,
          vramFreeMB: 480,
          gttTotalMB: 16384,
          computeUnits: 2,
        },
      ],
      platform: "win32",
      arch: "arm64",
      systemRamMB: 32768,
      driverVersion: parsedSmi.driverVersion,
    });

    // Phantom 0 MB NPU row is completely excluded; RTX 4070 + marked secondary iGPU remain.
    expect(winArmDevices.some((d) => d.name === "N/A")).toBe(false);
    expect(winArmDevices).toHaveLength(2);

    const rtx = winArmDevices.find((d) => d.vendor === "nvidia")!;
    const igpu = winArmDevices.find((d) => d.vendor === "amd")!;
    expect(rtx.integratedIgpu).toBe(false);
    expect(rtx.supportedByEngine).toBe(true);
    expect(igpu.integratedIgpu).toBe(true);
    expect(igpu.supportedByEngine).toBe(false);

    const primary = selectPrimaryGpuDevice(winArmDevices);
    expect(primary?.name).toBe("NVIDIA GeForce RTX 4070 Laptop GPU");
  });

  it("detects standalone AMD Strix Halo APUs (gtt >= 32 GiB or gpu_metrics v2/v3), discrete AMD RDNA, and Intel Arc from Linux sysfs", () => {
    const drmRoot = "/fake/sys/class/drm";

    // 1. Standalone AMD Strix Halo APU (512 MiB carveout + 64 GiB GTT + gpu_metrics format v2)
    const metricsV2 = Buffer.alloc(16);
    metricsV2.writeUInt16LE(16, 0);
    metricsV2.writeUInt8(2, 2);
    metricsV2.writeUInt8(4, 3);

    const strixFiles: Record<string, Buffer | string> = {
      [path.join(drmRoot, "card0/device/vendor")]: "0x1002\n",
      [path.join(drmRoot, "card0/device/device")]: "0x1586\n",
      [path.join(drmRoot, "card0/device/product_name")]: "AMD Radeon 8060S Strix Halo\n",
      [path.join(drmRoot, "card0/device/mem_info_vram_total")]: String(512 * 1024 * 1024),
      [path.join(drmRoot, "card0/device/mem_info_gtt_total")]: String(64 * 1024 ** 3),
      [path.join(drmRoot, "card0/device/mem_info_gtt_used")]: String(4 * 1024 ** 3),
      [path.join(drmRoot, "card0/device/gpu_metrics")]: metricsV2,
    };

    const strixRaw = probeLinuxSysfsGpus({
      drmRootPath: drmRoot,
      readdirSyncFn: () => ["card0", "card0-DP-1", "version"],
      readFileSyncFn: (p) => {
        if (p in strixFiles) return strixFiles[p]!;
        throw new Error("ENOENT");
      },
    });
    const strixNormalized = normalizeGpuDevices({
      rawDevices: strixRaw,
      platform: "linux",
      arch: "x64",
      systemRamMB: 131072,
    });
    expect(strixNormalized).toHaveLength(1);
    expect(strixNormalized[0]).toMatchObject({
      vendor: "amd",
      name: "AMD Radeon 8060S Strix Halo",
      pciDeviceId: "0x1586",
      memoryType: "unified",
      vramTotalMB: 65536,
      vramFreeMB: 61440,
      integratedIgpu: false,
      supportedByEngine: false,
      diagnosticCode: "amd_unified_apu_detected",
    });

    // 2. Discrete AMD RDNA (24 GiB VRAM) + Intel Arc B580 (12 GiB lmem_total_bytes)
    const discreteFiles: Record<string, string> = {
      [path.join(drmRoot, "card0/device/vendor")]: "0x1002\n",
      [path.join(drmRoot, "card0/device/device")]: "0x744c\n",
      [path.join(drmRoot, "card0/device/mem_info_vram_total")]: String(24 * 1024 ** 3),
      [path.join(drmRoot, "card0/device/mem_info_vram_used")]: String(1 * 1024 ** 3),
      [path.join(drmRoot, "card1/device/vendor")]: "0x8086\n",
      [path.join(drmRoot, "card1/device/device")]: "0xe20b\n",
      [path.join(drmRoot, "card1/device/lmem_total_bytes")]: String(12 * 1024 ** 3),
    };
    const discreteRaw = probeLinuxSysfsGpus({
      drmRootPath: drmRoot,
      readdirSyncFn: () => ["card0", "card1"],
      readFileSyncFn: (p) => {
        if (p in discreteFiles) return discreteFiles[p]!;
        throw new Error("ENOENT");
      },
    });
    const discreteNormalized = normalizeGpuDevices({
      rawDevices: discreteRaw,
      platform: "linux",
      arch: "x64",
      systemRamMB: 65536,
    });
    expect(discreteNormalized).toHaveLength(2);
    expect(discreteNormalized[0]).toMatchObject({
      vendor: "amd",
      memoryType: "discrete",
      vramTotalMB: 24576,
      integratedIgpu: false,
      diagnosticCode: "amd_discrete_detected",
    });
    expect(discreteNormalized[1]).toMatchObject({
      vendor: "intel",
      memoryType: "discrete",
      vramTotalMB: 12288,
      integratedIgpu: false,
      diagnosticCode: "intel_arc_detected",
    });
  });

  it("enforces NVIDIA driver floors (>= 570 for Blackwell smMajor >= 12, >= 535 otherwise) and contention threshold", () => {
    expect(parseNvidiaDriverMajor("570.124.04")).toBe(570);
    expect(parseNvidiaDriverMajor("[N/A]")).toBeNull();

    // Blackwell (SM 12.0) on driver 565 -> fails 570 floor
    expect(
      checkNvidiaDriverFloor({ driverVersion: "565.90", smMajor: 12, platform: "linux" }),
    ).toEqual({
      ok: false,
      minDriverMajor: 570,
      detectedMajor: 565,
      diagnosticCode: "driver_too_old",
    });
    expect(
      checkNvidiaDriverFloor({ driverVersion: "565.90", smMajor: 12, platform: "win32" }),
    ).toEqual({
      ok: false,
      minDriverMajor: 570,
      detectedMajor: 565,
      diagnosticCode: "windows_driver_update_required",
    });
    expect(
      checkNvidiaDriverFloor({ driverVersion: "572.16", smMajor: 12, platform: "win32" }).ok,
    ).toBe(true);

    // Ada (SM 8.9) on driver 535 -> passes; on 525 -> fails
    expect(
      checkNvidiaDriverFloor({ driverVersion: "535.183.01", smMajor: 8, platform: "linux" }).ok,
    ).toBe(true);
    expect(
      checkNvidiaDriverFloor({ driverVersion: "525.147.05", smMajor: 8, platform: "linux" }),
    ).toMatchObject({
      ok: false,
      minDriverMajor: 535,
      diagnosticCode: "driver_too_old",
    });

    // Contention warning formula: vramUsedByOthersMB > max(4096, round(vramTotalMB * 0.10))
    expect(isVramContended(24576, 4096)).toBe(false);
    expect(isVramContended(24576, 4097)).toBe(true);
    expect(isVramContended(81920, 8000)).toBe(false); // 10% of 81920 is 8192
    expect(isVramContended(81920, 8500)).toBe(true);
  });
});
