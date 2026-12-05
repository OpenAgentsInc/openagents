// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14359)
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { inspectLocalGgufFile } from "../src/sidecars/ggufInspector.ts";
import {
  BYTES_PER_GIB,
  estimateInferenceMemory,
  evaluateMemoryFit,
  kvCacheBytesPerElem,
  memoryInputFromInspection,
} from "../src/sidecars/memoryEstimator.ts";

describe("Architecture-Exact Inference Memory Estimator & Fit Evaluator (#14359)", () => {
  it("computes exact bytes per KV element across bf16, f16, q8_0, q4_0, and iq4_nl", () => {
    expect(kvCacheBytesPerElem("bf16")).toBe(2.0);
    expect(kvCacheBytesPerElem("f16")).toBe(2.0);
    expect(kvCacheBytesPerElem("q8_0")).toBe(34 / 32);
    expect(kvCacheBytesPerElem("q4_0")).toBe(18 / 32);
    expect(kvCacheBytesPerElem("iq4_nl")).toBe(18 / 32);
  });

  it("separates Qwen4 GPU-resident trunk weights from CPU-mmap PLE and scales 10 QSA layers + indexer across 32K..256K", async () => {
    // Catalog Qwen4-35B-A3B Q4_K_M byte splits:
    // expectedBytes = 36_007_915_136 (33.53 GiB), gpuResidentBytes = 24_764_705_216 (23.06 GiB), pleMmapBytes = 14_080_315_392 (13.11 GiB)
    const baseInput = {
      architecture: "qwen4exp",
      sizeBytes: 36_007_915_136,
      gpuResidentBytes: 24_764_705_216,
      pleMmapBytes: 14_080_315_392,
      mtpBytes: 1_288_913_120,
      mmprojBytes: 902_822_368,
    };

    const est32kQ8 = estimateInferenceMemory(baseInput, {
      ctxTokens: 32_768,
      kvCacheDtype: "q8_0",
      parallel: 1,
    });
    expect(est32kQ8.gpuResidentWeightsBytes).toBe(24_764_705_216);
    expect(est32kQ8.pleMmapBytes).toBe(14_080_315_392);
    expect(est32kQ8.pleMmapGiB).toBeCloseTo(14_080_315_392 / BYTES_PER_GIB, 5);
    expect(est32kQ8.companionBytes).toBe(1_288_913_120 + 902_822_368);
    expect(est32kQ8.computeWorkspaceGiB).toBeCloseTo(
      0.35 + 0.015 * (24_764_705_216 / BYTES_PER_GIB),
      6,
    );
    expect(est32kQ8.recurrentStateBytes).toBe(66_846_720);
    expect(est32kQ8.hostCheckpointBytes).toBe(2 * 66_846_720);

    // Compare 256K across bf16 vs q8_0 vs q4_0
    const est256kBf16 = estimateInferenceMemory(
      { architecture: "qwen4exp", sizeBytes: 24_764_705_216 },
      { ctxTokens: 262_144, kvCacheDtype: "bf16" },
    );
    const est256kQ8 = estimateInferenceMemory(
      { architecture: "qwen4exp", sizeBytes: 24_764_705_216 },
      { ctxTokens: 262_144, kvCacheDtype: "q8_0" },
    );
    const est256kQ4 = estimateInferenceMemory(
      { architecture: "qwen4exp", sizeBytes: 24_764_705_216 },
      { ctxTokens: 262_144, kvCacheDtype: "q4_0" },
    );

    // 10 QSA layers * 2 KV heads * (256 + 256) * 2 B * 262,144 = 5.00 GiB exact main KV
    expect(est256kBf16.fullAttentionKvGiB).toBeCloseTo(5.0, 5);
    // QSA MQA k_pool indexer: 10 * (262144 / 4) * 128 * 2 B = 160 MiB = 0.15625 GiB
    expect(est256kBf16.qsaIndexerGiB).toBeCloseTo(0.15625, 5);
    // q8_0 KV = 5.0 * (34/64) = 2.65625 GiB
    expect(est256kQ8.fullAttentionKvGiB).toBeCloseTo(2.65625, 5);
    // q4_0 KV = 5.0 * (18/64) = 1.40625 GiB
    expect(est256kQ4.fullAttentionKvGiB).toBeCloseTo(1.40625, 5);
    expect(est256kQ4.totalDeviceGiB).toBeLessThan(est256kQ8.totalDeviceGiB);
    expect(est256kQ8.totalDeviceGiB).toBeLessThan(est256kBf16.totalDeviceGiB);

    // Verify end-to-end integration with real Qwen4-35B-A3B-Q4_K_M.gguf header on disk when present
    const realQwen4Path =
      "/Users/christopherdavid/.openagents/models/qwen4-35b-a3b/Qwen4-35B-A3B-Q4_K_M.gguf";
    if (fs.existsSync(realQwen4Path)) {
      const inspected = await inspectLocalGgufFile(realQwen4Path);
      expect(inspected.ok).toBe(true);
      if (inspected.ok) {
        const fromGguf = estimateInferenceMemory(
          memoryInputFromInspection(inspected.inspection, {
            gpuResidentBytes: 24_764_705_216,
            pleMmapBytes: 14_080_315_392,
          }),
          { ctxTokens: 131_072, kvCacheDtype: "q8_0" },
        );
        expect(fromGguf.fullAttentionKvGiB).toBeCloseTo(1.328125, 5);
        expect(fromGguf.recurrentStateBytes).toBe(66_846_720);
      }
    }
  });

  it("bounds sliding-window KV cells at min(ctxTokens, ceil((slidingWindow * parallel + 512) / 256) * 256)", () => {
    const swaModel = {
      architecture: "inkling2_loop",
      sizeBytes: 17_627_940_768,
      blockCount: 24,
      attentionLayerCount: 24,
      slidingWindow: 1024,
      slidingWindowLayerCount: 20, // 20 SWA layers + 4 full-attention layers
      headCountKv: 8,
      keyLength: 128,
      valueLength: 128,
    };

    const est32k = estimateInferenceMemory(swaModel, {
      ctxTokens: 32_768,
      kvCacheDtype: "bf16",
      parallel: 1,
    });
    const est256k = estimateInferenceMemory(swaModel, {
      ctxTokens: 262_144,
      kvCacheDtype: "bf16",
      parallel: 1,
    });

    // ceil((1024 * 1 + 512) / 256) * 256 = 1536 cells regardless of 32K vs 256K!
    expect(est32k.slidingWindowCells).toBe(1536);
    expect(est256k.slidingWindowCells).toBe(1536);
    expect(est32k.slidingWindowKvBytes).toBe(est256k.slidingWindowKvBytes);
    // Only the 4 full-attention layers grow 8x between 32K and 256K
    expect(est256k.fullAttentionKvBytes).toBe(est32k.fullAttentionKvBytes * 8);

    // Parallel = 3 -> ceil((1024 * 3 + 512) / 256) * 256 = ceil(3584 / 256) * 256 = 3584
    const estPar3 = estimateInferenceMemory(swaModel, {
      ctxTokens: 65_536,
      kvCacheDtype: "bf16",
      parallel: 3,
    });
    expect(estPar3.slidingWindowCells).toBe(3584);
  });

  it("evaluates hardware fit across Metal unified RAM, discrete CUDA 3% display margin, and temporary VRAM contention", () => {
    // 16 GB UD-IQ2_XS at 256K q4_0 KV (~14.0 GiB total device)
    const iq2xs256k = estimateInferenceMemory(
      {
        architecture: "qwen4exp",
        sizeBytes: 24_470_216_704,
        gpuResidentBytes: 12_943_101_440,
        pleMmapBytes: 11_520_258_048,
      },
      { ctxTokens: 262_144, kvCacheDtype: "q4_0" },
    );
    expect(iq2xs256k.totalDeviceGiB).toBeLessThan(15.2);

    // Fits on 16 GB RTX 4080 (`16384 MB` -> `displayMarginGiB = max(0.25, 0.48) = 0.48 GiB`, ceiling `15.52 GiB`)
    const fit4080 = evaluateMemoryFit(iq2xs256k, {
      backend: "cuda",
      vramTotalMB: 16_384,
      vramFreeMB: 15_900,
      workingSetMB: 0,
      systemRamMB: 32_768,
      unifiedMemory: false,
    });
    expect(fit4080.displayMarginGiB).toBeCloseTo(0.48, 5);
    expect(fit4080.fits).toBe(true);
    expect(fit4080.verdict).toBe("fits");
    expect(fit4080.headroomGiB).toBeGreaterThan(0);

    // Temporary VRAM contention on 24 GB RTX 4090 when another process holds 14 GB
    const contention4090 = evaluateMemoryFit(iq2xs256k, {
      backend: "cuda",
      vramTotalMB: 24_576,
      vramFreeMB: 10_240,
      workingSetMB: 0,
      systemRamMB: 65_536,
      unifiedMemory: false,
    });
    expect(contention4090.fits).toBe(false);
    expect(contention4090.verdict).toBe("vram_contention_temporary");
    expect(contention4090.displayMarginGiB).toBeCloseTo(0.72, 5);

    // Permanent insufficient capacity on 8 GB RTX 4060 (`displayMargin = max(0.25, 0.24) = 0.25 GiB`)
    const small4060 = evaluateMemoryFit(iq2xs256k, {
      backend: "cuda",
      vramTotalMB: 8_192,
      vramFreeMB: 8_000,
      workingSetMB: 0,
      systemRamMB: 32_768,
      unifiedMemory: false,
    });
    expect(small4060.displayMarginGiB).toBe(0.25);
    expect(small4060.fits).toBe(false);
    expect(small4060.verdict).toBe("insufficient_capacity");

    // Q4_K_M at 64K q8_0 fits on 36 GB Apple Silicon Mac (`workingSetMB = 27648` = 27 GiB) thanks to PLE mmap
    const q4km64k = estimateInferenceMemory(
      {
        architecture: "qwen4exp",
        sizeBytes: 36_007_915_136,
        gpuResidentBytes: 24_764_705_216,
        pleMmapBytes: 14_080_315_392,
      },
      { ctxTokens: 65_536, kvCacheDtype: "q8_0" },
    );
    const fitM3Max36 = evaluateMemoryFit(q4km64k, {
      backend: "metal",
      vramTotalMB: 0,
      vramFreeMB: 0,
      workingSetMB: 27_648,
      systemRamMB: 36_864,
      unifiedMemory: true,
    });
    expect(fitM3Max36.fits).toBe(true);
    expect(fitM3Max36.verdict).toBe("fits");

    // No GPU backend
    expect(
      evaluateMemoryFit(q4km64k, {
        backend: "none",
        vramTotalMB: 0,
        vramFreeMB: 0,
        workingSetMB: 0,
        systemRamMB: 16_384,
        unifiedMemory: false,
      }).verdict,
    ).toBe("insufficient_capacity");
  });
});
