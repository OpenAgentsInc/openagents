// Firm reason: 6 (Vitest Desktop LocalModelController integration suite for #14358 #14359 #14360)
import crypto from "node:crypto"
import fs from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { ModelProfileStore } from "@openagentsinc/agent/sidecars/modelQualification.ts"
import type { LocalModelSnapshot } from "@openagentsinc/shared/electron-bridge.ts"
import { buildDesktopModelsList } from "../providers/byokDesktopHelpers.ts"
import { DEFAULT_DESKTOP_PREFS, type DesktopPrefs } from "../storage.ts"
import {
  PSIONIC_MODEL_CATALOG,
  PsionicLocalModelManager,
  QWEN4_35B_A3B_CUSTOM,
  QWEN4_35B_A3B_Q4KM,
  type PsionicModelVariant,
  type Qwen4LocalSupervisor
} from "./index.ts"
import { createLocalModelController } from "./localModelController.ts"

/** Builds a valid binary GGUF v3 header buffer with arbitrary string/uint32 KV metadata. */
function makeRealGgufV3Buffer(kvs: ReadonlyArray<readonly [string, "string" | "u32", string | number]>): Buffer {
  const chunks: Buffer[] = []
  const hdr = Buffer.alloc(24)
  hdr.write("GGUF", 0, 4, "ascii")
  hdr.writeUInt32LE(3, 4) // version 3
  hdr.writeBigUInt64LE(0n, 8) // tensor_count = 0
  hdr.writeBigUInt64LE(BigInt(kvs.length), 16)
  chunks.push(hdr)

  const pushStr = (s: string) => {
    const b = Buffer.from(s, "utf8")
    const len = Buffer.alloc(8)
    len.writeBigUInt64LE(BigInt(b.length), 0)
    chunks.push(len, b)
  }

  for (const [key, kind, val] of kvs) {
    pushStr(key)
    const t = Buffer.alloc(4)
    if (kind === "string") {
      t.writeUInt32LE(8, 0) // GGUF_TYPE_STRING
      chunks.push(t)
      pushStr(String(val))
    } else {
      t.writeUInt32LE(4, 0) // GGUF_TYPE_UINT32
      const v = Buffer.alloc(4)
      v.writeUInt32LE(Number(val), 0)
      chunks.push(t, v)
    }
  }
  return Buffer.concat(chunks)
}

describe("Qwen4 Desktop HW, GGUF Preflight, Bootstrap & Rollback Integration (#14358, #14359, #14360)", () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      await fsp.rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  })

  it("re-probes hardware live (clearing VRAM contention), preflights HF Range headers, qualifies P1–P6, and rolls back failed custom activation", async () => {
    const rootDir = await fsp.mkdtemp(path.join(os.tmpdir(), "oa-qwen4-int-"))
    tempDirs.push(rootDir)
    const modelsRoot = path.join(rootDir, "models")
    await fsp.mkdir(modelsRoot, { recursive: true })

    // Dynamic hardware probe state: starts contended (LM_HW_VRAM_CONTENTION), clears on Re-probe!
    let freeVramMb = 6_000 // Out of 49,152 MB RTX 5090 -> contended for 19 GiB Qwen4 GPU resident!
    const execProbe = async () => ({
      stdout: JSON.stringify({
        schema_version: 2,
        ok: true,
        backend: "cuda",
        device_name: "NVIDIA GeForce RTX 5090",
        unified_memory: false,
        system_ram_mb: 131_072,
        working_set_mb: 49_152,
        apple_family: 0,
        gpu_vram_total_mb: 49_152,
        gpu_vram_free_mb: freeVramMb,
        sm_major: 12,
        sm_minor: 0,
        has_nvrtc: true,
        has_ptx: true,
        recommended_ctx: 32_768,
        driver_version: "572.42",
        cuda_driver_floor_ok: true,
        devices: [
          {
            index: 0,
            vendor: "nvidia",
            name: "NVIDIA GeForce RTX 5090",
            memory_type: "discrete",
            vram_total_mb: 49_152,
            vram_free_mb: freeVramMb,
            vram_used_by_others_mb: 49_152 - freeVramMb,
            sm_major: 12,
            sm_minor: 0,
            apple_family: 0,
            integrated_igpu: false,
            interconnect_rank: 2
          }
        ],
        error: null
      }),
      stderr: ""
    })

    // Valid Qwen4 chat GGUF buffer & non-chat mmproj buffer for HF preflight + local import
    const validQwen4Gguf = makeRealGgufV3Buffer([
      ["general.architecture", "string", "qwen4exp"],
      ["general.name", "string", "Qwen4-35B-A3B"],
      ["general.file_type", "u32", 15],
      ["qwen4exp.block_count", "u32", 40],
      ["qwen4exp.context_length", "u32", 262_144],
      ["tokenizer.chat_template", "string", "{% if tools %}<tool_call>{% endif %}{% if enable_thinking %}<think></think>{% endif %}"]
    ])
    const mmprojGguf = makeRealGgufV3Buffer([
      ["general.architecture", "string", "clip"],
      ["general.type", "string", "projector"]
    ])

    // Seed verified Qwen4 Q4_K_M file on disk in small test catalog
    const validQ4Sha = crypto.createHash("sha256").update(validQwen4Gguf).digest("hex")
    const testQ4Variant: PsionicModelVariant = {
      ...QWEN4_35B_A3B_Q4KM,
      shards: undefined,
      fileName: "Qwen4-35B-A3B-Q4_K_M.gguf",
      expectedBytes: validQwen4Gguf.length,
      sha256: validQ4Sha,
      downloadURL: "https://huggingface.co/OpenAgents/Qwen4-35B-A3B-GGUF/resolve/main/Qwen4-35B-A3B-Q4_K_M.gguf"
    }
    const starterGguf = makeRealGgufV3Buffer([
      ["general.architecture", "string", "inkling2_loop"],
      ["general.name", "string", "Inkling-2-Mini"],
      ["inkling2_loop.block_count", "u32", 24],
      ["inkling2_loop.context_length", "u32", 32_768]
    ])
    const starterSha = crypto.createHash("sha256").update(starterGguf).digest("hex")
    const testStarterVariant: PsionicModelVariant = {
      ...PSIONIC_MODEL_CATALOG[0]!,
      fileName: "Inkling-2-Mini-IQ4_NL.gguf",
      expectedBytes: starterGguf.length,
      sha256: starterSha,
      downloadURL: "https://huggingface.co/OpenAgents/Inkling-2-Mini-GGUF/resolve/main/Inkling-2-Mini-IQ4_NL.gguf"
    }
    const testCatalog: readonly PsionicModelVariant[] = [
      testStarterVariant,
      testQ4Variant,
      QWEN4_35B_A3B_CUSTOM
    ]

    const fetchMock: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      const auth = new Headers(init?.headers).get("authorization") ?? ""
      if (url.includes("/gated/")) {
        if (!auth.startsWith("Bearer hf_")) {
          return new Response("Unauthorized", { status: 401 })
        }
      }
      if (url.includes("mmproj")) {
        return new Response(new Uint8Array(mmprojGguf), {
          status: 206,
          headers: {
            "content-range": `bytes 0-${mmprojGguf.length - 1}/${mmprojGguf.length}`,
            "content-length": String(mmprojGguf.length)
          }
        })
      }
      if (url.includes("Inkling-2-Mini")) {
        return new Response(new Uint8Array(starterGguf), {
          status: 206,
          headers: {
            "content-range": `bytes 0-${starterGguf.length - 1}/${starterGguf.length}`,
            "content-length": String(starterGguf.length)
          }
        })
      }
      return new Response(new Uint8Array(validQwen4Gguf), {
        status: 206,
        headers: {
          "content-range": `bytes 0-${validQwen4Gguf.length - 1}/36507222016`,
          "content-length": String(validQwen4Gguf.length)
        }
      })
    }

    const binDir = path.join(rootDir, ".openagents", "bin")
    await fsp.mkdir(binDir, { recursive: true })
    const fakeBin = path.join(binDir, process.platform === "win32" ? "psionic-qwen4-serve.exe" : "psionic-qwen4-serve")
    await fsp.writeFile(fakeBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 })

    const psionic = new PsionicLocalModelManager({
      store: {
        rootDir: modelsRoot,
        homeDir: rootDir,
        catalog: testCatalog,
        fetchFn: fetchMock,
        freeDiskBytesFn: () => 250 * 1024 ** 3
      },
      hardware: {
        platform: "linux",
        arch: "x64",
        homeDir: rootDir,
        repoRoot: null,
        allowDevWorktreeFallback: false,
        execFileFn: execProbe as never
      }
    })
    // Override supervisor launch on manager for starter bootstrap check
    psionic.ensureServerReady = async (vid) => ({
      state: "ready",
      pid: 4242,
      port: 8091,
      baseUrl: "http://127.0.0.1:8091",
      engine: "psionic-cuda",
      ctx: 32_768,
      modelId: vid ?? testStarterVariant.id,
      modelFile: testStarterVariant.fileName,
      loraFile: "",
      dsparkActive: false,
      restarts: 0,
      error: null
    })
    psionic.stopServer = async () => {}

    let prefs: DesktopPrefs = {
      ...DEFAULT_DESKTOP_PREFS,
      selectedModel: "psionic/qwen4-35b-a3b",
      localModelQwen4VariantId: testQ4Variant.id
    }
    let turnActive = false
    let qwen4BootShouldFail = false
    let qwen4State: "idle" | "ready" = "idle"
    const broadcasts: LocalModelSnapshot[] = []

    const fakeQwen4Local = {
      resolvePaths: () => ({
        supported: true,
        backend: "cuda" as const,
        binaryPath: fakeBin,
        kernelsPath: fakeBin,
        modelDir: path.join(modelsRoot, "qwen4-35b-a3b"),
        modelPath: psionic.store.isInstalled(testQ4Variant.id)
          ? psionic.store.weightsPath(testQ4Variant)
          : null,
        variantId: prefs.localModelQwen4VariantId || testQ4Variant.id,
        installed: psionic.store.isInstalled(prefs.localModelQwen4VariantId || testQ4Variant.id),
        mtpPresent: false,
        mtpPath: null,
        mmprojPresent: false,
        mmprojPath: null
      }),
      isMtpActive: () => false,
      isVisionReady: () => false,
      getServerSnapshot: () => ({
        state: qwen4State,
        port: qwen4State === "ready" ? 8093 : null,
        baseUrl: qwen4State === "ready" ? "http://127.0.0.1:8093" : null,
        engine: qwen4State === "ready" ? "psionic-cuda" : null,
        ctx: qwen4State === "ready" ? 131_072 : null,
        modelFile: testQ4Variant.fileName,
        mtpActive: false,
        visionReady: false,
        error: null
      }),
      ensureServerBaseUrl: async () => {
        if (qwen4BootShouldFail) {
          throw new Error("Simulated corrupt custom GGUF tensor layout")
        }
        qwen4State = "ready"
        return "http://127.0.0.1:8093"
      },
      restartServerBaseUrl: async () => {
        if (qwen4BootShouldFail) {
          qwen4State = "idle"
          throw new Error("Simulated corrupt custom GGUF tensor layout")
        }
        qwen4State = "ready"
        return "http://127.0.0.1:8093"
      },
      setLora: async (input: { loraPath?: string | null; scale?: number }) => ({
        ok: true,
        activeLoraPath: input.loraPath ?? null,
        scale: input.scale ?? 1.0,
        restarted: false,
        error: null
      }),
      dispose: async () => {
        qwen4State = "idle"
      },
      onStartupStatusChange: () => () => {}
    } as unknown as Qwen4LocalSupervisor

    let customPickPath: string | null = null
    const profileStore = new ModelProfileStore({
      filePath: path.join(modelsRoot, "profiles.json")
    })

    const qualifyFetchMock: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith("/v1/qualify")) {
        return new Response(
          JSON.stringify({
            ok: true,
            mandatory_passed: true,
            passed: true,
            capabilities: {
              chat_ready: true,
              tools_verified: true,
              thinking_verified: true,
              vision_verified: false
            },
            metrics: {
              cold_ttft_ms: 145,
              warm_ttft_ms: 62,
              prefill_tok_per_sec: 1840,
              decode_tok_per_sec: 88.4
            },
            probes: [
              { id: "P1", status: "pass", mandatory: true, duration_ms: 40, detail: "READY_OK" },
              { id: "P2", status: "pass", mandatory: true, duration_ms: 55, detail: "tool_call ok" },
              { id: "P3", status: "pass", mandatory: true, duration_ms: 48, detail: "roundtrip ok" },
              { id: "P4", status: "pass", mandatory: false, duration_ms: 35, detail: "think closed" },
              { id: "P5", status: "skipped", mandatory: false, duration_ms: 0, detail: "no mmproj" },
              { id: "P6", status: "pass", mandatory: false, duration_ms: 90, detail: "88.4 tok/s" }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return new Response("Not found", { status: 404 })
    }

    const controller = createLocalModelController({
      psionic,
      qwen4Local: fakeQwen4Local,
      profileStore,
      qualifyFetchFn: qualifyFetchMock,
      bootstrapTurnPollMs: 25,
      getPrefs: () => prefs,
      savePrefs: (patch) => {
        prefs = { ...prefs, ...patch }
        return prefs
      },
      isTurnActive: () => turnActive,
      broadcastLocalModel: (s) => broadcasts.push(s),
      pickGgufFile: async () => customPickPath,
      revealDir: () => true,
      openLog: async () => true
    })

    // 1. Initial probe reports live VRAM contention (`LM_HW_VRAM_CONTENTION`, `temporarilyBlocked: true`)
    const initialSnap = await controller.getSnapshotAsync()
    expect(initialSnap.hardware.verdict).toBe("LM_HW_VRAM_CONTENTION")
    expect(initialSnap.hardware.temporarilyBlocked).toBe(true)
    expect(initialSnap.hardware.devices?.[0]?.contentionWarning).toBe(true)

    // 2. User closes competing GPU app -> clicks Re-probe Hardware (`localModelReprobeHardware`)
    freeVramMb = 46_000
    const reprobeRes = (await controller.handleInvoke("localModelReprobeHardware", {})) as Record<
      string,
      unknown
    >
    expect(reprobeRes["ok"]).toBe(true)
    const afterReprobe = controller.buildSnapshot()
    expect(afterReprobe.hardware.verdict).toBe("LM_HW_OK")
    expect(afterReprobe.hardware.temporarilyBlocked).toBeFalsy()
    expect(afterReprobe.hardware.supported).toBe(true)

    // 3. Hugging Face Range preflight (`localModelPreflightHf`): gated 401, mmproj refusal, and valid chat 206
    const gatedRes = (await controller.handleInvoke("localModelPreflightHf", {
      url: "https://huggingface.co/org/gated/resolve/main/model.gguf"
    })) as Record<string, unknown>
    expect(gatedRes["ok"]).toBe(false)
    expect((gatedRes["preflight"] as { refusalCode: string }).refusalCode).toBe(
      "gated_repo_token_required"
    )

    const mmprojRes = (await controller.handleInvoke("localModelPreflightHf", {
      url: "https://huggingface.co/org/repo/resolve/main/mmproj-bf16.gguf"
    })) as Record<string, unknown>
    expect(mmprojRes["ok"]).toBe(false)
    expect((mmprojRes["preflight"] as { refusalCode: string }).refusalCode).toBe(
      "wrong_artifact_kind"
    )

    const validPreflight = (await controller.handleInvoke("localModelPreflightHf", {
      url: "https://huggingface.co/OpenAgents/Qwen4-35B-A3B-GGUF/resolve/main/Qwen4-35B-A3B-Q4_K_M.gguf"
    })) as Record<string, unknown>
    expect(validPreflight["ok"]).toBe(true)
    const ctxEstimates = validPreflight["contextEstimates"] as Array<{
      ctxTokens: number
      fit: { fits: boolean }
    }>
    expect(ctxEstimates.map((c) => c.ctxTokens)).toEqual([32_768, 65_536, 131_072, 262_144])
    expect(ctxEstimates[0]?.fit.fits).toBe(true)

    // 4. Instant-Start Bootstrap-Then-Hot-Swap (`localModelStartBootstrap`) with active-turn settle deferral!
    turnActive = true
    const bootPromise = controller.handleInvoke("localModelStartBootstrap", {
      starterVariantId: testStarterVariant.id,
      targetVariantId: testQ4Variant.id,
      awaitCompletion: true
    })
    // Wait until bootstrap reaches `awaiting_turn_settle` while `turnActive === true`
    const deadline = Date.now() + 5_000
    while (
      controller.buildSnapshot().bootstrap?.phase !== "awaiting_turn_settle" &&
      Date.now() < deadline
    ) {
      await new Promise((r) => setTimeout(r, 20))
    }
    expect(controller.buildSnapshot().bootstrap?.phase).toBe("awaiting_turn_settle")
    expect(qwen4State).toBe("idle") // Must NOT swap mid-turn!

    // Finish active turn -> bootstrap settles and hot-swaps atomically to Qwen4
    turnActive = false
    const bootRes = (await bootPromise) as Record<string, unknown>
    expect(bootRes["ok"]).toBe(true)
    expect(qwen4State).toBe("ready")
    expect(controller.buildSnapshot().bootstrap?.phase).toBe("ready")
    expect(prefs.localModelLastVerifiedSelection?.variantId).toBe(testQ4Variant.id)

    // 5. Post-load Qualification (`localModelQualify`) persists receipt & enriches `buildDesktopModelsList`
    const qualRes = (await controller.handleInvoke("localModelQualify", {
      variantId: testQ4Variant.id
    })) as Record<string, unknown>
    expect(qualRes["ok"]).toBe(true)
    const qualifiedSnap = controller.buildSnapshot()
    const q4SnapVar = qualifiedSnap.variants.find((v) => v.id === testQ4Variant.id)
    expect(q4SnapVar?.measuredTokPerSec).toBeCloseTo(88.4, 1)
    expect(q4SnapVar?.verifiedTools).toBe(true)

    const desktopModels = buildDesktopModelsList(qualifiedSnap, null, null, null)
    const qwen4DesktopOpt = desktopModels.find((m) => m.id === "psionic/qwen4-35b-a3b")
    expect(qwen4DesktopOpt?.measuredTokPerSec).toBeCloseTo(88.4, 1)
    expect(qwen4DesktopOpt?.verifiedTools).toBe(true)

    // 6. Transactional Switch Rollback (`localModelImportGguf` with `activate: true` when new GGUF fails boot)
    const customFile = path.join(rootDir, "custom-broken-qwen4.gguf")
    await fsp.writeFile(customFile, validQwen4Gguf)
    customPickPath = customFile
    qwen4BootShouldFail = true

    const importFailRes = (await controller.handleInvoke("localModelImportGguf", {
      customVariantId: QWEN4_35B_A3B_CUSTOM.id,
      activate: true
    })) as Record<string, unknown>
    expect(importFailRes["ok"]).toBe(false)
    expect(importFailRes["rolledBack"]).toBe(true)
    expect(prefs.localModelQwen4VariantId).toBe(testQ4Variant.id)
    expect(controller.buildSnapshot().rollbackNotice).toMatchObject({
      failedVariantId: QWEN4_35B_A3B_CUSTOM.id,
      restoredVariantId: testQ4Variant.id
    })

    await controller.dispose()
    expect(fs.existsSync(path.join(modelsRoot, "profiles.json"))).toBe(true)
  })
})
