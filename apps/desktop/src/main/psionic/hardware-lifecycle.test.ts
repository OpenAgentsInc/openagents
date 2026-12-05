// Firm reason: 6 (Desktop Vitest suite for #14358/#14360 hardware admission v2, VRAM contention, GB10 unified CUDA, RC8 storage migration, variant selector, and Qwen4 supervisor HTTP hooks).
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { findFreeLocalPort } from "@openagentsinc/agent";
import { describe, expect, it } from "vitest";
import {
  validateLocalModelBootstrapParams,
  validateLocalModelEntryConfigParams,
  validateLocalModelSetLoraParams,
} from "../../shared/ipc.ts";
import {
  DEFAULT_DESKTOP_PREFS,
  createDesktopStore,
  getLocalModelEntryConfig,
} from "../storage.ts";
import {
  INKLING_2_MINI_IQ4_NL,
  INKLING_2_MINI_UNCENSORED_IQ2M,
  INKLING_2_MINI_UNCENSORED_IQ3S,
  PSIONIC_MODEL_CATALOG,
  QWEN4_35B_A3B_IQ2XS,
  QWEN4_35B_A3B_Q4KM,
  QWEN4_35B_A3B_Q8_0,
  Qwen4LocalSupervisor,
  computeUsableDeviceBytes,
  evaluateHardwarePolicy,
  maxAllowedQwen4ContextTokens,
  probeHardware,
  recommendQwen4ContextTokens,
  selectRecommendedLocalVariant,
  type PsionicHardwareReport,
} from "./index.ts";

const GIB = 1024 ** 3;
const MIB = 1024 * 1024;

function makeBaseReport(overrides: Partial<PsionicHardwareReport> = {}): PsionicHardwareReport {
  return {
    schemaVersion: 2,
    ok: true,
    platform: "linux",
    arch: "x64",
    binaryPath: "/usr/local/bin/psionic-qwen4-serve",
    backend: "cuda",
    deviceName: "NVIDIA GeForce RTX 4090",
    unifiedMemory: false,
    systemRamMB: 65_536,
    systemRamGB: 64,
    workingSetMB: 0,
    appleFamily: 0,
    gpuVramTotalMB: 24_576,
    gpuVramTotalGB: 24,
    gpuVramFreeMB: 23_800,
    smMajor: 8,
    smMinor: 9,
    hasNvrtc: true,
    hasPtx: true,
    recommendedCtx: 32_768,
    freeDiskBytes: 250 * GIB,
    driverVersion: "570.124.04",
    cudaDriverFloorOk: true,
    devices: [],
    probeError: null,
    ...overrides,
  };
}

describe("Desktop Hardware Admission v2, Storage RC8 Migration, Variant Selector & Qwen4 Hooks (#14358, #14360)", () => {
  it("admits GB10 arm64 128 GB unified CUDA at 256K recommended context (1M max) using workingSetMB / 0.75 * systemRamMB", async () => {
    const gb10Report = await probeHardware({
      platform: "linux",
      arch: "arm64",
      env: {},
      isPackaged: true,
      resourcesPath: "/missing",
      homeDir: "/missing",
      totalMemBytes: 128 * GIB,
      diskProbePath: os.tmpdir(),
      existsSync: (p) => p === os.tmpdir(),
      readdirSyncFn: () => [],
      execFileFn: async () => ({
        stdout: "0, NVIDIA GB10, [N/A], [N/A], 12.1, 570.133.20\n",
        stderr: "",
      }),
    });

    const policyQ8 = evaluateHardwarePolicy(gb10Report, QWEN4_35B_A3B_Q8_0);
    expect(policyQ8.verdict).toBe("LM_HW_OK");
    expect(policyQ8.supported).toBe(true);
    expect(policyQ8.temporarilyBlocked).toBe(false);
    expect(policyQ8.recommendedCtx).toBe(262_144);
    expect(policyQ8.usableDeviceBytes).toBe(98_304 * MIB);

    // Also works when v1 --probe-hw reports gpuVramTotalGB == 0 with unifiedMemory: true
    const legacyV1Gb10 = makeBaseReport({
      platform: "linux",
      arch: "arm64",
      deviceName: "NVIDIA GB10",
      unifiedMemory: true,
      systemRamMB: 131_072,
      systemRamGB: 128,
      workingSetMB: 0,
      gpuVramTotalMB: 0,
      gpuVramTotalGB: 0,
      gpuVramFreeMB: 0,
      smMajor: 12,
      smMinor: 1,
    });
    const legacyPolicy = evaluateHardwarePolicy(legacyV1Gb10, QWEN4_35B_A3B_Q4KM);
    expect(legacyPolicy.verdict).toBe("LM_HW_OK");
    expect(legacyPolicy.supported).toBe(true);
    expect(legacyPolicy.recommendedCtx).toBe(262_144);
    expect(
      recommendQwen4ContextTokens("cuda", 128, 0, undefined, { unifiedMemory: true }),
    ).toBe(262_144);
    expect(
      maxAllowedQwen4ContextTokens("cuda", 128, 0, true, { unifiedMemory: true }),
    ).toBe(1_048_576);
  });

  it("returns LM_HW_VRAM_CONTENTION (supported: true, temporarilyBlocked: true) when external apps hold VRAM on a capable GPU", () => {
    // 24 GB RTX 4090 with 8.0 GB held by other apps (16.0 GB free < 23.06 GiB Q4_K_M GPU resident)
    const contended4090 = makeBaseReport({
      deviceName: "NVIDIA GeForce RTX 4090",
      gpuVramTotalMB: 24_576,
      gpuVramTotalGB: 24,
      gpuVramFreeMB: 16_384, // 8,192 MiB = 8.0 GiB in use by other apps
    });

    const budget = computeUsableDeviceBytes(contended4090);
    expect(budget.displayMarginBytes).toBe(Math.round(24_576 * MIB * 0.03));
    expect(budget.usableDeviceBytes).toBe(16_384 * MIB);

    const policy = evaluateHardwarePolicy(contended4090, QWEN4_35B_A3B_Q4KM);
    expect(policy.verdict).toBe("LM_HW_VRAM_CONTENTION");
    expect(policy.supported).toBe(true);
    expect(policy.temporarilyBlocked).toBe(true);
    expect(policy.reason).toContain("NVIDIA GeForce RTX 4090");
    expect(policy.reason).toContain("8.0 GB of 24 GB VRAM in use by other apps");
    expect(policy.reason).toMatch(/free at least \d+\.\d GB VRAM/);
  });

  it("returns LM_HW_DRIVER_TOO_OLD and LM_HW_UNSUPPORTED_GPU_VENDOR with actionable diagnosticCode", () => {
    const oldBlackwellWin = makeBaseReport({
      platform: "win32",
      deviceName: "NVIDIA GeForce RTX 5090",
      gpuVramTotalMB: 32_768,
      gpuVramTotalGB: 32,
      gpuVramFreeMB: 31_500,
      smMajor: 12,
      smMinor: 0,
      driverVersion: "566.14",
      cudaDriverFloorOk: false,
    });
    const drvPolicy = evaluateHardwarePolicy(oldBlackwellWin, QWEN4_35B_A3B_Q4KM);
    expect(drvPolicy.verdict).toBe("LM_HW_DRIVER_TOO_OLD");
    expect(drvPolicy.supported).toBe(false);
    expect(drvPolicy.diagnosticCode).toBe("windows_driver_update_required");
    expect(drvPolicy.reason).toContain("570+");

    const strixApuReport = makeBaseReport({
      ok: false,
      backend: "none",
      deviceName: "AMD Radeon 8060S Strix Halo",
      unifiedMemory: true,
      gpuVramTotalMB: 65_536,
      gpuVramTotalGB: 64,
      gpuVramFreeMB: 60_000,
      driverVersion: null,
      cudaDriverFloorOk: true,
      devices: [
        {
          index: 0,
          vendor: "amd",
          name: "AMD Radeon 8060S Strix Halo",
          memoryType: "unified",
          vramTotalMB: 65_536,
          vramFreeMB: 60_000,
          vramUsedByOthersMB: 5_536,
          contentionWarning: false,
          smMajor: 0,
          smMinor: 0,
          appleFamily: 0,
          integratedIgpu: false,
          interconnectRank: 20,
          supportedByEngine: false,
          diagnosticCode: "amd_unified_apu_detected",
        },
      ],
    });
    const apuPolicy = evaluateHardwarePolicy(strixApuReport, QWEN4_35B_A3B_Q4KM);
    expect(apuPolicy.verdict).toBe("LM_HW_UNSUPPORTED_GPU_VENDOR");
    expect(apuPolicy.supported).toBe(false);
    expect(apuPolicy.diagnosticCode).toBe("amd_unified_apu_detected");
    expect(apuPolicy.reason).toContain("AMD Radeon 8060S Strix Halo");
  });

  it("deterministically selects the highest-capability fitting variant across Mac, CUDA, unified CUDA, VRAM contention, and disk limits", () => {
    const makeMac = (ramGB: number, freeDiskGB = 250): PsionicHardwareReport =>
      makeBaseReport({
        platform: "darwin",
        arch: "arm64",
        backend: "metal",
        deviceName: "Apple M4 Max",
        unifiedMemory: true,
        systemRamMB: ramGB * 1024,
        systemRamGB: ramGB,
        workingSetMB: Math.round(ramGB * 1024 * 0.75),
        gpuVramTotalMB: 0,
        gpuVramTotalGB: 0,
        gpuVramFreeMB: 0,
        freeDiskBytes: freeDiskGB * GIB,
      });

    // Mac tiers: 64G+ -> Q8_0, 36G+ -> Q4_K_M, 24G+ -> UD-IQ2_XS, 16G -> Inkling IQ3_S, 12G -> Inkling IQ2_M
    expect(selectRecommendedLocalVariant(makeMac(64))?.id).toBe(QWEN4_35B_A3B_Q8_0.id);
    expect(selectRecommendedLocalVariant(makeMac(48))?.id).toBe(QWEN4_35B_A3B_Q4KM.id);
    expect(selectRecommendedLocalVariant(makeMac(36))?.id).toBe(QWEN4_35B_A3B_Q4KM.id);
    expect(selectRecommendedLocalVariant(makeMac(24))?.id).toBe(QWEN4_35B_A3B_IQ2XS.id);
    expect(selectRecommendedLocalVariant(makeMac(16))?.id).toBe(
      INKLING_2_MINI_UNCENSORED_IQ3S.id,
    );
    expect(selectRecommendedLocalVariant(makeMac(12))?.id).toBe(
      INKLING_2_MINI_UNCENSORED_IQ2M.id,
    );
    expect(selectRecommendedLocalVariant(makeMac(8))).toBeNull();

    // Disk constraint steps down deterministically (30 GiB free on 64G Mac -> skips 55.3 GiB Q8_0 & 33.5 GiB Q4_K_M -> picks 22.8 GiB UD-IQ2_XS)
    expect(selectRecommendedLocalVariant(makeMac(64, 30))?.id).toBe(QWEN4_35B_A3B_IQ2XS.id);
    expect(selectRecommendedLocalVariant(makeMac(64, 2))).toBeNull();

    // CUDA tiers: 48G+ -> Q8_0, 24G+ -> Q4_K_M, 16G+ -> UD-IQ2_XS, 8–12G -> Inkling IQ4_NL
    expect(
      selectRecommendedLocalVariant(
        makeBaseReport({
          systemRamMB: 65_536,
          systemRamGB: 64,
          gpuVramTotalMB: 49_152,
          gpuVramTotalGB: 48,
          gpuVramFreeMB: 47_500,
        }),
      )?.id,
    ).toBe(QWEN4_35B_A3B_Q8_0.id);
    expect(selectRecommendedLocalVariant(makeBaseReport())?.id).toBe(QWEN4_35B_A3B_Q4KM.id);
    expect(
      selectRecommendedLocalVariant(
        makeBaseReport({
          gpuVramTotalMB: 16_384,
          gpuVramTotalGB: 16,
          gpuVramFreeMB: 15_500,
        }),
      )?.id,
    ).toBe(QWEN4_35B_A3B_IQ2XS.id);
    expect(
      selectRecommendedLocalVariant(
        makeBaseReport({
          gpuVramTotalMB: 12_288,
          gpuVramTotalGB: 12,
          gpuVramFreeMB: 11_500,
        }),
      )?.id,
    ).toBe(INKLING_2_MINI_IQ4_NL.id);

    // Contended 24 GB CUDA (only 14 GB free right now) -> steps down from Q4_K_M to UD-IQ2_XS!
    expect(
      selectRecommendedLocalVariant(
        makeBaseReport({
          gpuVramTotalMB: 24_576,
          gpuVramTotalGB: 24,
          gpuVramFreeMB: 14_336,
        }),
        PSIONIC_MODEL_CATALOG,
      )?.id,
    ).toBe(QWEN4_35B_A3B_IQ2XS.id);
  });

  it("performs lossless two-way RC8 preference migration & sync for localModelConfigs, lastVerifiedSelection, and bootstrapEnabled", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-rc8-prefs-migration-"));
    const dbFile = path.join(tmp, "desktop.db");
    try {
      // 1. Seed raw v1.0.0-rc8 SQLite database WITHOUT localModelConfigs, localModelLastVerifiedSelection, or localModelBootstrapEnabled
      {
        const rawDb = new DatabaseSync(dbFile);
        rawDb.exec(`
          CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_ms INTEGER NOT NULL);
        `);
        const rc8Payload = {
          selectedModel: "psionic/qwen4-35b-a3b",
          localModelVariantId: "inkling-2-mini-uncensored-lora",
          localModelContextTokens: 16_384,
          localModelQwen4VariantId: "qwen4-35b-a3b-q4km",
          localModelQwen4ContextTokens: 262_144,
          localModelReasoningEffort: "high",
          localModelPrewarm: true,
          localModelDsparkEnabled: false,
          localModelQwen4MtpEnabled: false,
          localModelQwen4VisionEnabled: true,
        };
        rawDb
          .prepare("INSERT INTO kv (key, value, updated_ms) VALUES (?, ?, ?)")
          .run("desktop.prefs", JSON.stringify(rc8Payload), Date.now());
        rawDb.close();
      }

      // 2. Open with createDesktopStore -> verify automatic RC8 -> localModelConfigs migration
      const store = createDesktopStore(dbFile);
      try {
        expect(DEFAULT_DESKTOP_PREFS.localModelBootstrapEnabled).toBe(true);
        expect(DEFAULT_DESKTOP_PREFS.localModelLastVerifiedSelection).toBeNull();

        const migrated = store.getPrefs();
        expect(migrated.localModelBootstrapEnabled).toBe(true);
        expect(migrated.localModelLastVerifiedSelection).toBeNull();
        expect(migrated.localModelConfigs["inkling-2-mini"]).toEqual({
          contextTokens: 16_384,
          mtpEnabled: false,
          reasoningEffort: "high",
          activeLoraId: "inkling-2-mini-uncensored-lora",
        });
        expect(migrated.localModelConfigs["qwen4-35b-a3b"]).toEqual({
          contextTokens: 262_144,
          mtpEnabled: false,
          visionEnabled: true,
          reasoningEffort: "high",
        });

        // 3. Updating localModelConfigs syncs back to flat RC8 fields AND preserves xhigh/off & activeLoraId
        const updatedViaMap = store.savePrefs({
          localModelConfigs: {
            ...migrated.localModelConfigs,
            "qwen4-35b-a3b": {
              contextTokens: 131_072,
              mtpEnabled: true,
              visionEnabled: false,
              activeLoraId: "qwen4-coder-lora",
              reasoningEffort: "xhigh",
            },
            "inkling-2-mini": {
              contextTokens: 32_768,
              mtpEnabled: true,
              activeLoraId: null,
              reasoningEffort: "off",
            },
          },
          localModelLastVerifiedSelection: {
            variantId: "qwen4-35b-a3b-q4km",
            contextTokens: 131_072,
            activeLoraId: "qwen4-coder-lora",
          },
          localModelBootstrapEnabled: false,
        });

        expect(updatedViaMap.localModelQwen4ContextTokens).toBe(131_072);
        expect(updatedViaMap.localModelQwen4MtpEnabled).toBe(true);
        expect(updatedViaMap.localModelQwen4VisionEnabled).toBe(false);
        expect(updatedViaMap.localModelContextTokens).toBe(32_768);
        expect(updatedViaMap.localModelDsparkEnabled).toBe(true);
        expect(updatedViaMap.localModelReasoningEffort).toBe("high"); // xhigh -> legacy high
        expect(updatedViaMap.localModelBootstrapEnabled).toBe(false);
        expect(updatedViaMap.localModelLastVerifiedSelection).toEqual({
          variantId: "qwen4-35b-a3b-q4km",
          contextTokens: 131_072,
          activeLoraId: "qwen4-coder-lora",
        });

        // 4. Updating a flat RC8 field syncs into localModelConfigs WITHOUT clobbering xhigh or activeLoraId!
        const updatedViaFlat = store.savePrefs({
          localModelQwen4ContextTokens: 524_288,
        });
        expect(getLocalModelEntryConfig(updatedViaFlat, "qwen4-35b-a3b-q4km")).toEqual({
          contextTokens: 524_288,
          mtpEnabled: true,
          visionEnabled: false,
          activeLoraId: "qwen4-coder-lora",
          reasoningEffort: "xhigh",
        });
      } finally {
        store.close();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("spawns Qwen4LocalSupervisor with --chat-template-file & --lora and executes fetchProps, setLora, and runQualify over HTTP", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-qwen4-hooks-"));
    const templateFile = path.join(tmp, "qwen4-tools-override.jinja");
    const loraFile = path.join(tmp, "qwen4-domain-adapter.gguf");
    fs.writeFileSync(templateFile, "{{ messages }}");
    fs.writeFileSync(loraFile, "GGUF-LORA");

    let lastLoraPayload: unknown = null;
    const mockSidecarScript = path.join(tmp, "mock-qwen4-hooks-server.mjs");
    fs.writeFileSync(
      mockSidecarScript,
      [
        'import fs from "node:fs";',
        'import http from "node:http";',
        "const args = process.argv.slice(2);",
        `fs.writeFileSync(${JSON.stringify(path.join(tmp, "spawned-args.json"))}, JSON.stringify(args));`,
        'const getFlag = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : ""; };',
        'const port = Number(getFlag("--port"));',
        'let activeLora = getFlag("--lora") || null;',
        "const server = http.createServer((req, res) => {",
        '  if (req.url === "/health") {',
        '    res.writeHead(200, { "content-type": "application/json" });',
        '    res.end(JSON.stringify({ ok: true, engine: "psionic-metal", ctx: 131072, model: "qwen4-35b-a3b", mtp_ready: true, vision_ready: true }));',
        "    return;",
        "  }",
        '  if (req.url === "/props") {',
        '    res.writeHead(200, { "content-type": "application/json" });',
        '    res.end(JSON.stringify({ ok: true, model_alias: "qwen4-35b-a3b", ctx: 131072, chat_template_tool_use: true, modalities: { vision: true, audio: false }, mtp_ready: true, active_lora: activeLora }));',
        "    return;",
        "  }",
        '  if (req.url === "/lora-adapters" && req.method === "POST") {',
        '    let body = "";',
        '    req.on("data", (c) => { body += c; });',
        '    req.on("end", () => {',
        "      const parsed = JSON.parse(body);",
        "      activeLora = Array.isArray(parsed) && parsed.length > 0 ? parsed[0].path : null;",
        '      res.writeHead(200, { "content-type": "application/json" });',
        "      res.end(JSON.stringify({ ok: true, active_lora: activeLora, adapters: parsed }));",
        "    });",
        "    return;",
        "  }",
        '  if (req.url === "/qualify" && req.method === "POST") {',
        '    res.writeHead(200, { "content-type": "application/json" });',
        '    res.end(JSON.stringify({ ok: true, measured_tok_per_sec: 65.4, ttft_ms: 140, verified_chat: true, verified_tools: true, verified_vision: true, context_tokens: 131072, active_lora: activeLora }));',
        "    return;",
        "  }",
        "  res.writeHead(404); res.end();",
        "});",
        'server.listen(port, "127.0.0.1");',
      ].join("\n"),
    );

    // Also spin up a second lightweight HTTP server without /qualify to verify the /v1/chat/completions fallback!
    const chatFallbackServer = http.createServer((req, res) => {
      if (req.url === "/health") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, engine: "psionic-cuda", ctx: 65536 }));
        return;
      }
      if (req.url === "/v1/lora" && req.method === "POST") {
        let b = "";
        req.on("data", (c) => {
          b += String(c);
        });
        req.on("end", () => {
          lastLoraPayload = JSON.parse(b);
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
        });
        return;
      }
      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: "",
                  tool_calls: [
                    {
                      id: "call_1",
                      type: "function",
                      function: { name: "ping_probe", arguments: '{"nonce":"ok"}' },
                    },
                  ],
                },
              },
            ],
            usage: { completion_tokens: 20 },
            timings: { predicted_per_second: 52.8 },
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => chatFallbackServer.listen(0, "127.0.0.1", () => resolve()));
    const fallbackPort = (chatFallbackServer.address() as { port: number }).port;

    const isolatedPort = await findFreeLocalPort();
    const supervisor = new Qwen4LocalSupervisor({
      homeDir: tmp,
      defaultPort: isolatedPort,
      platform: "darwin",
      arch: "arm64",
      ctxTokens: 131_072,
      getChatTemplateFile: () => templateFile,
      getLoraPath: () => loraFile,
      spawnCommand: {
        command: process.execPath,
        prefixArgs: [mockSidecarScript],
      },
    });

    const fallbackSupervisor = new Qwen4LocalSupervisor({
      homeDir: path.join(tmp, "fb"),
      env: { OA_PSIONIC_QWEN4_URL: `http://127.0.0.1:${fallbackPort}/v1` },
    });

    try {
      await supervisor.ensureServerBaseUrl();
      const spawnedArgs = JSON.parse(
        fs.readFileSync(path.join(tmp, "spawned-args.json"), "utf8"),
      ) as string[];
      expect(spawnedArgs).toContain("--chat-template-file");
      expect(spawnedArgs[spawnedArgs.indexOf("--chat-template-file") + 1]).toBe(templateFile);
      expect(spawnedArgs).toContain("--lora");
      expect(spawnedArgs[spawnedArgs.indexOf("--lora") + 1]).toBe(loraFile);

      const snap = supervisor.getServerSnapshot();
      expect(snap.chatTemplateFile).toBe(templateFile);
      expect(snap.activeLoraPath).toBe(loraFile);

      const props = await supervisor.fetchProps();
      expect(props).toMatchObject({
        ok: true,
        contextTokens: 131_072,
        chatTemplateToolUse: true,
        modalities: { vision: true, audio: false },
        mtpReady: true,
        activeLora: loraFile,
      });

      const qual = await supervisor.runQualify({ verifyTools: true, verifyVision: true });
      expect(qual).toMatchObject({
        ok: true,
        measuredTokPerSec: 65.4,
        verifiedChat: true,
        verifiedTools: true,
        verifiedVision: true,
        contextTokens: 131_072,
      });

      // Clear LoRA hot-swap via /lora-adapters
      const clearedLora = await supervisor.setLora(null);
      expect(clearedLora.ok).toBe(true);
      expect(clearedLora.activeLoraPath).toBeNull();
      const propsAfterClear = await supervisor.fetchProps();
      expect(propsAfterClear?.activeLora).toBeNull();

      // Verify /v1/lora and /v1/chat/completions fallback when /lora-adapters and /qualify return 404
      const fbLora = await fallbackSupervisor.setLora({ path: loraFile, scale: 0.75 });
      expect(fbLora.ok).toBe(true);
      expect(lastLoraPayload).toMatchObject({ lora_path: loraFile, scale: 0.75 });

      const fbQual = await fallbackSupervisor.runQualify({ verifyTools: true });
      expect(fbQual.ok).toBe(true);
      expect(fbQual.verifiedTools).toBe(true);
      expect(fbQual.measuredTokPerSec).toBe(52.8);

      // Verify IPC boundary validators
      expect(validateLocalModelBootstrapParams({ enabled: true })).toEqual({
        ok: true,
        value: { enabled: true },
      });
      expect(validateLocalModelBootstrapParams({ enabled: "yes" }).ok).toBe(false);
      expect(
        validateLocalModelEntryConfigParams({
          modelId: "qwen4-35b-a3b",
          contextTokens: 262_144,
          reasoningEffort: "xhigh",
        }),
      ).toEqual({
        ok: true,
        value: {
          modelId: "qwen4-35b-a3b",
          contextTokens: 262_144,
          reasoningEffort: "xhigh",
        },
      });
      expect(validateLocalModelSetLoraParams({ loraPath: "  /tmp/a.gguf  ", scale: 0.5 })).toEqual({
        ok: true,
        value: { loraPath: "/tmp/a.gguf", scale: 0.5 },
      });
    } finally {
      await supervisor.dispose();
      await fallbackSupervisor.dispose();
      await new Promise<void>((resolve) => chatFallbackServer.close(() => resolve()));
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
