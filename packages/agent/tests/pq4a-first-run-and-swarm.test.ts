import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  QWEN4_35B_A3B_IQ2XS,
  QWEN4_35B_A3B_Q4KM,
  QWEN4_35B_A3B_Q8_0,
  QWEN4_DFLASH2_COMPANION,
  QWEN4_DFLASH2_CONFIG_COMPANION,
  QWEN4_MMPROJ_BF16_COMPANION,
  QWEN4_MTP_Q4KM_COMPANION,
  QWEN4_PQ4A_LORA_COMPANION,
  type PsionicHardwareSelectionReport,
} from "../src/sidecars/catalog.ts";
import { tryReuseLocalModelBlob } from "../src/sidecars/modelCacheReuse.ts";
import { PQ4A_MODEL_PACK, planFirstRunLocalPack } from "../src/sidecars/modelPacks.ts";
import {
  computeNip01EventId,
  resolveSwarmLocatorViaNostrFace,
  resolveSwarmLocatorWithFallback,
  type NostrFaceWebSocketLike,
} from "../src/sidecars/nostrfaceClient.ts";
import { resolveSharedQwen4Paths } from "../src/sidecars/qwen4LocalPaths.ts";
import { downloadUrlToPartFileWithSwarm } from "../src/sidecars/storeIo.ts";

function makeMacHw(ramGB: number, freeDiskGB = 120): PsionicHardwareSelectionReport {
  return {
    platform: "darwin",
    arch: "arm64",
    backend: "metal",
    systemRamGB: ramGB,
    systemRamMB: ramGB * 1024,
    workingSetMB: Math.round(ramGB * 1024 * 0.75),
    gpuVramTotalGB: 0,
    gpuVramTotalMB: 0,
    gpuVramFreeMB: 0,
    freeDiskBytes: freeDiskGB * 1024 ** 3,
    unifiedMemory: true,
  };
}

function makeCudaHw(vramGB: number, ramGB = 64, freeDiskGB = 120): PsionicHardwareSelectionReport {
  return {
    platform: "linux",
    arch: "x64",
    backend: "cuda",
    systemRamGB: ramGB,
    systemRamMB: ramGB * 1024,
    workingSetMB: 0,
    gpuVramTotalGB: vramGB,
    gpuVramTotalMB: vramGB * 1024,
    gpuVramFreeMB: Math.round(vramGB * 1024 * 0.96),
    freeDiskBytes: freeDiskGB * 1024 ** 3,
    cudaDriverFloorOk: true,
  };
}

describe("PQ4A Swarm Locators, Model Packs, NostrFace Client & Shared Paths", () => {
  it("pins verified BEP 52 swarm locators for Q4_K_M, Q8_0, DFlash2, MTP, MMPROJ, and PQ4A LoRA", () => {
    for (const shard of QWEN4_35B_A3B_Q4KM.shards ?? []) {
      expect(shard.swarm?.piecesRoot).toMatch(/^[0-9a-f]{64}$/);
      expect(shard.swarm?.infohashV2).toMatch(/^[0-9a-f]{64}$/);
      expect(shard.swarm?.repoInfohashV1).toMatch(/^[0-9a-f]{40}$/);
    }
    for (const shard of QWEN4_35B_A3B_Q8_0.shards ?? []) {
      expect(shard.swarm?.piecesRoot).toMatch(/^[0-9a-f]{64}$/);
      expect(shard.swarm?.infohashV2).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(QWEN4_PQ4A_LORA_COMPANION.swarm?.piecesRoot).toMatch(/^[0-9a-f]{64}$/);
    expect(QWEN4_DFLASH2_COMPANION.swarm?.piecesRoot).toMatch(/^[0-9a-f]{64}$/);
    expect(QWEN4_DFLASH2_COMPANION.swarm?.infohashV2).toMatch(/^[0-9a-f]{64}$/);
    expect(QWEN4_DFLASH2_CONFIG_COMPANION.expectedBytes).toBe(2072);
    expect(QWEN4_MTP_Q4KM_COMPANION.swarm?.piecesRoot).toMatch(/^[0-9a-f]{64}$/);
    expect(QWEN4_MMPROJ_BF16_COMPANION.swarm?.piecesRoot).toMatch(/^[0-9a-f]{64}$/);
  });

  it("recommends PQ4A + DFlash2 first on capable Mac/CUDA hardware and gracefully steps down", () => {
    const mac64 = planFirstRunLocalPack(makeMacHw(64));
    expect(mac64.tier).toBe("pq4a-ready");
    if (mac64.tier === "pq4a-ready") {
      expect(mac64.primary.pack.id).toBe(PQ4A_MODEL_PACK.id);
      expect(mac64.primary.baseVariant.id).toBe(QWEN4_35B_A3B_Q4KM.id);
      expect(mac64.primary.companions.map((c) => c.id)).toContain(QWEN4_PQ4A_LORA_COMPANION.id);
      expect(mac64.primary.companions.map((c) => c.id)).toContain(QWEN4_DFLASH2_COMPANION.id);
      expect(mac64.primary.companions.map((c) => c.id)).toContain(QWEN4_DFLASH2_CONFIG_COMPANION.id);
    }

    const mac24 = planFirstRunLocalPack(makeMacHw(24));
    expect(mac24.tier).toBe("pq4a-ready");
    if (mac24.tier === "pq4a-ready") {
      expect(mac24.primary.baseVariant.id).toBe(QWEN4_35B_A3B_IQ2XS.id);
    }

    const cuda32 = planFirstRunLocalPack(makeCudaHw(32));
    expect(cuda32.tier).toBe("pq4a-ready");
    if (cuda32.tier === "pq4a-ready") {
      expect(cuda32.primary.baseVariant.id).toBe(QWEN4_35B_A3B_Q4KM.id);
    }

    const cuda16 = planFirstRunLocalPack(makeCudaHw(16));
    expect(cuda16.tier).toBe("pq4a-ready");
    if (cuda16.tier === "pq4a-ready") {
      expect(cuda16.primary.baseVariant.id).toBe(QWEN4_35B_A3B_IQ2XS.id);
    }

    const mac16 = planFirstRunLocalPack(makeMacHw(16));
    expect(mac16.tier).toBe("compact-only");

    const intelMac = planFirstRunLocalPack({ ...makeMacHw(64), arch: "x64" });
    expect(intelMac.tier).toBe("cloud-only");
  });

  it("falls back to NostrFace kind:2003 relays when PirateFace REST fails", async () => {
    const targetSha = "a".repeat(64);
    const piecesRoot = "b".repeat(64);
    const btmh = "c".repeat(64);
    const btih = "d".repeat(40);
    const pubkey = "e".repeat(64);
    const tags = [
      ["d", "OpenAgents/TestModel"],
      ["title", "TestModel"],
      ["x", btih],
      ["i", `btmh:1220${btmh}`],
      ["file", "model.gguf", "1024", piecesRoot],
      ["sha256", "model.gguf", targetSha],
    ];
    const ev = {
      id: computeNip01EventId({ pubkey, created_at: 1_795_000_000, kind: 2003, tags, content: "" }),
      pubkey,
      created_at: 1_795_000_000,
      kind: 2003,
      tags,
      content: "",
      sig: "f".repeat(128),
    };

    const wsFactory = (): NostrFaceWebSocketLike => {
      let onOpen: (() => void) | null = null;
      let onMsg: ((e: { readonly data?: unknown }) => void) | null = null;
      const ws: NostrFaceWebSocketLike = {
        addEventListener(type, listener) {
          if (type === "open") onOpen = () => listener({ data: undefined });
          if (type === "message") onMsg = listener;
        },
        send(raw) {
          const frame = JSON.parse(raw) as unknown[];
          if (frame[0] === "REQ" && typeof frame[1] === "string") {
            const subId = frame[1];
            queueMicrotask(() => {
              onMsg?.({ data: JSON.stringify(["EVENT", subId, ev]) });
              onMsg?.({ data: JSON.stringify(["EOSE", subId]) });
            });
          }
        },
        close() {},
      };
      queueMicrotask(() => onOpen?.());
      return ws;
    };

    const direct = await resolveSwarmLocatorViaNostrFace(targetSha, {
      relays: ["wss://relay.nostrface.co"],
      webSocketFactory: wsFactory,
    });
    expect(direct).toEqual({
      piecesRoot,
      infohashV2: btmh,
      repoInfohashV1: btih,
      pathInRepoTorrent: "model.gguf",
    });

    const failingFetch = (async () => {
      throw new Error("pirateface offline");
    }) as unknown as typeof fetch;

    const viaFallback = await resolveSwarmLocatorWithFallback({
      sha256: targetSha,
      fetchFn: failingFetch,
      nostrfaceRelays: ["wss://relay.nostrface.co"],
      nostrfaceWebSocketFactory: wsFactory,
    });
    expect(viaFallback).toEqual(direct);
  });

  it("reuses verified Ollama blobs with zero-copy symlinks", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-blob-reuse-"));
    try {
      const payload = Buffer.from("verified-qwen4-gguf-blob-bytes");
      const sha = crypto.createHash("sha256").update(payload).digest("hex");
      const ollamaDir = path.join(tmp, ".ollama", "models", "blobs");
      fs.mkdirSync(ollamaDir, { recursive: true });
      fs.writeFileSync(path.join(ollamaDir, `sha256-${sha}`), payload);

      const dest = path.join(tmp, ".openagents", "models", "qwen4-35b-a3b", "model.gguf");
      const match = await tryReuseLocalModelBlob({
        destPath: dest,
        sha256: sha,
        expectedBytes: payload.length,
        homeDir: tmp,
      });
      expect(match?.sourceKind).toBe("ollama");
      const srcPath = path.join(ollamaDir, `sha256-${sha}`);
      const destLstat = fs.lstatSync(dest);
      const srcStat = fs.statSync(srcPath);
      if (destLstat.isSymbolicLink()) {
        expect(fs.realpathSync(dest)).toBe(fs.realpathSync(srcPath));
      } else {
        expect(destLstat.ino).toBe(srcStat.ino);
        expect(destLstat.nlink).toBeGreaterThanOrEqual(2);
      }
      expect(fs.readFileSync(dest).equals(payload)).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("resolves multi-shard Qwen4 completeness, Q4_0 MTP, Q8_0 MMPROJ, DFlash2, and PQ4A LoRA", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-qwen4-paths-"));
    try {
      const bundledDir = path.join(tmp, "bundled-bin");
      const modelDir = path.join(tmp, ".openagents", "models", "qwen4-35b-a3b");
      fs.mkdirSync(bundledDir, { recursive: true });
      fs.mkdirSync(path.join(modelDir, "dflash2"), { recursive: true });
      fs.mkdirSync(path.join(modelDir, "psionic-surgical-lora"), { recursive: true });

      fs.writeFileSync(path.join(bundledDir, "psionic-qwen4-serve"), "bin");
      fs.writeFileSync(path.join(bundledDir, "qwen4-kernels.metal"), "kernel");
      // Only shards 1 and 2 exist initially -> incomplete split must NOT be returned
      fs.writeFileSync(path.join(modelDir, "Qwen4-35B-A3B-Q4_K_M-00001-of-00003.gguf"), "s1");
      fs.writeFileSync(path.join(modelDir, "Qwen4-35B-A3B-Q4_K_M-00002-of-00003.gguf"), "s2");

      const incomplete = resolveSharedQwen4Paths({
        homeDir: tmp,
        platform: "darwin",
        arch: "arm64",
        bundledBinDirs: [bundledDir],
        env: {},
      });
      expect(incomplete.modelPath).toBeNull();
      expect(incomplete.installed).toBe(false);

      // Add shard 3 + Q4_0 MTP + Q8_0 MMPROJ + DFlash2 + PQ4A LoRA
      fs.writeFileSync(path.join(modelDir, "Qwen4-35B-A3B-Q4_K_M-00003-of-00003.gguf"), "s3");
      fs.writeFileSync(path.join(modelDir, "mtp-Qwen4-35B-A3B-Q4_0.gguf"), "mtp");
      fs.writeFileSync(path.join(modelDir, "mmproj-Qwen4-35B-A3B-Q8_0.gguf"), "mm");
      fs.writeFileSync(path.join(modelDir, "dflash2", "model.safetensors"), "df");
      fs.writeFileSync(path.join(modelDir, "psionic-surgical-lora", "adapter_model.safetensors"), "lora");

      const ready = resolveSharedQwen4Paths({
        homeDir: tmp,
        platform: "darwin",
        arch: "arm64",
        bundledBinDirs: [bundledDir],
        env: {},
      });
      expect(ready.installed).toBe(true);
      expect(ready.variantId).toBe(QWEN4_35B_A3B_Q4KM.id);
      expect(ready.mtpPresent).toBe(true);
      expect(ready.mmprojPresent).toBe(true);
      expect(ready.dflashPresent).toBe(true);
      expect(ready.pq4aLoraPresent).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("hands off to fast persistent HTTP streaming when swarm has 0 peers (and clears sparse .part)", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-swarm-handoff-"));
    try {
      const partPath = path.join(tmp, "model.gguf.part");
      const payload = Buffer.from("fast-http-streamed-payload-ok");
      let swarmCalled = 0;
      let httpCalled = 0;

      await downloadUrlToPartFileWithSwarm({
        id: "test-handoff",
        name: "Test Model",
        fileName: "model.gguf",
        downloadURL: "https://huggingface.co/example/repo/resolve/main/model.gguf",
        expectedBytes: 8 * 1024 * 1024, // >= 4 MiB triggers no-peer handoff
        sha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        swarm: {
          piecesRoot: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          infohashV2: "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
        },
        diskHeadroomBytes: 0,
        requiresHFToken: false,
        httpRangeEnd: null,
        dir: tmp,
        partPath,
        signal: new AbortController().signal,
        hfToken: null,
        swarmBinaryPath: "/usr/bin/fake-openagents-swarm",
        hasCustomFetchFn: true,
        explicitSwarmBinary: true,
        env: { OPENAGENTS_SWARM_NO_PEER_HANDOFF_MS: "50" },
        fetchFn: (async () => {
          httpCalled += 1;
          return new Response(payload, {
            status: 200,
            headers: { "content-length": String(payload.length) },
          });
        }) as unknown as typeof fetch,
        freeDiskBytesFn: () => 100 * 1024 ** 3,
        maxRetries: 0,
        retryDelayMs: 10,
        progressIntervalMs: 10,
        runSwarmFetchFn: async (swarmOpts) => {
          swarmCalled += 1;
          // Simulate openagents-swarm sparse-preallocating .part + .part.state.json with 0 peers
          fs.writeFileSync(partPath, Buffer.alloc(1024));
          fs.writeFileSync(`${partPath}.state.json`, "{}");
          swarmOpts.onProgress?.({
            phase: "downloading",
            downloadedBytes: 0,
            totalBytes: 8 * 1024 * 1024,
            bytesPerSec: 0,
            source: "huggingface",
            connectedPeers: 0,
            lanPeers: 0,
            seeders: 0,
            swarmBytes: 0,
            hfBytes: 0,
          });
          await new Promise<void>((_, reject) => {
            swarmOpts.signal?.addEventListener("abort", () => reject(new Error("aborted")), {
              once: true,
            });
          });
          return { lastEvent: null };
        },
        onProgress: () => {},
      }).catch((err: Error) => {
        // payload.length < 8 MiB triggers truncation check AFTER fast HTTP ran; assert HTTP took over cleanly
        expect(err.message).toContain("Download truncated");
      });

      expect(swarmCalled).toBe(1);
      expect(httpCalled).toBe(1);
      expect(fs.existsSync(`${partPath}.state.json`)).toBe(false);
      expect(fs.readFileSync(partPath).equals(payload)).toBe(true);

      // Fast resume short-circuit: already-complete contiguous .part skips both swarm & HTTP
      swarmCalled = 0;
      httpCalled = 0;
      await downloadUrlToPartFileWithSwarm({
        id: "test-resume-skip",
        name: "Test Model",
        fileName: "model.gguf",
        downloadURL: "https://huggingface.co/example/repo/resolve/main/model.gguf",
        expectedBytes: payload.length,
        diskHeadroomBytes: 0,
        requiresHFToken: false,
        httpRangeEnd: null,
        dir: tmp,
        partPath,
        signal: new AbortController().signal,
        hfToken: null,
        swarmBinaryPath: "/usr/bin/fake-openagents-swarm",
        hasCustomFetchFn: true,
        explicitSwarmBinary: true,
        env: {},
        fetchFn: (async () => {
          httpCalled += 1;
          return new Response(payload, { status: 200 });
        }) as unknown as typeof fetch,
        freeDiskBytesFn: () => 100 * 1024 ** 3,
        maxRetries: 0,
        retryDelayMs: 10,
        progressIntervalMs: 10,
        runSwarmFetchFn: async () => {
          swarmCalled += 1;
          return { lastEvent: null };
        },
        onProgress: () => {},
      });
      expect(swarmCalled).toBe(0);
      expect(httpCalled).toBe(0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("unlinks sparse expectedBytes-sized .part even when swarm never wrote .part.state.json before handoff", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-swarm-sparse-nostate-"));
    try {
      const partPath = path.join(tmp, "model.gguf.part");
      const expectedBytes = 5 * 1024 * 1024;
      const payload = Buffer.from("GGUF-real-streamed-bytes");
      let httpCalled = 0;

      await downloadUrlToPartFileWithSwarm({
        id: "test-sparse-nostate",
        name: "Test Sparse Model",
        fileName: "model.gguf",
        downloadURL: "https://huggingface.co/example/repo/resolve/main/model.gguf",
        expectedBytes,
        sha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        swarm: {
          piecesRoot: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          infohashV2: "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
        },
        diskHeadroomBytes: 0,
        requiresHFToken: false,
        httpRangeEnd: null,
        dir: tmp,
        partPath,
        signal: new AbortController().signal,
        hfToken: null,
        swarmBinaryPath: "/usr/bin/fake-openagents-swarm",
        hasCustomFetchFn: true,
        explicitSwarmBinary: true,
        env: { OPENAGENTS_SWARM_NO_PEER_HANDOFF_MS: "50" },
        fetchFn: (async () => {
          httpCalled += 1;
          return new Response(payload, {
            status: 200,
            headers: { "content-length": String(payload.length) },
          });
        }) as unknown as typeof fetch,
        freeDiskBytesFn: () => 100 * 1024 ** 3,
        maxRetries: 0,
        retryDelayMs: 10,
        progressIntervalMs: 10,
        runSwarmFetchFn: async (swarmOpts) => {
          // Simulate openagents-swarm ftruncate-preallocating .part to expectedBytes BEFORE .state.json exists
          const fd = fs.openSync(partPath, "w");
          fs.ftruncateSync(fd, expectedBytes);
          fs.closeSync(fd);
          await new Promise<void>((_, reject) => {
            swarmOpts.signal?.addEventListener("abort", () => reject(new Error("aborted")), {
              once: true,
            });
          });
          return { lastEvent: null };
        },
        onProgress: () => {},
      }).catch((err: Error) => {
        expect(err.message).toContain("Download truncated");
      });

      expect(httpCalled).toBe(1);
      expect(fs.readFileSync(partPath).equals(payload)).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
