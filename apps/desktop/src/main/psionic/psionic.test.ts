// Firm reason: 6 (Vitest suite for Electron desktop main-process Psionic local model runtime in Node.js)

import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DSPARK_MTP_COMPANION,
  INKLING_2_MINI_IQ4_NL,
  INKLING_2_MINI_UNCENSORED_IQ2M,
  INKLING_2_MINI_UNCENSORED_IQ3S,
  INKLING_2_MINI_UNCENSORED_LORA,
  INKLING_2_MINI_UNCENSORED_MAPLE,
  INKLING_2_MINI_UNCENSORED_Q4K,
  INKLING_MODEL_CATALOG,
  NEMOTRON_DECISION_MODEL_CATALOG,
  PSIONIC_MODEL_CATALOG,
  PsionicLocalModelManager,
  PsionicModelStore,
  PsionicProcessSupervisor,
  QWEN4_35B_A3B_CUSTOM,
  QWEN4_35B_A3B_IQ2XS,
  QWEN4_35B_A3B_IQ2XS_SHARDS,
  QWEN4_35B_A3B_Q4KM,
  QWEN4_35B_A3B_Q8_0,
  QWEN4_GDN_STATE_BYTES,
  QWEN4_MMPROJ_BF16_COMPANION,
  QWEN4_MMPROJ_STEADY_VRAM_BYTES,
  QWEN4_MODEL_CATALOG,
  QWEN4_MTP_Q4KM_COMPANION,
  QWEN4_PLE_VRAM_BYTES,
  PSIONIC_COMPANION_CATALOG,
  estimateQwen4SteadyGpuBytes,
  evaluateHardwarePolicy,
  getBaseVariant,
  getFreeDiskBytes,
  getVariantById,
  maxAllowedQwen4ContextTokens,
  probeHardware,
  recommendQwen4ContextTokens,
  resolvePsionicBinary,
  resolveQwen4KvCacheMode,
  selectDefaultQwen4Variant,
  selectDefaultVariant,
  validateGGUFHeader,
  validateHFToken,
  type PsionicDownloadProgress,
  type PsionicModelVariant,
  type PsionicSecretStorage,
  type PsionicSupervisorSnapshot,
} from "./index.ts";

const tempDirs: string[] = [];
const activeServers: http.Server[] = [];
const activeSupervisors: PsionicProcessSupervisor[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function sha256Hex(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function makeValidInklingGguf(extraBytes = 1024): Buffer {
  const buf = Buffer.alloc(128 + extraBytes, 0x41);
  buf.write("GGUF", 0, "ascii");
  buf.writeUInt32LE(3, 4);
  buf.write("general.architecture\0inkling2_loop", 24, "utf8");
  return buf;
}

function makeValidQwen4Gguf(extraBytes = 1024): Buffer {
  const buf = Buffer.alloc(128 + extraBytes, 0x42);
  buf.write("GGUF", 0, "ascii");
  buf.writeUInt32LE(3, 4);
  buf.write("general.architecture\0qwen4exp", 24, "utf8");
  return buf;
}

async function getFreeLocalPort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function startHttpServer(
  handler: http.RequestListener,
): Promise<{ server: http.Server; baseUrl: string }> {
  const server = http.createServer(handler);
  activeServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

/**
 * Creates a real Node.js script that mimics `psionic-inkling-serve` CLI flags & `/health`.
 */
async function writeMockPsionicServerScript(dir: string): Promise<string> {
  const scriptPath = path.join(dir, "mock-psionic-serve.mjs");
  const script = `
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const args = process.argv.slice(2);
function getFlag(name) {
  const idx = args.indexOf(name);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : "";
}

const port = Number(getFlag("--port"));
const model = path.basename(getFlag("--model"));
const lora = getFlag("--lora") ? path.basename(getFlag("--lora")) : "";
const ctx = Number(getFlag("--ctx") || "8192");
const argsRecordPath = process.env.MOCK_ARGS_OUT;
if (argsRecordPath) {
  fs.appendFileSync(argsRecordPath, JSON.stringify(args) + "\\n");
}
const envRecordPath = process.env.MOCK_ENV_OUT;
if (envRecordPath) {
  fs.appendFileSync(
    envRecordPath,
    JSON.stringify({
      INK_DSPARK: process.env.INK_DSPARK ?? null,
      INK_MTP_PATH: process.env.INK_MTP_PATH ?? null,
    }) + "\\n",
  );
}

if (process.env.MOCK_FAIL_BOOT === "1") {
  console.error("line 1: initializing");
  console.error("line 2: loading weights");
  console.error("line 3: allocating kv cache");
  console.error("line 4: metal shader compile");
  console.error("line 5: fatal: corrupt tensor header");
  console.error("line 6: aborting boot");
  process.exit(2);
}

const engine = process.env.MOCK_ENGINE || "psionic-metal";
const server = http.createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      status: "ok",
      engine,
      ctx,
      lora: lora.length > 0,
      busy: false,
      model,
      lora_file: lora,
    }));
    return;
  }
  res.writeHead(404);
  res.end();
});

server.listen(port, "127.0.0.1", () => {
  const idleExitMs = Number(process.env.MOCK_IDLE_EXIT_MS || "0");
  if (idleExitMs > 0) {
    setTimeout(() => {
      server.close(() => process.exit(0));
    }, idleExitMs);
  }
});

process.on("SIGTERM", () => {
  server.close(() => process.exit(0));
});
`;
  await fsp.writeFile(scriptPath, script, "utf8");
  return scriptPath;
}

afterEach(async () => {
  while (activeSupervisors.length > 0) {
    const sup = activeSupervisors.pop()!;
    await sup.stop().catch(() => {});
  }
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe("catalog", () => {
  it("contains all 9 pinned Inkling 2 Mini variants, 4 Qwen4-35B-A3B variants, and 2 Muse Glimmer 1.5 variants with exact metadata", () => {
    expect(INKLING_MODEL_CATALOG).toHaveLength(9);
    expect(QWEN4_MODEL_CATALOG).toHaveLength(4);
    expect(NEMOTRON_DECISION_MODEL_CATALOG).toHaveLength(1);
    expect(PSIONIC_MODEL_CATALOG).toHaveLength(17);

    expect(INKLING_2_MINI_IQ4_NL.fileName).toBe("Inkling-2-Mini-IQ4_NL.gguf");
    expect(INKLING_2_MINI_IQ4_NL.expectedBytes).toBe(17_627_940_768);
    expect(INKLING_2_MINI_IQ4_NL.sha256).toBe(
      "cbdf3fa9dc50a4124977980f37da4f1fa764b0cfe800d275cd43d26ce2a81af4",
    );

    expect(INKLING_2_MINI_UNCENSORED_LORA.baseVariantId).toBe("inkling-2-mini");
    expect(INKLING_2_MINI_UNCENSORED_LORA.expectedBytes).toBe(43_805_184);

    expect(INKLING_2_MINI_UNCENSORED_MAPLE.baseVariantId).toBe("inkling-2-mini");
    expect(INKLING_2_MINI_UNCENSORED_MAPLE.httpRangeEnd).toBe(2_287_385_183);
    expect(INKLING_2_MINI_UNCENSORED_MAPLE.expectedBytes).toBe(2_287_385_184);

    expect(getBaseVariant(INKLING_2_MINI_UNCENSORED_MAPLE).id).toBe("inkling-2-mini");
    expect(getVariantById("inkling-2-mini-abliterated-mix16g")?.requiresHFToken).toBe(true);
    expect(getVariantById("inkling-2-mini-abliterated-mix12g")?.requiresHFToken).toBe(true);
    expect(getVariantById("inkling-2-mini-custom")?.isCustom).toBe(true);

    expect(DSPARK_MTP_COMPANION.baseVariantId).toBe("inkling-2-mini");
    expect(DSPARK_MTP_COMPANION.fileName).toBe("mtp.safetensors");
    expect(DSPARK_MTP_COMPANION.bytes).toBe(635_801_416);
    expect(DSPARK_MTP_COMPANION.expectedBytes).toBe(635_801_416);
    expect(DSPARK_MTP_COMPANION.sha256).toBe(
      "7c3b651317f01f73bcf4e1dceba66ef8b7e1a1eac6bc171e882e690a4b10a1d2",
    );

    // Qwen4-35B-A3B variants & companions (#14337)
    expect(QWEN4_35B_A3B_Q4KM.modelFamily).toBe("qwen4-35b-a3b");
    expect(QWEN4_35B_A3B_Q4KM.installDirName).toBe("qwen4-35b-a3b");
    expect(QWEN4_35B_A3B_Q4KM.fileName).toBe("Qwen4-35B-A3B-Q4_K_M-00001-of-00003.gguf");
    expect(QWEN4_35B_A3B_Q4KM.shards).toHaveLength(3);
    expect(QWEN4_35B_A3B_Q4KM.expectedBytes).toBe(32_897_838_496);
    expect(QWEN4_35B_A3B_Q4KM.sha256).toBe(
      "3541f3a49fa532033534566924d059f408365636fb0bb7e43743e3a1868e972c",
    );
    expect(QWEN4_35B_A3B_Q4KM.gpuResidentBytes).toBe(24_764_705_216);
    expect(QWEN4_35B_A3B_Q4KM.pleMmapBytes).toBe(14_080_315_392);
    expect(QWEN4_35B_A3B_Q4KM.minRamGB).toBe(36);
    expect(QWEN4_35B_A3B_Q4KM.minVramGB).toBe(24);

    expect(QWEN4_35B_A3B_IQ2XS.shards).toHaveLength(2);
    expect(QWEN4_35B_A3B_IQ2XS_SHARDS[0]?.expectedBytes).toBe(12_954_108_000);
    expect(QWEN4_35B_A3B_IQ2XS_SHARDS[1]?.expectedBytes).toBe(11_520_258_240);
    expect(QWEN4_35B_A3B_IQ2XS.expectedBytes).toBe(12_954_108_000 + 11_520_258_240);
    expect(QWEN4_35B_A3B_IQ2XS.expectedBytes).toBe(24_474_366_240);
    expect(
      QWEN4_35B_A3B_IQ2XS.shards?.reduce((sum, s) => sum + s.expectedBytes, 0),
    ).toBe(QWEN4_35B_A3B_IQ2XS.expectedBytes);
    expect(QWEN4_35B_A3B_IQ2XS.shards?.[0]?.sha256).toBe(
      "790e2aa968be66f52fd0a0c0d34d41f7f4c1695e63bdb6e72212027076a2b155",
    );
    expect(QWEN4_35B_A3B_IQ2XS.shards?.[1]?.sha256).toBe(
      "419b93856e79a6f2338160d98d3b6b75042c57786af92c3010405b7b808dc4b4",
    );
    expect(QWEN4_35B_A3B_IQ2XS.gpuResidentBytes).toBe(12_943_101_440);
    expect(QWEN4_35B_A3B_IQ2XS.pleMmapBytes).toBe(11_520_258_048);
    expect(QWEN4_35B_A3B_IQ2XS.repackPreset).toBe(true);
    expect(QWEN4_35B_A3B_IQ2XS.activeStepBytes).toBe(1_580_000_000);
    expect(QWEN4_35B_A3B_IQ2XS.kvCacheTierSummary).toContain("Hadamard q4_0");

    expect(QWEN4_35B_A3B_Q8_0.shards).toHaveLength(3);
    expect(QWEN4_35B_A3B_Q8_0.expectedBytes).toBe(49_003_965_856);
    expect(QWEN4_35B_A3B_Q8_0.sha256).toBe(
      "b03df4acf9c15005f646f0fe5800e08f6612d8e91542037c5efec740752afe97",
    );
    expect(QWEN4_35B_A3B_CUSTOM.isCustom).toBe(true);

    expect(QWEN4_MTP_Q4KM_COMPANION.fileName).toBe("mtp-Qwen4-35B-A3B-Q4_0.gguf");
    expect(QWEN4_MTP_Q4KM_COMPANION.expectedBytes).toBe(1_087_188_640);
    expect(QWEN4_MTP_Q4KM_COMPANION.sha256).toBe(
      "a0ffbc982c16e9a51d47a1cd71259ee1aef68bcf37f1435b1d6df23949e2ae57",
    );
    expect(QWEN4_MMPROJ_BF16_COMPANION.fileName).toBe("mmproj-Qwen4-35B-A3B-Q8_0.gguf");
    expect(QWEN4_MMPROJ_BF16_COMPANION.expectedBytes).toBe(614_194_208);
    expect(QWEN4_MMPROJ_BF16_COMPANION.sha256).toBe(
      "a9a7a9f782a7865bf7df063814d0c7914d4c726979c397f9bcad7bd8a79cc491",
    );

    expect(selectDefaultQwen4Variant({ platform: "darwin", ramGB: 24 }).id).toBe(
      QWEN4_35B_A3B_IQ2XS.id,
    );
    expect(selectDefaultQwen4Variant({ platform: "darwin", ramGB: 48 }).id).toBe(
      QWEN4_35B_A3B_Q4KM.id,
    );
    expect(selectDefaultQwen4Variant({ platform: "darwin", ramGB: 128 }).id).toBe(
      QWEN4_35B_A3B_Q8_0.id,
    );
    expect(selectDefaultQwen4Variant({ platform: "linux", ramGB: 64, cudaVramGB: 24 }).id).toBe(
      QWEN4_35B_A3B_Q4KM.id,
    );
    expect(selectDefaultQwen4Variant({ platform: "linux", ramGB: 32, cudaVramGB: 16 }).id).toBe(
      QWEN4_35B_A3B_IQ2XS.id,
    );
  });

  it("selects default variant by Mac RAM tier or CUDA >= 8 GB VRAM", () => {
    expect(selectDefaultVariant({ platform: "darwin", ramGB: 64 }).id).toBe(
      INKLING_2_MINI_IQ4_NL.id,
    );
    expect(selectDefaultVariant({ platform: "darwin", ramGB: 24 }).id).toBe(
      INKLING_2_MINI_UNCENSORED_Q4K.id,
    );
    expect(selectDefaultVariant({ platform: "darwin", ramGB: 16 }).id).toBe(
      INKLING_2_MINI_UNCENSORED_IQ3S.id,
    );
    expect(selectDefaultVariant({ platform: "darwin", ramGB: 12 }).id).toBe(
      INKLING_2_MINI_UNCENSORED_IQ2M.id,
    );
    expect(selectDefaultVariant({ platform: "linux", ramGB: 16, cudaVramGB: 8 }).id).toBe(
      INKLING_2_MINI_IQ4_NL.id,
    );
  });

  it("pins verified BEP 52 SwarmLocators on Desktop/Agent indexed artifacts (#14362)", () => {
    const pinnedArtifacts = [
      QWEN4_35B_A3B_IQ2XS_SHARDS[1]!,
      INKLING_2_MINI_IQ4_NL,
      INKLING_2_MINI_UNCENSORED_LORA,
      INKLING_2_MINI_UNCENSORED_Q4K,
      INKLING_2_MINI_UNCENSORED_IQ3S,
      INKLING_2_MINI_UNCENSORED_IQ2M,
      DSPARK_MTP_COMPANION,
    ];
    expect(pinnedArtifacts).toHaveLength(7);
    const seenRoots = new Set<string>();
    for (const entry of pinnedArtifacts) {
      expect(entry.swarm, `missing swarm on ${entry.fileName}`).toBeDefined();
      expect(entry.swarm?.piecesRoot).toMatch(/^[0-9a-f]{64}$/);
      expect(entry.swarm?.infohashV2).toMatch(/^[0-9a-f]{64}$/);
      expect(entry.swarm?.repoInfohashV1).toMatch(/^[0-9a-f]{40}$/);
      seenRoots.add(entry.swarm!.piecesRoot);
    }
    expect(seenRoots.size).toBe(7);
    expect(QWEN4_35B_A3B_IQ2XS_SHARDS[0]?.swarm).toBeUndefined();
    expect(QWEN4_35B_A3B_IQ2XS_SHARDS[1]?.swarm?.pathInRepoTorrent).toBe(
      "UD-IQ2_XS/Qwen4-35B-A3B-UD-IQ2_XS-00002-of-00002.gguf",
    );
    expect(INKLING_2_MINI_IQ4_NL.swarm?.pathInRepoTorrent).toBe(
      "Inkling-2-Mini-OBLITERATED-prefill-IQ4_NL.gguf",
    );
    // Prefix-sliced Maple overlay and unpinned/custom variants omit SwarmLocator
    expect(INKLING_2_MINI_UNCENSORED_MAPLE.swarm).toBeUndefined();
    expect(QWEN4_35B_A3B_CUSTOM.swarm).toBeUndefined();
    expect(DSPARK_MTP_COMPANION.swarm?.piecesRoot).toBeDefined();
  });
});

describe("hardware probe and admission policy", () => {
  it("resolves sidecar binary in exact spec §5 precedence order", () => {
    const existing = new Set<string>([
      "/custom/bin/psionic-inkling-serve",
      "/app/resources/psionic/psionic-inkling-serve",
      "/repo/psionic/build/psionic-inkling-serve",
      "/home/user/.openagents/bin/psionic-inkling-serve",
    ]);

    expect(
      resolvePsionicBinary({
        platform: "darwin",
        env: { OA_PSIONIC_BIN: "/custom/bin/psionic-inkling-serve" },
        resourcesPath: "/app/resources",
        isPackaged: false,
        repoRoot: "/repo",
        homeDir: "/home/user",
        existsSync: (p) => existing.has(p),
      }),
    ).toBe("/custom/bin/psionic-inkling-serve");

    expect(
      resolvePsionicBinary({
        platform: "darwin",
        env: {},
        resourcesPath: "/app/resources",
        isPackaged: true,
        repoRoot: "/repo",
        homeDir: "/home/user",
        existsSync: (p) => existing.has(p),
      }),
    ).toBe("/app/resources/psionic/psionic-inkling-serve");

    // Packaged app skips repoRoot build path and falls back to ~/.openagents/bin
    expect(
      resolvePsionicBinary({
        platform: "darwin",
        env: {},
        resourcesPath: "/missing",
        isPackaged: true,
        repoRoot: "/repo",
        homeDir: "/home/user",
        existsSync: (p) => existing.has(p),
      }),
    ).toBe("/home/user/.openagents/bin/psionic-inkling-serve");

    // Unpackaged dev build picks <repo>/psionic/build/<exe>
    expect(
      resolvePsionicBinary({
        platform: "darwin",
        env: {},
        resourcesPath: "/missing",
        isPackaged: false,
        repoRoot: "/repo",
        homeDir: "/home/user",
        existsSync: (p) => existing.has(p),
      }),
    ).toBe("/repo/psionic/build/psionic-inkling-serve");
  });

  it("parses --probe-hw JSON and computes verdicts & context recommendations", async () => {
    const fakeBin = "/fake/psionic-inkling-serve";
    const metalReport = await probeHardware({
      platform: "darwin",
      arch: "arm64",
      env: { OA_PSIONIC_BIN: fakeBin },
      existsSync: (p) => p === fakeBin || p === os.tmpdir(),
      diskProbePath: os.tmpdir(),
      execFileFn: async () => ({
        stdout: JSON.stringify({
          ok: true,
          backend: "metal",
          device_name: "Apple M3 Max",
          unified_memory: true,
          system_ram_mb: 36864,
          working_set_mb: 27648,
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
      }),
    });

    expect(metalReport.ok).toBe(true);
    expect(metalReport.backend).toBe("metal");
    expect(metalReport.freeDiskBytes).toBeGreaterThan(0);

    const metalPolicy = evaluateHardwarePolicy(metalReport, INKLING_2_MINI_IQ4_NL);
    expect(metalPolicy.verdict).toBe("LM_HW_OK");
    expect(metalPolicy.recommendedCtx).toBe(32768);

    // Intel Mac
    const intelPolicy = evaluateHardwarePolicy({
      ...metalReport,
      arch: "x64",
    });
    expect(intelPolicy.verdict).toBe("LM_HW_INTEL_MAC");
    expect(intelPolicy.supported).toBe(false);

    // Low RAM Apple Silicon Mac
    const lowRamPolicy = evaluateHardwarePolicy(
      { ...metalReport, systemRamGB: 16, recommendedCtx: 8192 },
      INKLING_2_MINI_IQ4_NL,
    );
    expect(lowRamPolicy.verdict).toBe("LM_HW_LOW_RAM_MAC");
    expect(lowRamPolicy.supported).toBe(false);

    // CUDA 8 GB OK
    const cudaReport = await probeHardware({
      platform: "linux",
      arch: "x64",
      env: { OA_PSIONIC_BIN: fakeBin },
      existsSync: (p) => p === fakeBin || p === os.tmpdir(),
      diskProbePath: os.tmpdir(),
      execFileFn: async () => ({
        stdout: JSON.stringify({
          ok: true,
          backend: "cuda",
          device_name: "NVIDIA RTX 4060",
          unified_memory: false,
          system_ram_mb: 32768,
          working_set_mb: 0,
          apple_family: 0,
          gpu_vram_total_mb: 8192,
          gpu_vram_free_mb: 7500,
          sm_major: 8,
          sm_minor: 9,
          has_nvrtc: true,
          has_ptx: true,
          recommended_ctx: 8192,
          error: null,
        }),
        stderr: "",
      }),
    });
    expect(evaluateHardwarePolicy(cudaReport, INKLING_2_MINI_IQ4_NL).verdict).toBe("LM_HW_OK");
    expect(evaluateHardwarePolicy(cudaReport, INKLING_2_MINI_IQ4_NL).recommendedCtx).toBe(8192);

    // CUDA Low VRAM
    expect(
      evaluateHardwarePolicy({ ...cudaReport, gpuVramTotalGB: 4 }, INKLING_2_MINI_IQ4_NL).verdict,
    ).toBe("LM_HW_LOW_VRAM_CUDA");

    // Linux/Windows without GPU
    expect(
      evaluateHardwarePolicy({ ...cudaReport, backend: "none", gpuVramTotalGB: 0 }).verdict,
    ).toBe("LM_HW_NO_GPU");

    // Nonexistent child path walks up to existing directory for statfsSync
    expect(getFreeDiskBytes(path.join(os.tmpdir(), "nonexistent-psionic-subdir", "a", "b"))).toBeGreaterThan(0);
  });
});

describe("store, resumable Range downloader, and SHA-256 verifier", () => {
  it("downloads with HTTP Range resume (206), retries 503, verifies SHA-256, and writes legacy manifest.json", async () => {
    const tmp = await makeTempDir("psionic-store-");
    const payload = makeValidInklingGguf(64 * 1024);
    const digest = sha256Hex(payload);

    let reqCount = 0;
    const seenRanges: Array<string | undefined> = [];

    const { baseUrl } = await startHttpServer((req, res) => {
      reqCount += 1;
      seenRanges.push(req.headers.range);

      // Fail first attempt with transient 503 to verify retry logic.
      if (reqCount === 1) {
        res.writeHead(503);
        res.end("Service Unavailable");
        return;
      }

      const range = req.headers.range;
      if (range && range.startsWith("bytes=")) {
        const [startStr, endStr] = range.slice("bytes=".length).split("-");
        const start = Number(startStr);
        const end = endStr ? Math.min(Number(endStr), payload.length - 1) : payload.length - 1;
        const slice = payload.subarray(start, end + 1);
        res.writeHead(206, {
          "content-type": "application/octet-stream",
          "content-length": String(slice.length),
          "content-range": `bytes ${start}-${end}/${payload.length}`,
        });
        res.end(slice);
        return;
      }

      res.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-length": String(payload.length),
      });
      res.end(payload);
    });

    const testVariant: PsionicModelVariant = {
      ...INKLING_2_MINI_IQ4_NL,
      downloadURL: `${baseUrl}/model.gguf`,
      expectedBytes: payload.length,
      sha256: digest,
      diskHeadroomBytes: 1024,
    };

    const store = new PsionicModelStore({
      rootDir: path.join(tmp, "models"),
      catalog: [testVariant],
      retryDelayMs: 10,
      progressIntervalMs: 10,
      verifyChunkBytes: 8192,
    });

    // Seed a partial .part file to test Range resume.
    const partialBytes = 10_000;
    await fsp.mkdir(store.variantDir(testVariant), { recursive: true });
    await fsp.writeFile(store.partPath(testVariant), payload.subarray(0, partialBytes));

    const progressEvents: PsionicDownloadProgress[] = [];
    store.on("progress", (p: PsionicDownloadProgress) => progressEvents.push(p));

    const manifest = await store.download(testVariant.id);

    expect(reqCount).toBe(2);
    expect(seenRanges[0]).toBe(`bytes=${partialBytes}-`);
    expect(seenRanges[1]).toBe(`bytes=${partialBytes}-`);
    expect(manifest.model_id).toBe(testVariant.id);
    expect(manifest.weights).toBe(testVariant.fileName);
    expect(manifest.bytes).toBe(payload.length);
    expect(manifest.sha256).toBe(digest);
    expect(manifest.verified).toBe(true);
    expect(manifest.loops).toBe(3);
    expect(store.isInstalled(testVariant.id)).toBe(true);
    expect(fs.existsSync(store.partPath(testVariant))).toBe(false);
    expect(progressEvents.some((p) => p.phase === "verifying" && p.verifyPct === 100)).toBe(true);

    // Modifying file mtime invalidates manifest check
    const futureSec = Math.floor(Date.now() / 1000) + 120;
    await fsp.utimes(store.weightsPath(testVariant), futureSec, futureSec);
    expect(store.readVerifiedManifest(testVariant)).toBeNull();
  });

  it("restarts cleanly from byte 0 when server responds 200 instead of 206 on resume", async () => {
    const tmp = await makeTempDir("psionic-200-");
    const payload = makeValidInklingGguf(8192);
    const digest = sha256Hex(payload);

    const { baseUrl } = await startHttpServer((_req, res) => {
      // Intentionally ignore Range header and return 200 OK full body
      res.writeHead(200, { "content-length": String(payload.length) });
      res.end(payload);
    });

    const testVariant: PsionicModelVariant = {
      ...INKLING_2_MINI_IQ4_NL,
      downloadURL: `${baseUrl}/model.gguf`,
      expectedBytes: payload.length,
      sha256: digest,
      diskHeadroomBytes: 1024,
    };

    const store = new PsionicModelStore({
      rootDir: path.join(tmp, "models"),
      catalog: [testVariant],
      retryDelayMs: 5,
    });

    await fsp.mkdir(store.variantDir(testVariant), { recursive: true });
    await fsp.writeFile(store.partPath(testVariant), Buffer.alloc(4096, 0x00));

    const manifest = await store.download(testVariant.id);
    expect(manifest.bytes).toBe(payload.length);
    expect(manifest.sha256).toBe(digest);
  });

  it("supports pause/resume preserving .part and cancel deleting .part", async () => {
    const tmp = await makeTempDir("psionic-pause-");
    const payload = makeValidInklingGguf(48 * 1024);
    const digest = sha256Hex(payload);
    let firstRequest = true;

    const { baseUrl } = await startHttpServer((req, res) => {
      const range = req.headers.range;
      let start = 0;
      if (range && range.startsWith("bytes=")) {
        start = Number(range.slice("bytes=".length).split("-")[0]);
      }
      const slice = payload.subarray(start);
      res.writeHead(start > 0 ? 206 : 200, { "content-length": String(slice.length) });

      if (firstRequest) {
        firstRequest = false;
        // Stream first chunk then drip slowly so pause() triggers mid-flight.
        res.write(slice.subarray(0, 8192));
        const timer = setTimeout(() => {
          if (!res.destroyed) {
            res.end(slice.subarray(8192));
          }
        }, 5000);
        res.on("close", () => clearTimeout(timer));
        return;
      }
      res.end(slice);
    });

    const testVariant: PsionicModelVariant = {
      ...INKLING_2_MINI_IQ4_NL,
      downloadURL: `${baseUrl}/model.gguf`,
      expectedBytes: payload.length,
      sha256: digest,
      diskHeadroomBytes: 1024,
    };

    const store = new PsionicModelStore({
      rootDir: path.join(tmp, "models"),
      catalog: [testVariant],
      progressIntervalMs: 1,
    });

    const dlPromise = store.download(testVariant.id);
    // Wait briefly until partial bytes land on disk, then pause.
    await new Promise<void>((resolve) => {
      const check = setInterval(() => {
        if (fs.existsSync(store.partPath(testVariant)) && fs.statSync(store.partPath(testVariant)).size > 0) {
          clearInterval(check);
          store.pause();
          resolve();
        }
      }, 10);
    });

    await expect(dlPromise).rejects.toThrow(/paused/i);
    expect(store.getStatus(testVariant.id).state).toBe("paused");
    expect(fs.statSync(store.partPath(testVariant)).size).toBeGreaterThan(0);

    // Resume completes the download
    const manifest = await store.resume(testVariant.id);
    expect(manifest.sha256).toBe(digest);
    expect(store.isInstalled(testVariant.id)).toBe(true);
  });

  it("cancels an in-flight download and deletes .part, and rejects SHA-256 mismatch", async () => {
    const tmp = await makeTempDir("psionic-cancel-sha-");
    const payload = makeValidInklingGguf(16 * 1024);

    const { baseUrl } = await startHttpServer((req, res) => {
      if (req.url === "/slow") {
        res.writeHead(200, { "content-length": String(payload.length) });
        res.write(payload.subarray(0, 4096));
        const timer = setTimeout(() => {
          if (!res.destroyed) res.end(payload.subarray(4096));
        }, 5000);
        res.on("close", () => clearTimeout(timer));
        return;
      }
      res.writeHead(200, { "content-length": String(payload.length) });
      res.end(payload);
    });

    const slowVariant: PsionicModelVariant = {
      ...INKLING_2_MINI_IQ4_NL,
      downloadURL: `${baseUrl}/slow`,
      expectedBytes: payload.length,
      sha256: sha256Hex(payload),
      diskHeadroomBytes: 1024,
    };

    const store = new PsionicModelStore({
      rootDir: path.join(tmp, "models"),
      catalog: [slowVariant],
    });

    const dlPromise = store.download(slowVariant.id);
    await new Promise<void>((resolve) => {
      const check = setInterval(() => {
        if (fs.existsSync(store.partPath(slowVariant)) && fs.statSync(store.partPath(slowVariant)).size > 0) {
          clearInterval(check);
          resolve();
        }
      }, 10);
    });

    const cancelPromise = store.cancel();
    await expect(dlPromise).rejects.toThrow(/canceled/i);
    await cancelPromise;
    expect(fs.existsSync(store.partPath(slowVariant))).toBe(false);
    expect(store.getStatus(slowVariant.id).state).toBe("not_installed");

    // SHA-256 mismatch removes corrupt .part and transitions to error
    const badShaVariant: PsionicModelVariant = {
      ...INKLING_2_MINI_IQ4_NL,
      id: "inkling-2-mini-badsha",
      downloadURL: `${baseUrl}/fast`,
      expectedBytes: payload.length,
      sha256: "0".repeat(64),
      diskHeadroomBytes: 1024,
    };
    const badStore = new PsionicModelStore({
      rootDir: path.join(tmp, "models-bad"),
      catalog: [badShaVariant],
    });
    await expect(badStore.download(badShaVariant.id)).rejects.toThrow(/SHA-256 mismatch/i);
    expect(fs.existsSync(badStore.partPath(badShaVariant))).toBe(false);
    expect(badStore.getStatus(badShaVariant.id).state).toBe("error");
  });

  it("auto-chains base checkpoint download before overlay download and honors httpRangeEnd", async () => {
    const tmp = await makeTempDir("psionic-chain-");
    const basePayload = makeValidInklingGguf(4096);
    const overlayPayload = Buffer.alloc(2048, 0x55);
    const seenUrls: Array<{ url: string; range: string | undefined }> = [];

    const { baseUrl } = await startHttpServer((req, res) => {
      seenUrls.push({ url: req.url ?? "", range: req.headers.range });
      const data = req.url === "/base" ? basePayload : overlayPayload;
      res.writeHead(req.headers.range ? 206 : 200, { "content-length": String(data.length) });
      res.end(data);
    });

    const baseVariant: PsionicModelVariant = {
      ...INKLING_2_MINI_IQ4_NL,
      downloadURL: `${baseUrl}/base`,
      expectedBytes: basePayload.length,
      sha256: sha256Hex(basePayload),
      diskHeadroomBytes: 1024,
    };
    const overlayVariant: PsionicModelVariant = {
      ...INKLING_2_MINI_UNCENSORED_MAPLE,
      downloadURL: `${baseUrl}/overlay`,
      expectedBytes: overlayPayload.length,
      sha256: sha256Hex(overlayPayload),
      httpRangeEnd: overlayPayload.length - 1,
      diskHeadroomBytes: 1024,
    };

    const store = new PsionicModelStore({
      rootDir: path.join(tmp, "models"),
      catalog: [baseVariant, overlayVariant],
    });

    await store.download(overlayVariant.id);

    expect(seenUrls.map((u) => u.url)).toEqual(["/base", "/overlay"]);
    expect(seenUrls[1].range).toBe(`bytes=0-${overlayPayload.length - 1}`);
    expect(store.isInstalled(baseVariant.id)).toBe(true);
    expect(store.isInstalled(overlayVariant.id)).toBe(true);
  });

  it("validates HF tokens, custom GGUF v3 imports, and safe deletion guards", async () => {
    const tmp = await makeTempDir("psionic-custom-");
    expect(validateHFToken("  hf_abc123XYZ  ")).toBe("hf_abc123XYZ");
    expect(() => validateHFToken("")).toThrow();
    expect(() => validateHFToken('hf_"bad"')).toThrow();
    expect(() => validateHFToken("hf_bad\ntoken")).toThrow();

    let savedSecret: string | null = null;
    const secretStorage: PsionicSecretStorage = {
      save: async (t) => {
        savedSecret = t;
      },
      load: async () => savedSecret,
      clear: async () => {
        savedSecret = null;
      },
    };

    const store = new PsionicModelStore({
      rootDir: path.join(tmp, "models"),
      homeDir: tmp,
      secretStorage,
    });

    await store.setHFToken("hf_secret_value");
    expect(await store.resolveHFToken()).toBe("hf_secret_value");
    await store.clearHFToken();

    // Fallback to ~/.openagents/hf-token
    await fsp.mkdir(path.join(tmp, ".openagents"), { recursive: true });
    await fsp.writeFile(path.join(tmp, ".openagents", "hf-token"), "hf_fallback_file\n");
    expect(await store.resolveHFToken()).toBe("hf_fallback_file");

    // GGUF v3 validation rejects bad magic, wrong version, and non-inkling arch
    const badMagic = path.join(tmp, "bad-magic.gguf");
    await fsp.writeFile(badMagic, Buffer.alloc(128, 0x00));
    expect(await validateGGUFHeader(badMagic, false)).toMatch(/bad magic/i);

    const badVer = path.join(tmp, "bad-ver.gguf");
    const v2Buf = makeValidInklingGguf(64);
    v2Buf.writeUInt32LE(2, 4);
    await fsp.writeFile(badVer, v2Buf);
    expect(await validateGGUFHeader(badVer, false)).toMatch(/v2/);

    const badArch = path.join(tmp, "bad-arch.gguf");
    const llamaBuf = Buffer.alloc(128, 0);
    llamaBuf.write("GGUF", 0, "ascii");
    llamaBuf.writeUInt32LE(3, 4);
    llamaBuf.write("llama", 24, "utf8");
    await fsp.writeFile(badArch, llamaBuf);
    expect(await validateGGUFHeader(badArch, false)).toMatch(/inkling2_loop/);

    // Valid custom GGUF import
    const goodCustom = path.join(tmp, "good-inkling.gguf");
    await fsp.writeFile(goodCustom, makeValidInklingGguf(2048));
    const manifest = await store.importCustomModel(goodCustom);
    expect(manifest.model_id).toBe("inkling-2-mini-custom");
    expect(store.isInstalled("inkling-2-mini-custom")).toBe(true);

    // Safe deletion refuses while turn is active
    await expect(
      store.deleteVariant("inkling-2-mini-custom", { isTurnActive: () => true }),
    ).rejects.toThrow(/turn is active/i);

    // Safe deletion stops server first and removes files
    let serverStopped = false;
    await store.deleteVariant("inkling-2-mini-custom", {
      isTurnActive: () => false,
      stopServer: async () => {
        serverStopped = true;
      },
    });
    expect(serverStopped).toBe(true);
    expect(store.isInstalled("inkling-2-mini-custom")).toBe(false);
  });

  it("downloads, SHA-256 verifies, rejects corrupted, and removes DSpark mtp.safetensors without deleting base weights", async () => {
    const tmp = await makeTempDir("psionic-dspark-store-");
    const basePayload = makeValidInklingGguf(8 * 1024);
    const baseDigest = sha256Hex(basePayload);
    const mtpPayload = Buffer.alloc(32 * 1024, 0x5a);
    mtpPayload.write("SAFETENSORS_MTP_TEST", 0, "utf8");
    const mtpDigest = sha256Hex(mtpPayload);

    let serveCorruptMtp = false;
    const { baseUrl } = await startHttpServer((req, res) => {
      if (req.url === "/base.gguf") {
        res.writeHead(200, { "content-length": String(basePayload.length) });
        res.end(basePayload);
        return;
      }
      if (req.url === "/mtp.safetensors") {
        const body = serveCorruptMtp ? Buffer.alloc(mtpPayload.length, 0xee) : mtpPayload;
        res.writeHead(200, { "content-length": String(body.length) });
        res.end(body);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const testVariant: PsionicModelVariant = {
      ...INKLING_2_MINI_IQ4_NL,
      downloadURL: `${baseUrl}/base.gguf`,
      expectedBytes: basePayload.length,
      sha256: baseDigest,
      diskHeadroomBytes: 1024,
    };

    const store = new PsionicModelStore({
      rootDir: path.join(tmp, "models"),
      catalog: [testVariant],
      companion: {
        ...DSPARK_MTP_COMPANION,
        downloadURL: `${baseUrl}/mtp.safetensors`,
        bytes: mtpPayload.length,
        expectedBytes: mtpPayload.length,
        sha256: mtpDigest,
        diskHeadroomBytes: 1024,
      },
      retryDelayMs: 10,
      progressIntervalMs: 10,
    });

    // Install base weights first
    await store.download(testVariant.id);
    expect(store.isInstalled(testVariant.id)).toBe(true);
    expect(store.getCompanionStatus().installed).toBe(false);

    // Corrupted DSpark download must fail SHA-256 verification and clean .part
    serveCorruptMtp = true;
    await expect(store.downloadCompanion()).rejects.toThrow(/SHA-256 mismatch/i);
    expect(store.hasCompanionFile()).toBe(false);
    expect(fs.existsSync(store.companionPartPath())).toBe(false);

    // Good DSpark download verifies SHA-256, writes manifest, and marks ready
    serveCorruptMtp = false;
    await store.downloadCompanion();
    const installedStatus = store.getCompanionStatus();
    expect(installedStatus.installed).toBe(true);
    expect(installedStatus.state).toBe("ready");
    expect(installedStatus.downloadedBytes).toBe(mtpPayload.length);
    expect(fs.existsSync(store.companionPath())).toBe(true);
    expect(fs.existsSync(store.companionManifestPath())).toBe(true);

    // Explicit verify succeeds and returns verified manifest
    const verifiedManifest = await store.verifyCompanion();
    expect(verifiedManifest.verified).toBe(true);
    expect(verifiedManifest.sha256).toBe(mtpDigest);
    expect(verifiedManifest.bytes).toBe(mtpPayload.length);

    // Removing DSpark deletes mtp.safetensors without touching base GGUF weights
    await store.deleteCompanion();
    expect(store.hasCompanionFile()).toBe(false);
    expect(store.getCompanionStatus().installed).toBe(false);
    expect(store.isInstalled(testVariant.id)).toBe(true);
    expect(fs.existsSync(store.weightsPath(testVariant))).toBe(true);
  });

  it("does not leak WriteStream error listeners across backpressure drain events during multi-MB downloads", async () => {
    const tmp = await makeTempDir("psionic-drain-leak-");
    // 4 MiB payload streamed in 64 KiB chunks guarantees > 10 write/drain cycles on default 16 KiB highWaterMark.
    const totalBytes = 4 * 1024 * 1024;
    const payload = makeValidInklingGguf(totalBytes - 128);
    const digest = sha256Hex(payload);

    const { baseUrl } = await startHttpServer((_req, res) => {
      res.writeHead(200, { "content-length": String(payload.length) });
      const chunkSize = 64 * 1024;
      let offset = 0;
      const pump = () => {
        while (offset < payload.length) {
          const end = Math.min(offset + chunkSize, payload.length);
          const ok = res.write(payload.subarray(offset, end));
          offset = end;
          if (!ok) {
            res.once("drain", pump);
            return;
          }
        }
        res.end();
      };
      pump();
    });

    const variant: PsionicModelVariant = {
      ...INKLING_2_MINI_IQ4_NL,
      downloadURL: `${baseUrl}/large.gguf`,
      expectedBytes: payload.length,
      sha256: digest,
      diskHeadroomBytes: 1024,
    };
    const store = new PsionicModelStore({
      rootDir: path.join(tmp, "models"),
      catalog: [variant],
      retryDelayMs: 10,
      progressIntervalMs: 25,
    });

    const warnings: Array<Error> = [];
    const onWarning = (w: Error) => {
      if (w.name === "MaxListenersExceededWarning") {
        warnings.push(w);
      }
    };
    process.on("warning", onWarning);
    try {
      await store.download(variant.id);
    } finally {
      process.off("warning", onWarning);
    }

    expect(store.isInstalled(variant.id)).toBe(true);
    expect(warnings).toHaveLength(0);
  });
});

describe("process supervisor", () => {
  it("spawns server with exact flags, supports metal & cuda, deduplicates single-flight ensureReady, reuses healthy port, and restarts on variant change", async () => {
    const tmp = await makeTempDir("psionic-sup-");
    const mockScript = await writeMockPsionicServerScript(tmp);
    const argsLog = path.join(tmp, "spawn-args.jsonl");
    const portA = await getFreeLocalPort();

    const supervisor = new PsionicProcessSupervisor({
      homeDir: tmp,
      runDir: path.join(tmp, "run"),
      logFilePath: path.join(tmp, "logs", "psionic-inkling-serve.log"),
      defaultPort: portA,
      portRangeStart: portA,
      portRangeEnd: portA + 20,
      healthPollMs: 40,
      bootTimeoutMs: 5000,
      stopTimeoutMs: 1500,
      env: {
        ...process.env,
        MOCK_ARGS_OUT: argsLog,
        MOCK_ENGINE: "psionic-cuda",
      },
      spawnCommand: {
        command: process.execPath,
        prefixArgs: [mockScript],
      },
    });
    activeSupervisors.push(supervisor);

    const states: PsionicSupervisorSnapshot[] = [];
    supervisor.on("state", (s: PsionicSupervisorSnapshot) => states.push(s));

    const reqBase = {
      variantId: "inkling-2-mini",
      modelPath: path.join(tmp, "Inkling-2-Mini-IQ4_NL.gguf"),
      kernelsPath: path.join(tmp, "inkling-kernels.metal"),
      ctxTokens: 16384,
    };

    // Single-flight concurrent ensureReady calls spawn only 1 process.
    const [snap1, snap2] = await Promise.all([
      supervisor.ensureReady(reqBase),
      supervisor.ensureReady(reqBase),
    ]);

    expect(snap1.state).toBe("ready");
    expect(snap1.engine).toBe("psionic-cuda");
    expect(snap1.port).toBe(snap2.port);
    expect(snap1.pid).toBe(snap2.pid);
    expect(fs.existsSync(supervisor.pidFilePath)).toBe(true);
    expect(fs.existsSync(supervisor.portFilePath)).toBe(true);

    const spawnLines = (await fsp.readFile(argsLog, "utf8")).trim().split("\n");
    expect(spawnLines).toHaveLength(1);
    const firstArgs = JSON.parse(spawnLines[0]) as string[];
    expect(firstArgs).toEqual([
      "--model",
      reqBase.modelPath,
      "--kernels",
      reqBase.kernelsPath,
      "--model-id",
      "inkling-2-mini",
      "--host",
      "127.0.0.1",
      "--port",
      String(snap1.port),
      "--ctx",
      "16384",
      "--idle-exit-s",
      "300",
      "--max-body-mb",
      "8",
    ]);

    // Subsequent ensureReady reuses the running server without spawning.
    const reused = await supervisor.ensureReady(reqBase);
    expect(reused.pid).toBe(snap1.pid);
    expect((await fsp.readFile(argsLog, "utf8")).trim().split("\n")).toHaveLength(1);

    // Restart for LoRA overlay variant passes --lora and switches server.
    const loraPath = path.join(tmp, "Inkling-2-Mini-Uncensored-LoRA.gguf");
    const snapLora = await supervisor.restartForVariantChange({
      ...reqBase,
      variantId: "inkling-2-mini-uncensored-lora",
      loraPath,
    });
    expect(snapLora.state).toBe("ready");
    expect(snapLora.loraFile).toBe("Inkling-2-Mini-Uncensored-LoRA.gguf");
    expect(snapLora.pid).not.toBe(snap1.pid);

    const afterRestartLines = (await fsp.readFile(argsLog, "utf8")).trim().split("\n");
    expect(afterRestartLines).toHaveLength(2);
    expect(JSON.parse(afterRestartLines[1]) as string[]).toContain("--lora");

    // Clean stop removes PID/port files and returns to idle.
    await supervisor.stop();
    expect(supervisor.getSnapshot().state).toBe("idle");
    expect(fs.existsSync(supervisor.pidFilePath)).toBe(false);
    expect(fs.existsSync(supervisor.portFilePath)).toBe(false);
  });

  it("surfaces last 5 non-empty log lines on early boot failure and transitions clean exit (code 0) to idle", async () => {
    const tmp = await makeTempDir("psionic-sup-err-");
    const mockScript = await writeMockPsionicServerScript(tmp);
    const port1 = await getFreeLocalPort();

    const failSup = new PsionicProcessSupervisor({
      homeDir: tmp,
      runDir: path.join(tmp, "run-fail"),
      logFilePath: path.join(tmp, "logs", "fail.log"),
      defaultPort: port1,
      portRangeStart: port1,
      portRangeEnd: port1 + 10,
      healthPollMs: 30,
      bootTimeoutMs: 3000,
      env: { ...process.env, MOCK_FAIL_BOOT: "1" },
      spawnCommand: { command: process.execPath, prefixArgs: [mockScript] },
    });
    activeSupervisors.push(failSup);

    await expect(
      failSup.ensureReady({
        variantId: "inkling-2-mini",
        modelPath: path.join(tmp, "model.gguf"),
        ctxTokens: 8192,
      }),
    ).rejects.toThrow(/line 6: aborting boot/);
    expect(failSup.getSnapshot().state).toBe("failed");
    expect(failSup.getSnapshot().error).not.toContain("line 1:");
    expect(failSup.getSnapshot().error).toContain("line 2:");

    // Clean idle exit (code === 0) transitions ready -> idle
    const port2 = await getFreeLocalPort();
    const idleSup = new PsionicProcessSupervisor({
      homeDir: tmp,
      runDir: path.join(tmp, "run-idle"),
      logFilePath: path.join(tmp, "logs", "idle.log"),
      defaultPort: port2,
      portRangeStart: port2,
      portRangeEnd: port2 + 10,
      healthPollMs: 25,
      bootTimeoutMs: 3000,
      env: { ...process.env, MOCK_ENGINE: "psionic-metal", MOCK_IDLE_EXIT_MS: "150" },
      spawnCommand: { command: process.execPath, prefixArgs: [mockScript] },
    });
    activeSupervisors.push(idleSup);

    const ready = await idleSup.ensureReady({
      variantId: "inkling-2-mini",
      modelPath: path.join(tmp, "model.gguf"),
      ctxTokens: 8192,
    });
    expect(ready.state).toBe("ready");
    expect(ready.engine).toBe("psionic-metal");

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out waiting for idle exit")), 2000);
      idleSup.on("state", (s: PsionicSupervisorSnapshot) => {
        if (s.state === "idle") {
          clearTimeout(timer);
          resolve();
        }
      });
    });
    expect(idleSup.getSnapshot().state).toBe("idle");
  });

  it("passes INK_DSPARK=0 when dsparkEnabled is false, omits INK_DSPARK when true, and restarts on toggle without deleting mtp.safetensors", async () => {
    const tmp = await makeTempDir("psionic-sup-dspark-");
    const mockScript = await writeMockPsionicServerScript(tmp);
    const envLog = path.join(tmp, "spawn-env.jsonl");
    const port = await getFreeLocalPort();

    const modelDir = path.join(tmp, "inkling-2-mini");
    await fsp.mkdir(modelDir, { recursive: true });
    const modelPath = path.join(modelDir, "Inkling-2-Mini-IQ4_NL.gguf");
    const mtpPath = path.join(modelDir, "mtp.safetensors");
    await fsp.writeFile(modelPath, makeValidInklingGguf(512));
    await fsp.writeFile(mtpPath, Buffer.from("mock-mtp-weights", "utf8"));

    const supervisor = new PsionicProcessSupervisor({
      homeDir: tmp,
      runDir: path.join(tmp, "run"),
      logFilePath: path.join(tmp, "logs", "dspark.log"),
      defaultPort: port,
      portRangeStart: port,
      portRangeEnd: port + 15,
      healthPollMs: 30,
      bootTimeoutMs: 4000,
      stopTimeoutMs: 1500,
      env: { ...process.env, MOCK_ENV_OUT: envLog, MOCK_ENGINE: "psionic-metal" },
      spawnCommand: { command: process.execPath, prefixArgs: [mockScript] },
    });
    activeSupervisors.push(supervisor);

    // 1. Spawn with DSpark ON -> omits INK_DSPARK so Psionic auto-discovers mtp.safetensors
    const onSnap = await supervisor.ensureReady({
      variantId: "inkling-2-mini",
      modelPath,
      ctxTokens: 16384,
      dsparkEnabled: true,
      dsparkMtpPath: mtpPath,
    });
    expect(onSnap.state).toBe("ready");
    expect(onSnap.dsparkActive).toBe(true);

    // 2. Toggle DSpark OFF while running -> restarts server with INK_DSPARK=0 and preserves file
    const offSnap = await supervisor.ensureReady({
      variantId: "inkling-2-mini",
      modelPath,
      ctxTokens: 16384,
      dsparkEnabled: false,
      dsparkMtpPath: mtpPath,
    });
    expect(offSnap.state).toBe("ready");
    expect(offSnap.pid).not.toBe(onSnap.pid);
    expect(offSnap.dsparkActive).toBe(false);
    expect(fs.existsSync(mtpPath)).toBe(true);

    // 3. Toggle DSpark back ON -> restarts server without INK_DSPARK
    const backOnSnap = await supervisor.ensureReady({
      variantId: "inkling-2-mini",
      modelPath,
      ctxTokens: 16384,
      dsparkEnabled: true,
      dsparkMtpPath: mtpPath,
    });
    expect(backOnSnap.state).toBe("ready");
    expect(backOnSnap.pid).not.toBe(offSnap.pid);
    expect(backOnSnap.dsparkActive).toBe(true);

    const envLines = (await fsp.readFile(envLog, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { INK_DSPARK: string | null; INK_MTP_PATH: string | null });
    expect(envLines).toHaveLength(3);
    expect(envLines[0]?.INK_DSPARK).toBeNull();
    expect(envLines[1]?.INK_DSPARK).toBe("0");
    expect(envLines[2]?.INK_DSPARK).toBeNull();

    await supervisor.stop();
  });
});

describe("PsionicLocalModelManager facade", () => {
  it("wires catalog, hardware probe, store, and supervisor end-to-end", async () => {
    const tmp = await makeTempDir("psionic-facade-");
    const mockScript = await writeMockPsionicServerScript(tmp);
    const payload = makeValidInklingGguf(4096);
    const digest = sha256Hex(payload);
    const port = await getFreeLocalPort();

    const { baseUrl } = await startHttpServer((_req, res) => {
      res.writeHead(200, { "content-length": String(payload.length) });
      res.end(payload);
    });

    const variant: PsionicModelVariant = {
      ...INKLING_2_MINI_IQ4_NL,
      downloadURL: `${baseUrl}/model.gguf`,
      expectedBytes: payload.length,
      sha256: digest,
      diskHeadroomBytes: 1024,
    };

    const manager = new PsionicLocalModelManager({
      defaultVariantId: variant.id,
      store: {
        rootDir: path.join(tmp, "models"),
        catalog: [variant],
      },
      hardware: {
        platform: "darwin",
        arch: "arm64",
        env: { OA_PSIONIC_BIN: mockScript },
        existsSync: (p) => p === mockScript || fs.existsSync(p),
        execFileFn: async () => ({
          stdout: JSON.stringify({
            ok: true,
            backend: "metal",
            device_name: "Apple M4 Max",
            unified_memory: true,
            system_ram_mb: 36864,
            working_set_mb: 28000,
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
        }),
      },
      supervisor: {
        homeDir: tmp,
        runDir: path.join(tmp, "run"),
        logFilePath: path.join(tmp, "logs", "serve.log"),
        defaultPort: port,
        portRangeStart: port,
        portRangeEnd: port + 10,
        healthPollMs: 30,
        bootTimeoutMs: 4000,
        spawnCommand: { command: process.execPath, prefixArgs: [mockScript] },
      },
    });
    activeSupervisors.push(manager.supervisor);

    const hw = await manager.probeHardware(variant.id);
    expect(hw.policy.verdict).toBe("LM_HW_OK");

    // Pre-download server boot reports a clear, user-facing action rather than internal variant IDs.
    await expect(manager.ensureServerReady(variant.id)).rejects.toThrow(
      /isn't downloaded yet\. Click Download below to install it locally\./,
    );

    await manager.download(variant.id);
    expect(manager.getStatus(variant.id).installed).toBe(true);

    const snap = await manager.ensureServerReady(variant.id);
    expect(snap.state).toBe("ready");
    expect(snap.baseUrl).toBe(`http://127.0.0.1:${snap.port}`);

    await manager.dispose();
    expect(manager.getSupervisorSnapshot().state).toBe("idle");
  });
});

describe("Qwen4-35B-A3B PLE-aware hardware policy, multi-shard store, qwen4exp GGUF check & companions (#14337)", () => {
  it("admits Qwen4 variants using kv_q8/q4_0, 0 MiB PLE VRAM, 30 MiB BF16 GDN state, and unlocks 256K across 16 GB CUDA, 24 GB CUDA, and 36 GB Mac (#14337, #14357)", () => {
    expect(QWEN4_PLE_VRAM_BYTES).toBe(0);
    expect(QWEN4_MMPROJ_STEADY_VRAM_BYTES).toBe(0);
    expect(QWEN4_GDN_STATE_BYTES).toBe(30 * 1024 * 1024);
    expect(resolveQwen4KvCacheMode("cuda", 16, 262_144)).toBe("kv_q4");
    expect(resolveQwen4KvCacheMode("cuda", 24, 262_144)).toBe("kv_q8");
    expect(resolveQwen4KvCacheMode("metal", 0, 262_144)).toBe("kv_q8");

    const estCuda16 = estimateQwen4SteadyGpuBytes({
      variant: QWEN4_35B_A3B_IQ2XS,
      backend: "cuda",
      gpuVramTotalGB: 16,
      ctxTokens: 262_144,
    });
    expect(estCuda16.kvMode).toBe("kv_q4");
    expect(estCuda16.pleVramBytes).toBe(0);
    expect(estCuda16.mmprojSteadyVramBytes).toBe(0);
    expect(estCuda16.totalGpuGiB).toBeCloseTo(15.1, 1);

    const estCuda24 = estimateQwen4SteadyGpuBytes({
      variant: QWEN4_35B_A3B_Q4KM,
      backend: "cuda",
      gpuVramTotalGB: 24,
      ctxTokens: 262_144,
    });
    expect(estCuda24.kvMode).toBe("kv_q8");
    expect(estCuda24.totalGpuGiB).toBeCloseTo(22.4, 1);

    const estMac36 = estimateQwen4SteadyGpuBytes({
      variant: QWEN4_35B_A3B_Q4KM,
      backend: "metal",
      gpuVramTotalGB: 0,
      ctxTokens: 262_144,
    });
    expect(estMac36.kvMode).toBe("kv_q8");
    expect(estMac36.totalGpuGiB).toBeCloseTo(21.1, 1);

    const baseMacReport = {
      ok: true,
      platform: "darwin" as const,
      arch: "arm64",
      binaryPath: "/fake/psionic-qwen4-serve",
      backend: "metal" as const,
      deviceName: "Apple M4 Max",
      unifiedMemory: true,
      systemRamMB: 49_152,
      systemRamGB: 48,
      workingSetMB: 36_864,
      appleFamily: 9,
      gpuVramTotalMB: 0,
      gpuVramTotalGB: 0,
      gpuVramFreeMB: 0,
      smMajor: 0,
      smMinor: 0,
      hasNvrtc: false,
      hasPtx: false,
      recommendedCtx: 32768 as const,
      freeDiskBytes: 200_000_000_000,
      probeError: null,
    };

    // 32 GB Mac: IQ2_XS (12.05 GiB GPU) is supported at 131072 ctx (up to 262144 max); Q4_K_M (minRamGB=36) is rejected
    const mac32Iq2 = evaluateHardwarePolicy(
      { ...baseMacReport, systemRamMB: 32_768, systemRamGB: 32, workingSetMB: 24_576 },
      QWEN4_35B_A3B_IQ2XS,
    );
    expect(mac32Iq2.verdict).toBe("LM_HW_OK");
    expect(mac32Iq2.supported).toBe(true);
    expect(mac32Iq2.recommendedCtx).toBe(131072);
    expect(maxAllowedQwen4ContextTokens("metal", 24, 0, true)).toBe(262_144);

    const mac32Q4 = evaluateHardwarePolicy(
      { ...baseMacReport, systemRamMB: 32_768, systemRamGB: 32, workingSetMB: 24_576 },
      QWEN4_35B_A3B_Q4KM,
    );
    expect(mac32Q4.verdict).toBe("LM_HW_LOW_RAM_MAC");
    expect(mac32Q4.supported).toBe(false);

    // 36 GB Mac with 27 GiB Metal working set: Q4_K_M fits at ~21.1 GiB wired with 256K kv_q8 -> 262144 ctx!
    const mac36Q4 = evaluateHardwarePolicy(
      { ...baseMacReport, systemRamMB: 36_864, systemRamGB: 36, workingSetMB: 27_648 },
      QWEN4_35B_A3B_Q4KM,
    );
    expect(mac36Q4.verdict).toBe("LM_HW_OK");
    expect(mac36Q4.supported).toBe(true);
    expect(mac36Q4.recommendedCtx).toBe(262144);
    expect(mac36Q4.kvCacheMode).toBe("kv_q8");

    // 48 GB / 64 GB / 128 GB Mac -> 262144 ctx; Inkling stays 32768
    expect(evaluateHardwarePolicy(baseMacReport, QWEN4_35B_A3B_Q4KM).recommendedCtx).toBe(262144);
    expect(
      evaluateHardwarePolicy(
        { ...baseMacReport, systemRamMB: 65_536, systemRamGB: 64, workingSetMB: 49_152 },
        QWEN4_35B_A3B_Q4KM,
      ).recommendedCtx,
    ).toBe(262144);
    const mac128Q4 = evaluateHardwarePolicy(
      { ...baseMacReport, systemRamMB: 131_072, systemRamGB: 128, workingSetMB: 98_304 },
      QWEN4_35B_A3B_Q4KM,
    );
    expect(mac128Q4.verdict).toBe("LM_HW_OK");
    expect(mac128Q4.recommendedCtx).toBe(262144);
    expect(
      evaluateHardwarePolicy(
        { ...baseMacReport, systemRamMB: 131_072, systemRamGB: 128, workingSetMB: 98_304 },
        INKLING_2_MINI_IQ4_NL,
      ).recommendedCtx,
    ).toBe(32768);

    // 16 GB CUDA: IQ2_XS fast-repacked 16G preset + Hadamard q4_0 KV -> OK at 262144 ctx (~15.1 GiB); Q4_K_M -> LOW_VRAM_CUDA
    const baseCudaReport = {
      ...baseMacReport,
      platform: "linux" as const,
      arch: "x64",
      backend: "cuda" as const,
      deviceName: "NVIDIA RTX 4080",
      unifiedMemory: false,
      systemRamMB: 65_536,
      systemRamGB: 64,
      workingSetMB: 0,
      gpuVramTotalMB: 16_384,
      gpuVramTotalGB: 16,
      gpuVramFreeMB: 15_500,
    };
    const cuda16Policy = evaluateHardwarePolicy(baseCudaReport, QWEN4_35B_A3B_IQ2XS);
    expect(cuda16Policy.verdict).toBe("LM_HW_OK");
    expect(cuda16Policy.recommendedCtx).toBe(262144);
    expect(cuda16Policy.kvCacheMode).toBe("kv_q4");
    expect(maxAllowedQwen4ContextTokens("cuda", 64, 16, true)).toBe(262_144);
    expect(evaluateHardwarePolicy(baseCudaReport, QWEN4_35B_A3B_Q4KM).verdict).toBe(
      "LM_HW_LOW_VRAM_CUDA",
    );

    // 24 GB CUDA: Q4_K_M (~22.4 GiB VRAM @ 256K kv_q8 + 13.1 GiB host PLE mmap) -> OK at 262144 ctx!
    const cuda24 = {
      ...baseCudaReport,
      deviceName: "NVIDIA RTX 4090",
      gpuVramTotalMB: 24_576,
      gpuVramTotalGB: 24,
      gpuVramFreeMB: 23_800,
    };
    const cuda24Policy = evaluateHardwarePolicy(cuda24, QWEN4_35B_A3B_Q4KM);
    expect(cuda24Policy.verdict).toBe("LM_HW_OK");
    expect(cuda24Policy.supported).toBe(true);
    expect(cuda24Policy.recommendedCtx).toBe(262144);
    expect(cuda24Policy.kvCacheMode).toBe("kv_q8");
    expect(recommendQwen4ContextTokens("cuda", 64, 48)).toBe(262144);
  });

  it("downloads and atomically SHA-256 verifies 2-shard Qwen4 GGUFs, validates qwen4exp headers, recognizes pre-existing files without manifest, and manages MTP/mmproj companions", async () => {
    const tmp = await makeTempDir("psionic-qwen4-store-");
    const shard1 = makeValidQwen4Gguf(12 * 1024);
    const shard2 = Buffer.alloc(10 * 1024, 0x77);
    const mtpBuf = Buffer.alloc(6 * 1024, 0x33);
    const mmprojBuf = Buffer.alloc(5 * 1024, 0x44);

    let corruptShard2 = false;
    const { baseUrl } = await startHttpServer((req, res) => {
      const routeMap: Record<string, Buffer> = {
        "/shard1.gguf": shard1,
        "/shard2.gguf": corruptShard2 ? Buffer.alloc(shard2.length, 0xff) : shard2,
        "/mtp.gguf": mtpBuf,
        "/mmproj.gguf": mmprojBuf,
      };
      const payload = routeMap[req.url ?? ""];
      if (!payload) {
        res.writeHead(404);
        res.end();
        return;
      }
      const range = req.headers.range;
      if (range && range.startsWith("bytes=")) {
        const start = Number(range.slice("bytes=".length).split("-")[0]);
        const slice = payload.subarray(start);
        res.writeHead(206, {
          "content-length": String(slice.length),
          "content-range": `bytes ${start}-${payload.length - 1}/${payload.length}`,
        });
        res.end(slice);
        return;
      }
      res.writeHead(200, { "content-length": String(payload.length) });
      res.end(payload);
    });

    const multiShardVariant: PsionicModelVariant = {
      ...QWEN4_35B_A3B_IQ2XS,
      fileName: "Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf",
      downloadURL: `${baseUrl}/shard1.gguf`,
      expectedBytes: shard1.length + shard2.length,
      sha256: sha256Hex(shard1),
      diskHeadroomBytes: 1024,
      shards: [
        {
          fileName: "Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf",
          downloadURL: `${baseUrl}/shard1.gguf`,
          expectedBytes: shard1.length,
          sha256: sha256Hex(shard1),
        },
        {
          fileName: "Qwen4-35B-A3B-UD-IQ2_XS-00002-of-00002.gguf",
          downloadURL: `${baseUrl}/shard2.gguf`,
          expectedBytes: shard2.length,
          sha256: sha256Hex(shard2),
        },
      ],
    };

    const q4kmPreexisting: PsionicModelVariant = {
      ...QWEN4_35B_A3B_Q4KM,
      fileName: "Qwen4-35B-A3B-Q4_K_M.gguf",
      shards: undefined,
      expectedBytes: 4096,
      sha256: "a".repeat(64),
    };

    const mtpComp = {
      ...QWEN4_MTP_Q4KM_COMPANION,
      downloadURL: `${baseUrl}/mtp.gguf`,
      bytes: mtpBuf.length,
      expectedBytes: mtpBuf.length,
      sha256: sha256Hex(mtpBuf),
      diskHeadroomBytes: 1024,
    };
    const mmprojComp = {
      ...QWEN4_MMPROJ_BF16_COMPANION,
      downloadURL: `${baseUrl}/mmproj.gguf`,
      bytes: mmprojBuf.length,
      expectedBytes: mmprojBuf.length,
      sha256: sha256Hex(mmprojBuf),
      diskHeadroomBytes: 1024,
    };

    const store = new PsionicModelStore({
      homeDir: tmp,
      rootDir: path.join(tmp, "models"),
      catalog: [multiShardVariant, q4kmPreexisting, QWEN4_35B_A3B_CUSTOM, INKLING_2_MINI_IQ4_NL],
      companions: [DSPARK_MTP_COMPANION, mtpComp, mmprojComp],
      retryDelayMs: 5,
      progressIntervalMs: 5,
    });

    // 1. Corrupt shard 2 aborts atomic promotion so neither shard is promoted to final filename
    corruptShard2 = true;
    await expect(store.download(multiShardVariant.id)).rejects.toThrow(/SHA-256 mismatch/i);
    expect(store.isInstalled(multiShardVariant.id)).toBe(false);
    expect(fs.existsSync(store.weightsPath(multiShardVariant))).toBe(false);

    // 2. Clean 2-shard download resumes shard 1 .part and promotes both shards + manifest into models/qwen4-35b-a3b/
    corruptShard2 = false;
    const manifest = await store.download(multiShardVariant.id);
    expect(manifest.bytes).toBe(shard1.length + shard2.length);
    expect(manifest.shards).toHaveLength(2);
    expect(store.isInstalled(multiShardVariant.id)).toBe(true);
    expect(store.variantDir(multiShardVariant)).toBe(path.join(tmp, "models", "qwen4-35b-a3b"));

    // 3. Pre-existing Q4_K_M file & mmproj companion in models/qwen4-35b-a3b/ are recognized without manifest.json
    await fsp.writeFile(
      path.join(tmp, "models", "qwen4-35b-a3b", q4kmPreexisting.fileName),
      Buffer.alloc(4096, 0x55),
    );
    expect(store.isInstalled(q4kmPreexisting.id)).toBe(true);
    expect(store.getStatus(q4kmPreexisting.id).state).toBe("ready");

    await fsp.writeFile(
      path.join(tmp, "models", "qwen4-35b-a3b", mmprojComp.fileName),
      mmprojBuf,
    );
    expect(store.getCompanionStatus(mmprojComp).installed).toBe(true);
    expect(store.getCompanionStatus(mmprojComp).verified).toBe(true);

    // 4. Download Qwen4 MTP companion via store.downloadCompanion
    const mtpManifest = await store.downloadCompanion(mtpComp);
    expect(mtpManifest.sha256).toBe(sha256Hex(mtpBuf));
    expect(store.getCompanionStatus(mtpComp).installed).toBe(true);

    // 5. GGUF architecture check: qwen4exp accepted for Qwen4 custom, rejected for Inkling; inkling2_loop rejected for Qwen4
    const inklingFile = path.join(tmp, "test-inkling.gguf");
    const qwen4File = path.join(tmp, "test-qwen4.gguf");
    await fsp.writeFile(inklingFile, makeValidInklingGguf(512));
    await fsp.writeFile(qwen4File, makeValidQwen4Gguf(512));

    expect(await validateGGUFHeader(qwen4File, false, "qwen4exp")).toBeNull();
    expect(await validateGGUFHeader(qwen4File, false, "inkling2_loop")).toMatch(/inkling2_loop/);
    expect(await validateGGUFHeader(inklingFile, false, "qwen4exp")).toMatch(/qwen4exp/);

    await expect(
      store.importCustomModel(inklingFile, QWEN4_35B_A3B_CUSTOM.id),
    ).rejects.toThrow(/qwen4exp/);

    const customManifest = await store.importCustomModel(qwen4File, QWEN4_35B_A3B_CUSTOM.id);
    expect(customManifest.model_id).toBe(QWEN4_35B_A3B_CUSTOM.id);
    expect(store.isInstalled(QWEN4_35B_A3B_CUSTOM.id)).toBe(true);

    // 6. Repack cache (`~/.openagents/cache/psionic/repack-<sha256>.bin`) is detected and cleaned on deleteVariant()
    const repackDir = store.psionicCacheDir();
    await fsp.mkdir(repackDir, { recursive: true });
    const repackFile = path.join(repackDir, `repack-${sha256Hex(shard1)}.bin`);
    await fsp.writeFile(repackFile, Buffer.alloc(2048, 0xaa));
    expect(store.hasQwen4RepackCache(multiShardVariant.id)).toBe(true);
    await store.deleteVariant(multiShardVariant.id);
    expect(store.hasQwen4RepackCache(multiShardVariant.id)).toBe(false);
    expect(fs.existsSync(repackFile)).toBe(false);
  });
});
