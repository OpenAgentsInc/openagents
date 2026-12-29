/**
 * Comprehensive Unit & Integration Suite for Zeratul v0 (`ZRT-01` + `ZRT-02`):
 *
 * - Deliverable 1: `psionic/zeratul` first-class target, index-`0` `Shift+Tab` cycle ahead of
 *   `local/pq4a` -> `Neon` -> `Carbon` -> `Helium`, startup default when local `PQ4A` is installed
 *   on disk (and no preference is pinned), honest `"not-installed"` picker state + `/models` prompt
 *   when `PQ4A` is absent, `/agent` slash command, and `--agent zeratul` CLI flag.
 * - Deliverable 2: `ZEALOT_SYSTEM_ONE_PACK` (`~104 MB`), 5× Wave-1 `ZCT1` v2 SHA-256 verification,
 *   warm `cartridges-v2-psionic-native/<id>/<file>.zct1` zero-redownload recognition, `decisionPack`
 *   on `planFirstRunLocalPack`, and non-blocking graceful fallback (`ensureZeratulStackReady`).
 * - Deliverable 3: `Zeratul` v0 inside `PsionicEngine` (`executionStrategy: "zeratul-crafted"`),
 *   `< 4K` crafted context across multi-step tool rounds, `Flag-Sec` diff audit, `MetaAttn` RLM log
 *   pruning, `Verify` completion guard (rejecting unverified / `|| true` masked edits), Darklit v2
 *   `< 2` mid-dot status badge, and `zeratul.trace.v1` transcript telemetry.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import { cloudCapabilities } from "#capabilities/cloud"
import {
  HARD_CEILING_CRAFTED_CONTEXT_TOKENS,
  ZERATUL_STACK_PIN_SCHEMA_ID,
  ZERATUL_TRACE_SCHEMA_ID,
  clearSessionZeratulMemory,
  formatZeratulStatusSummary,
  getLatestSessionZeratulTelemetry,
  resolveTurnExecutionStrategy
} from "@openagentsinc/agent/psionic-engine/index.ts"
import {
  ZEALOT_BPE_32K_COMPANION,
  ZEALOT_CARTRIDGES_V2_COMPANIONS,
  ZEALOT_GATE_96M_Q8_V1_VARIANT,
  type PsionicHardwareSelectionReport
} from "@openagentsinc/agent/sidecars/catalog.ts"
import {
  ZEALOT_SYSTEM_ONE_PACK,
  planFirstRunLocalPack
} from "@openagentsinc/agent/sidecars/modelPacks.ts"
import { PsionicModelStore } from "@openagentsinc/agent/sidecars/store.ts"
import {
  ensureZeratulStackReady,
  inspectZeratulZealotStackOnDisk
} from "@openagentsinc/agent/sidecars/zeratulZealotStack.ts"
import type { OpenAgentsStoredAuth } from "../src/auth/openagentsAuth.ts"
import { saveStoredPreferences } from "../src/chat/preferences.ts"
import {
  buildPrimaryModelCycleList,
  selectNextPrimaryModel
} from "../src/chat/primaryModelCycle.ts"
import {
  OPENAGENTS_CARBON_MODEL_ID,
  OPENAGENTS_HELIUM_MODEL_ID,
  OPENAGENTS_NEON_MODEL_ID,
  PSIONIC_ZERATUL_MODEL_ID,
  discoverAvailableModelsDetailed,
  resolveChatSelection,
  withDownloadableLocalModelsForPicker,
  type ChatEndpoint
} from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { createSessionTranscript } from "../src/chat/transcript.ts"
import { parseCliArgs } from "../src/cliArgs.ts"
import { formatFooterLeft, formatModelDisplayName } from "../src/tui/layout.ts"

const TEST_AUTH: OpenAgentsStoredAuth = {
  origin: "https://openagents.com",
  accountId: "acct_zeratul_v0",
  email: "chris@openagents.com",
  label: "Chris",
  accessToken: "oa_at_zeratul_v0",
  authKind: "workos"
}

const tempDirs: Array<string> = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

/** Create a synthetic installed local PQ4A weight + binary layout recognized by `discoverInstalledLocalPsionicModels`. */
function seedSyntheticInstalledPq4a(homeDir: string): string {
  const binDir = path.join(homeDir, ".openagents", "bin")
  fs.mkdirSync(binDir, { recursive: true })
  const binName = process.platform === "win32" ? "psionic-qwen4-serve.exe" : "psionic-qwen4-serve"
  const binPath = path.join(binDir, binName)
  fs.writeFileSync(binPath, "#!/bin/sh\nexit 0\n", { mode: 0o755 })

  const modelDir = path.join(homeDir, ".openagents", "models", "qwen4-35b-a3b")
  fs.mkdirSync(modelDir, { recursive: true })
  const ggufPath = path.join(modelDir, "Qwen4-35B-A3B-Custom.gguf")
  const buf = Buffer.alloc(4096)
  buf.write("GGUF", 0, "ascii")
  buf.writeUInt32LE(3, 4)
  fs.writeFileSync(ggufPath, buf)
  return ggufPath
}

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
    unifiedMemory: true
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Zeratul v0 — Deliverable 1: Shift+Tab Cycle, Startup Default, & Uninstalled Guard", () => {
  it("places psionic/zeratul at index 0 and cycles Zeratul -> PQ4A -> Neon -> Carbon -> Helium -> Zeratul with 0 PQ4A reloads", () => {
    const startEp: ChatEndpoint = {
      provider: "psionic-local",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: PSIONIC_ZERATUL_MODEL_ID,
      executionStrategy: "zeratul-crafted"
    }
    const catalog = [
      {
        id: "local/pq4a",
        label: "PQ4A",
        provider: "psionic-pq4a",
        protocol: "openai" as const,
        baseUrl: "http://127.0.0.1:8093/v1",
        status: "live" as const,
        aliases: ["pq4a"]
      }
    ]

    const list = buildPrimaryModelCycleList({
      currentEndpoint: startEp,
      catalog,
      cloudAuth: TEST_AUTH
    })
    expect(list[0]?.id).toBe(PSIONIC_ZERATUL_MODEL_ID)
    expect(list[0]?.endpoint.executionStrategy).toBe("zeratul-crafted")
    expect(list[0]?.endpoint.baseUrl).toBe("http://127.0.0.1:8093/v1")
    expect(list[1]?.id).toBe("local/pq4a")
    expect(list[1]?.endpoint.executionStrategy).toBe("kv-append")
    expect(list[1]?.endpoint.baseUrl).toBe("http://127.0.0.1:8093/v1")

    if (cloudCapabilities.cloudEnabled) {
      expect(list.map((c) => c.id)).toEqual([
        PSIONIC_ZERATUL_MODEL_ID,
        "local/pq4a",
        OPENAGENTS_NEON_MODEL_ID,
        OPENAGENTS_CARBON_MODEL_ID,
        OPENAGENTS_HELIUM_MODEL_ID
      ])
    } else {
      expect(list.map((c) => c.id)).toEqual([PSIONIC_ZERATUL_MODEL_ID, "local/pq4a"])
    }

    // Step through full cycle and confirm wrap back to Zeratul
    let cur = startEp
    for (let i = 0; i < list.length; i += 1) {
      const next = selectNextPrimaryModel({
        currentEndpoint: cur,
        catalog,
        cloudAuth: TEST_AUTH
      })
      expect(next.changed).toBe(true)
      cur = next.next.endpoint
    }
    expect(cur.model).toBe(PSIONIC_ZERATUL_MODEL_ID)
    expect(cur.executionStrategy).toBe("zeratul-crafted")
  })

  it("defaults to psionic/zeratul on startup when local PQ4A is installed on disk and no preference is pinned, while respecting stored preferences", async () => {
    const homeDir = makeTempDir("oa-zeratul-default-home-")
    seedSyntheticInstalledPq4a(homeDir)

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url === "http://127.0.0.1:8093/v1/models") {
        return new Response(
          JSON.stringify({ data: [{ id: "local/pq4a", name: "PQ4A" }] }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return new Response("offline", { status: 503 })
    }

    const resolvedDefault = await Effect.runPromise(
      resolveChatSelection({
        mode: "local",
        homeDir,
        env: {},
        fetchImpl: mockFetch
      })
    )
    expect(resolvedDefault.endpoint.model).toBe(PSIONIC_ZERATUL_MODEL_ID)
    expect(resolvedDefault.endpoint.provider).toBe("psionic-local")
    expect(resolvedDefault.endpoint.executionStrategy).toBe("zeratul-crafted")
    expect(resolvedDefault.endpoint.baseUrl).toBe("http://127.0.0.1:8093/v1")

    // Pinning `local/pq4a` in stored preferences must be respected on next startup
    saveStoredPreferences({ model: "local/pq4a", provider: "psionic-pq4a" }, homeDir)
    const resolvedPinned = await Effect.runPromise(
      resolveChatSelection({
        mode: "local",
        homeDir,
        env: {},
        fetchImpl: mockFetch
      })
    )
    expect(resolvedPinned.endpoint.model).toBe("local/pq4a")
    expect(
      resolveTurnExecutionStrategy({
        executionStrategy: resolvedPinned.endpoint.executionStrategy,
        model: resolvedPinned.endpoint.model
      })
    ).toBe("kv-append")
  })

  it("migrates legacy pre-v0.7 preferences.json (local/muse-glimmer-1.5) to psionic/zeratul even while Muse Glimmer is live", async () => {
    const homeDir = makeTempDir("oa-zeratul-legacy-glimmer-")
    seedSyntheticInstalledPq4a(homeDir)

    // Write a legacy v0.6 / v0.7.0-rc.1 preferences.json with no `modelDefaultEpoch`
    const prefsDir = path.join(homeDir, ".openagents", "psionic-code")
    fs.mkdirSync(prefsDir, { recursive: true })
    fs.writeFileSync(
      path.join(prefsDir, "preferences.json"),
      JSON.stringify(
        {
          model: "local/muse-glimmer-1.5",
          provider: "psionic-glimmer",
          baseUrl: "http://127.0.0.1:8096/v1",
          theme: "dark"
        },
        null,
        2
      ),
      "utf8"
    )

    // Both Muse Glimmer (:8096) and PQ4A (:8093) are live, simulating an upgrading user
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url === "http://127.0.0.1:8096/v1/models") {
        return new Response(
          JSON.stringify({ data: [{ id: "local/muse-glimmer-1.5", name: "Muse Glimmer 1.5" }] }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url === "http://127.0.0.1:8093/v1/models") {
        return new Response(
          JSON.stringify({ data: [{ id: "local/pq4a", name: "PQ4A" }] }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return new Response("offline", { status: 503 })
    }

    const resolved = await Effect.runPromise(
      resolveChatSelection({
        mode: "auto",
        homeDir,
        env: {},
        fetchImpl: mockFetch
      })
    )
    expect(resolved.endpoint.model).toBe(PSIONIC_ZERATUL_MODEL_ID)
    expect(resolved.endpoint.provider).toBe("psionic-local")
    expect(resolved.endpoint.executionStrategy).toBe("zeratul-crafted")
    expect(resolved.endpoint.baseUrl).toBe("http://127.0.0.1:8093/v1")

    // Explicit `--model local/muse-glimmer-1.5` CLI override still works when requested
    const explicitGlimmer = await Effect.runPromise(
      resolveChatSelection({
        mode: "local",
        model: "local/muse-glimmer-1.5",
        homeDir,
        env: {},
        fetchImpl: mockFetch
      })
    )
    expect(explicitGlimmer.endpoint.model).toBe("local/muse-glimmer-1.5")

    // Initial TUI boot (`preferDefaultZeratul: true`) MUST open on Zeratul even when
    // preferences.json has a current-epoch `local/muse-glimmer-1.5` pin and Glimmer is live!
    saveStoredPreferences(
      { model: "local/muse-glimmer-1.5", provider: "psionic-glimmer", baseUrl: "http://127.0.0.1:8096/v1" },
      homeDir
    )
    const tuiForcedZeratul = await Effect.runPromise(
      resolveChatSelection({
        mode: "auto",
        preferDefaultZeratul: true,
        homeDir,
        env: {},
        fetchImpl: mockFetch
      })
    )
    expect(tuiForcedZeratul.endpoint.model).toBe(PSIONIC_ZERATUL_MODEL_ID)
    expect(tuiForcedZeratul.endpoint.provider).toBe("psionic-local")
    expect(tuiForcedZeratul.endpoint.executionStrategy).toBe("zeratul-crafted")
  })

  it("does NOT trigger REJECT_MASKED dupe loop on read-only environment survey bash commands ending with || echo on zero-edit turns", async () => {
    const cwd = makeTempDir("oa-zeratul-readonly-survey-")
    const { ZeratulTurnController, ZeratulWorkingMemory, isVerificationShellCommand } = await import(
      "@openagentsinc/agent/psionic-engine/zeratul/index.ts"
    )
    const surveyCmd =
      'pwd && echo "---" && ls -la && echo "---" && git log --oneline -5 2>/dev/null || echo "no git"'
    expect(isVerificationShellCommand(surveyCmd)).toBe(false)

    const memory = new ZeratulWorkingMemory(
      "introduce yourself and tell me about your environment"
    )
    const ctrl = new ZeratulTurnController({
      cwd,
      sessionId: "sess_readonly_survey",
      turnId: "turn_readonly_survey",
      turnNumber: 1,
      prompt: "introduce yourself and tell me about your environment",
      memory,
      autoBootZealot: false,
      fetchImpl: async () => new Response("offline", { status: 503 })
    })

    await Effect.runPromise(
      ctrl.ingestToolRoundEffect([
        {
          toolName: "bash",
          rawArgs: JSON.stringify({ command: surveyCmd }),
          ok: true,
          output: `${cwd}\n---\ntotal 0\n---\nno git`,
          preview: cwd
        }
      ])
    )

    const verdict = await Effect.runPromise(
      ctrl.checkStopCompletionEffect({
        assistantText:
          "I am Zeratul, your local coding agent. Workspace surveyed cleanly. What is your will?",
        roundIndex: 1,
        maxRounds: 8
      })
    )
    expect(verdict.allowStop).toBe(true)
    expect(verdict.label).toBe("ACCEPT")
  })

  it("marks psionic/zeratul as not-installed when PQ4A is absent and prompts download on /model zeratul or /agent zeratul", async () => {
    const emptyHome = makeTempDir("oa-zeratul-empty-home-")
    const cwd = makeTempDir("oa-zeratul-empty-cwd-")

    const discovery = await discoverAvailableModelsDetailed({
      mode: "local",
      homeDir: emptyHome,
      env: {},
      fetchImpl: async () => new Response("offline", { status: 503 })
    })
    const pickerModels = withDownloadableLocalModelsForPicker(discovery.models, {
      homeDir: emptyHome,
      env: {}
    })
    const zeratulOpt = pickerModels.find((o) => o.id === PSIONIC_ZERATUL_MODEL_ID)
    expect(zeratulOpt).toBeDefined()
    expect(zeratulOpt?.status).toBe("not-installed")

    const cloudEp: ChatEndpoint = {
      provider: "openagents",
      protocol: "openai",
      baseUrl: "https://openagents.com/api/v1",
      model: OPENAGENTS_NEON_MODEL_ID
    }
    const cycle = buildPrimaryModelCycleList({
      currentEndpoint: cloudEp,
      catalog: pickerModels,
      cloudAuth: TEST_AUTH
    })
    expect(cycle.some((c) => c.id === PSIONIC_ZERATUL_MODEL_ID)).toBe(false)

    const session = new ChatSession(
      cloudEp,
      undefined,
      pickerModels,
      "local",
      undefined,
      undefined,
      cwd,
      undefined,
      { homeDir: emptyHome, bare: true }
    )
    const modelRes = session.handleInput("/model zeratul")
    expect(modelRes.kind).toBe("output")
    if (modelRes.kind === "output") {
      expect(modelRes.openModal).toBe("models")
      expect(modelRes.text).toContain("not installed")
    }

    const agentRes = session.handleInput("/agent zeratul")
    expect(agentRes.kind).toBe("output")
    if (agentRes.kind === "output") {
      expect(agentRes.openModal).toBe("models")
    }

    // CLI `--agent zeratul` parses cleanly
    const parsedCli = parseCliArgs(["--agent", "zeratul", "-p", "hello"])
    expect(parsedCli.agent).toBe("zeratul")
  })
})

describe("Zeratul v0 — Deliverable 2: ZEALOT_SYSTEM_ONE_PACK, Warm ZCT1 Discovery, & Non-Blocking Fallback", () => {
  it("pins 5 Wave-1 ZCT1 v2 cartridges + Zealot-Gate 96M Q8 + tokenizer (~104 MB) and attaches decisionPack on pq4a-ready hardware", () => {
    expect(ZEALOT_CARTRIDGES_V2_COMPANIONS).toHaveLength(5)
    expect(ZEALOT_CARTRIDGES_V2_COMPANIONS.map((c) => c.id)).toEqual([
      "oa.zealot.evidence.v2",
      "oa.zealot.flag-sec.v2",
      "oa.zealot.meta-attn.v2",
      "oa.zealot.verify.v2",
      "oa.zealot.route.v2"
    ])
    expect(ZEALOT_SYSTEM_ONE_PACK.id).toBe("zealot-system-one")
    expect(ZEALOT_SYSTEM_ONE_PACK.engineBinary).toBe("psionic-zealot-gate-serve")

    const rec = planFirstRunLocalPack(makeMacHw(64))
    expect(rec.tier).toBe("pq4a-ready")
    if (rec.tier !== "pq4a-ready") {
      throw new Error(`Expected pq4a-ready, got ${rec.tier}`)
    }
    expect(rec.decisionPack).toBeDefined()
    expect(rec.decisionPack?.pack.id).toBe("zealot-system-one")
    // ~104 MB total (95.17 MB .zq8 + 130 KB .zbpe + 5 * ~1.75 MB .zct1 = ~104,055,112 B)
    expect(rec.decisionPack?.totalBytes).toBeGreaterThan(100_000_000)
    expect(rec.decisionPack?.totalBytes).toBeLessThan(110_000_000)
  })

  it("recognizes warm cartridges-v2-psionic-native/<id>/<file>.zct1 without re-downloading when SHA-256 matches, and degrades cleanly when offline", async () => {
    const tmpHome = makeTempDir("oa-zealot-warm-home-")
    const modelsRoot = path.join(tmpHome, ".openagents", "models")

    // Create a synthetic companion spec pointing at a warm native cartridge layout to verify 0-byte re-download
    const payload = Buffer.from("ZCT1_SYNTHETIC_WARM_CARTRIDGE_PAYLOAD_V2", "utf8")
    const sha256 = crypto.createHash("sha256").update(payload).digest("hex")
    const nativeDir = path.join(
      modelsRoot,
      "zealot-gate-96m-q8-v1",
      "cartridges-v2-psionic-native",
      "oa.zealot.evidence.v2"
    )
    fs.mkdirSync(nativeDir, { recursive: true })
    const warmPath = path.join(nativeDir, "oa.zealot.evidence.v2.zct1")
    fs.writeFileSync(warmPath, payload)

    let networkCalls = 0
    const store = new PsionicModelStore({
      homeDir: tmpHome,
      rootDir: modelsRoot,
      fetchFn: async () => {
        networkCalls += 1
        return new Response("should not fetch", { status: 500 })
      }
    })
    const synthCompanion = {
      id: "oa.zealot.evidence.v2",
      name: "Test Cartridge",
      description: "Synthetic warm ZCT1 cartridge",
      fileName: "oa.zealot.evidence.v2.zct1",
      downloadURL: "https://huggingface.co/OpenAgentsInc/zealot-gate-96m-q8-v1/resolve/main/x.zct1",
      sourceURL: "https://huggingface.co/OpenAgentsInc/zealot-gate-96m-q8-v1",
      bytes: payload.byteLength,
      expectedBytes: payload.byteLength,
      sha256,
      diskHeadroomBytes: 1024,
      optional: true as const,
      baseVariantId: "zealot-gate-96m-q8-v1",
      modelFamily: "zealot-gate-96m" as const,
      installDirName: "zealot-gate-96m-q8-v1/cartridges-v2"
    }
    const manifest = await store.downloadCompanion(synthCompanion)
    expect(manifest.sha256).toBe(sha256)
    expect(store.getCompanionStatus(synthCompanion).path).toBe(warmPath)
    expect(networkCalls).toBe(0)

    // Verify non-blocking graceful fallback when artifacts are missing and autoDownload is disabled/offline
    const disk = inspectZeratulZealotStackOnDisk({ homeDir: tmpHome, env: {} })
    expect(disk.allArtifactsReady).toBe(false)
    expect(disk.missingItems).toContain(ZEALOT_GATE_96M_Q8_V1_VARIANT.fileName)
    expect(disk.missingItems).toContain(ZEALOT_BPE_32K_COMPANION.fileName)

    const fallbackReady = await ensureZeratulStackReady({
      homeDir: tmpHome,
      env: {},
      fetchImpl: async () => new Response("offline", { status: 503 }),
      autoDownload: false,
      autoSpawnServer: false
    })
    expect(fallbackReady.state).toBe("layer1-fallback")
    expect(fallbackReady.baseUrl).toBeNull()
  })

  it("prefers Ironwood PQ4A pentasoup_v44 LoRA (falling back to trisoup_v42 -> soup_v40_v41 -> v37 -> v41 -> v35) and calibrated v3.4c 8-cartridge Zeratul stack when staged on disk", async () => {
    const tmpHome = makeTempDir("oa-ironwood-v37-home-")
    seedSyntheticInstalledPq4a(tmpHome)
    const {
      QWEN4_PQ4A_PENTASOUP_V44_LORA_REL_PATH,
      QWEN4_PQ4A_SOUP_V40_V41_LORA_REL_PATH,
      QWEN4_PQ4A_TRISOUP_V42_LORA_REL_PATH,
      QWEN4_PQ4A_V37_LORA_REL_PATH,
      ZEALOT_ZERATUL_ACTIVE_V35_CARTRIDGES,
      ZEALOT_ZERATUL_CALIBRATED_V33_CARTRIDGES,
      ZEALOT_ZERATUL_CALIBRATED_V34C_CARTRIDGES
    } = await import(
      "@openagentsinc/agent/sidecars/catalog.ts"
    )
    const { resolveSharedQwen4Paths } = await import(
      "@openagentsinc/agent/sidecars/qwen4LocalPaths.ts"
    )
    const v37Path = path.join(
      tmpHome,
      ".openagents",
      "models",
      "qwen4-35b-a3b",
      QWEN4_PQ4A_V37_LORA_REL_PATH
    )
    fs.mkdirSync(path.dirname(v37Path), { recursive: true })
    fs.writeFileSync(v37Path, "V37_QKV_LOCKED_STUB", "utf8")
    const v35Path = path.join(
      tmpHome,
      ".openagents",
      "models",
      "qwen4-35b-a3b",
      "psionic-surgical-lora",
      "adapter_model.safetensors"
    )
    fs.mkdirSync(path.dirname(v35Path), { recursive: true })
    fs.writeFileSync(v35Path, "V35_STUB", "utf8")

    const qwenPathsFallback = resolveSharedQwen4Paths({ homeDir: tmpHome, env: {} })
    expect(qwenPathsFallback.pq4aLoraPresent).toBe(true)
    expect(qwenPathsFallback.pq4aLoraPath).toBe(v37Path)

    const soupPath = path.join(
      tmpHome,
      ".openagents",
      "models",
      "qwen4-35b-a3b",
      QWEN4_PQ4A_SOUP_V40_V41_LORA_REL_PATH
    )
    fs.mkdirSync(path.dirname(soupPath), { recursive: true })
    fs.writeFileSync(soupPath, "SOUP_V40_V41_STUB", "utf8")
    expect(resolveSharedQwen4Paths({ homeDir: tmpHome, env: {} }).pq4aLoraPath).toBe(soupPath)

    const trisoupPath = path.join(
      tmpHome,
      ".openagents",
      "models",
      "qwen4-35b-a3b",
      QWEN4_PQ4A_TRISOUP_V42_LORA_REL_PATH
    )
    fs.mkdirSync(path.dirname(trisoupPath), { recursive: true })
    fs.writeFileSync(trisoupPath, "TRISOUP_V42_STUB", "utf8")
    expect(resolveSharedQwen4Paths({ homeDir: tmpHome, env: {} }).pq4aLoraPath).toBe(trisoupPath)

    const pentasoupPath = path.join(
      tmpHome,
      ".openagents",
      "models",
      "qwen4-35b-a3b",
      QWEN4_PQ4A_PENTASOUP_V44_LORA_REL_PATH
    )
    fs.mkdirSync(path.dirname(pentasoupPath), { recursive: true })
    fs.writeFileSync(pentasoupPath, "PENTASOUP_V44_STUB", "utf8")

    const qwenPaths = resolveSharedQwen4Paths({ homeDir: tmpHome, env: {} })
    expect(qwenPaths.pq4aLoraPresent).toBe(true)
    expect(qwenPaths.pq4aLoraPath).toBe(pentasoupPath)
    expect(ZEALOT_ZERATUL_ACTIVE_V35_CARTRIDGES).toHaveLength(8)
    expect(ZEALOT_ZERATUL_ACTIVE_V35_CARTRIDGES[0]?.id).toBe("oa.zealot.route.v3.4c")
    expect(ZEALOT_ZERATUL_ACTIVE_V35_CARTRIDGES[2]?.id).toBe("oa.zealot.flag-sec.v3.4")
    expect(ZEALOT_ZERATUL_ACTIVE_V35_CARTRIDGES[4]?.id).toBe("oa.zealot.evidence.v3.1")
    expect(ZEALOT_ZERATUL_CALIBRATED_V34C_CARTRIDGES).toHaveLength(8)
    expect(ZEALOT_ZERATUL_CALIBRATED_V34C_CARTRIDGES[0]?.id).toBe("oa.zealot.route.v3.4c")
    expect(ZEALOT_ZERATUL_CALIBRATED_V34C_CARTRIDGES[1]?.id).toBe("oa.zealot.verify.v3.4")
    expect(ZEALOT_ZERATUL_CALIBRATED_V33_CARTRIDGES).toHaveLength(8)
    expect(ZEALOT_ZERATUL_CALIBRATED_V33_CARTRIDGES[0]?.id).toBe("oa.zealot.route.v3.2")
    expect(ZEALOT_ZERATUL_CALIBRATED_V33_CARTRIDGES[1]?.id).toBe("oa.zealot.verify.v3.2")
    expect(ZEALOT_ZERATUL_CALIBRATED_V33_CARTRIDGES[2]?.id).toBe("oa.zealot.flag-sec.v3.3")
    expect(ZEALOT_ZERATUL_CALIBRATED_V33_CARTRIDGES[3]?.id).toBe("oa.zealot.flag-bug.v3.3")

    // Verify oa-containers runContainerEdit supports Hashline `edits: [{ startAnchor, endAnchor, op, content }]`
    const { runContainerEdit } = await import(
      "../plugins/first-party/oa-containers/src/workspaceRouter.ts"
    )
    const { formatHashline } = await import("@openagentsinc/agent/tools/workspace/hashline.ts")
    const originalTex = ["line one", "curious riotous line", "line three"].join("\n")
    const line2Anchor = formatHashline(2, "curious riotous line").split("|")[0]!.trim()
    let writtenBytes = ""
    const editOut = await runContainerEdit(
      JSON.stringify({
        filePath: "/app/input.tex",
        edits: [
          {
            startAnchor: line2Anchor,
            endAnchor: line2Anchor,
            op: "replace",
            content: "odd rowdy line"
          }
        ]
      }),
      {
        containerName: "oa-tb-mock",
        dockerBin: "docker",
        dockerHost: null,
        containerWorkdir: "/app",
        hostMirrorDir: tmpHome,
        launcherDir: tmpHome
      },
      async (req) => {
        if (req.stdinBuffer) {
          writtenBytes = req.stdinBuffer.toString("utf8")
          return { exitCode: 0, stdout: Buffer.alloc(0), stderr: "", timedOut: false }
        }
        return { exitCode: 0, stdout: Buffer.from(originalTex, "utf8"), stderr: "", timedOut: false }
      }
    )
    expect(editOut.ok).toBe(true)
    expect(writtenBytes).toBe(["line one", "odd rowdy line", "line three"].join("\n"))
  })
})

function encodeOpenAiSse(payload: {
  readonly content?: string | undefined
  readonly toolCalls?: ReadonlyArray<{
    readonly index: number
    readonly id: string
    readonly name: string
    readonly arguments: string
  }> | undefined
  readonly finishReason: "stop" | "tool_calls"
}): string {
  const delta: Record<string, unknown> = { role: "assistant" }
  if (payload.content !== undefined) {
    delta["content"] = payload.content
  }
  if (payload.toolCalls && payload.toolCalls.length > 0) {
    delta["tool_calls"] = payload.toolCalls.map((tc) => ({
      index: tc.index,
      id: tc.id,
      type: "function",
      function: { name: tc.name, arguments: tc.arguments }
    }))
  }
  const chunk1 = JSON.stringify({
    id: "chatcmpl-zeratul-test",
    object: "chat.completion.chunk",
    model: "local/pq4a",
    choices: [{ index: 0, delta, finish_reason: null }]
  })
  const chunk2 = JSON.stringify({
    id: "chatcmpl-zeratul-test",
    object: "chat.completion.chunk",
    model: "local/pq4a",
    choices: [{ index: 0, delta: {}, finish_reason: payload.finishReason }],
    usage: { prompt_tokens: 420, completion_tokens: 28, total_tokens: 448 }
  })
  return `data: ${chunk1}\n\ndata: ${chunk2}\n\ndata: [DONE]\n\n`
}

describe("Zeratul v0 — Deliverable 3: Crafted Turn Execution, Flag-Sec, MetaAttn, Verify Guard, Darklit Status, & Telemetry", () => {
  it("executes multi-round crafted turns (< 4K tokens), audits Flag-Sec diffs, rejects masked || true verification before accepting real pass, and writes zeratul.trace.v1", async () => {
    const cwd = makeTempDir("oa-zeratul-turn-cwd-")
    const homeDir = makeTempDir("oa-zeratul-turn-home-")
    fs.mkdirSync(path.join(cwd, "src"), { recursive: true })
    fs.writeFileSync(
      path.join(cwd, "src", "runner.ts"),
      [
        "export function runTask(name: string): string {",
        "  return `broken:${name}`",
        "}"
      ].join("\n"),
      "utf8"
    )

    const observedRequests: Array<{
      readonly model: string
      readonly messageCount: number
      readonly userContent: string
      readonly toolNames: ReadonlyArray<string>
    }> = []
    const zealotEndpointsCalled: Array<string> = []

    let pq4aRound = 0
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url.includes(":8094/v1/zealot/cartridge")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { readonly cartridge_id?: string }
        const cid = body.cartridge_id ?? "unknown"
        zealotEndpointsCalled.push(cid)
        if (cid === "oa.zealot.route.v2") {
          return new Response(
            JSON.stringify({ ok: true, cartridge_id: cid, label: "THINK_LOCAL", confidence: 0.91, latency_ms: 1.1 }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (cid === "oa.zealot.evidence.v2") {
          return new Response(
            JSON.stringify({
              ok: true,
              cartridge_id: cid,
              latency_ms: 1.4,
              scores: [{ id: "src/runner.ts", score: 0.96 }]
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (cid === "oa.zealot.flag-sec.v2") {
          return new Response(
            JSON.stringify({ ok: true, cartridge_id: cid, label: "CLEAN", confidence: 0.9, latency_ms: 0.9 }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (cid === "oa.zealot.meta-attn.v2") {
          return new Response(
            JSON.stringify({
              ok: true,
              cartridge_id: cid,
              latency_ms: 1.2,
              lines: [{ line: 2, label: "KEEP_ERROR", confidence: 0.95 }]
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response(
          JSON.stringify({ ok: true, cartridge_id: cid, label: "ACCEPT", confidence: 0.94, latency_ms: 0.8 }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url.includes(":8094/health") || url.includes(":8094/props")) {
        return new Response(
          JSON.stringify({ ok: true, status: "ok", model_id: "zealot-gate-96m-q8-v1", decision: true }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }

      if (url === "http://127.0.0.1:8093/v1/chat/completions") {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly model: string
          readonly messages: ReadonlyArray<{ readonly role: string; readonly content: string }>
          readonly tools?: ReadonlyArray<{ readonly function?: { readonly name?: string } }>
        }
        observedRequests.push({
          model: body.model,
          messageCount: body.messages.length,
          userContent: body.messages[body.messages.length - 1]?.content ?? "",
          toolNames: (body.tools ?? []).map((t) => t.function?.name ?? "")
        })

        pq4aRound += 1
        if (pq4aRound === 1) {
          // Round 1: read src/runner.ts first (populating FileStateCache + Zeratul recall()), then write risky shell exec
          const sse = encodeOpenAiSse({
            toolCalls: [
              {
                index: 0,
                id: "call_r1_read",
                name: "read",
                arguments: JSON.stringify({ filePath: "src/runner.ts" })
              }
            ],
            finishReason: "tool_calls"
          })
          return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } })
        }

        if (pq4aRound === 2) {
          // Round 2: write an edit containing a risky shell exec (`Flag-Sec` deterministic + cartridge check)
          const sse = encodeOpenAiSse({
            toolCalls: [
              {
                index: 0,
                id: "call_r2",
                name: "write",
                arguments: JSON.stringify({
                  filePath: "src/runner.ts",
                  content: [
                    'import { execSync } from "node:child_process"',
                    "export function runTask(name: string): string {",
                    "  execSync(`echo ${name}`)",
                    "  return `ok:${name}`",
                    "}"
                  ].join("\n")
                })
              }
            ],
            finishReason: "tool_calls"
          })
          return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } })
        }

        if (pq4aRound === 3) {
          // Round 3: model sees Flag-Sec warning in crafted WorkingMemory, fixes code, and tries masked check `|| true`
          const sse = encodeOpenAiSse({
            toolCalls: [
              {
                index: 0,
                id: "call_r3_write",
                name: "write",
                arguments: JSON.stringify({
                  filePath: "src/runner.ts",
                  content: [
                    "export function runTask(name: string): string {",
                    "  return `ok:${name}`",
                    "}"
                  ].join("\n")
                })
              },
              {
                index: 1,
                id: "call_r3_bash",
                name: "bash",
                arguments: JSON.stringify({
                  command: "node -e 'process.exit(1)' || true"
                })
              }
            ],
            finishReason: "tool_calls"
          })
          return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } })
        }

        if (pq4aRound === 4) {
          // Round 4: model prematurely tries to stop despite masked `|| true` verification!
          const sse = encodeOpenAiSse({
            content: "Done! Everything passes.",
            finishReason: "stop"
          })
          return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } })
        }

        if (pq4aRound === 5) {
          // Round 5: Verify guard rejected Round 4! Model now runs real unmasked verification
          const sse = encodeOpenAiSse({
            toolCalls: [
              {
                index: 0,
                id: "call_r5_bash",
                name: "bash",
                arguments: JSON.stringify({
                  command:
                    "node --input-type=module -e \"import assert from 'node:assert'; assert.strictEqual(1+1, 2); console.log('PASS vitest check')\""
                })
              }
            ],
            finishReason: "tool_calls"
          })
          return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } })
        }

        const finalSse = encodeOpenAiSse({
          content: "Fixed `src/runner.ts` safely and verified clean pass.",
          finishReason: "stop"
        })
        return new Response(finalSse, { status: 200, headers: { "content-type": "text/event-stream" } })
      }

      return new Response("not found", { status: 404 })
    }

    const endpoint: ChatEndpoint = {
      provider: "psionic-local",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: PSIONIC_ZERATUL_MODEL_ID,
      executionStrategy: "zeratul-crafted"
    }
    const transcript = createSessionTranscript({
      sessionId: "sess_zeratul_it_1",
      cwd,
      endpoint,
      sessionsDir: homeDir
    })
    const session = new ChatSession(
      endpoint,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      cwd,
      transcript,
      {
        homeDir,
        bare: true,
        permissionMode: "bypassPermissions"
      }
    )

    try {
      const events = await Effect.runPromise(
        Stream.runCollect(
          session.streamTurn(
            "Fix `src/runner.ts` so `runTask` returns `ok:<name>` safely and run vitest check.",
            { fetchImpl: mockFetch }
          )
        )
      )
      expect(Array.from(events).some((e) => e._tag === "Done")).toBe(true)

      // Wire model normalized to `local/pq4a` for psionic-qwen4-serve; every round has fresh [system, user]
      expect(observedRequests.length).toBe(6)
      for (const req of observedRequests) {
        expect(req.model).toBe("local/pq4a")
        expect(req.messageCount).toBe(2)
      }

      // Round 3 prompt surfaced Flag-Sec `shell-injection-exec` warning!
      expect(observedRequests[2]!.userContent).toContain("FLAG-SEC")
      expect(observedRequests[2]!.userContent).toContain("shell-injection-exec")

      // Round 5 prompt surfaced Verify rejection for masked `|| true`!
      expect(observedRequests[4]!.userContent).toContain("VERIFY REQUIRED")
      expect(observedRequests[4]!.userContent).toContain("|| true")

      // Zealot cartridges fired across Evidence, Route, Flag-Sec, and Verify
      expect(zealotEndpointsCalled).toContain("oa.zealot.evidence.v3.7")
      expect(zealotEndpointsCalled).toContain("oa.zealot.route.v2")
      expect(zealotEndpointsCalled).toContain("oa.zealot.flag-sec.v2")
      expect(zealotEndpointsCalled).toContain("oa.zealot.verify.v2")

      // Telemetry frame emitted in memory and persisted to JSONL transcript
      const frame = getLatestSessionZeratulTelemetry(session.getSessionId())
      expect(frame).toBeDefined()
      expect(frame?.schema).toBe(ZERATUL_TRACE_SCHEMA_ID)
      expect(frame?.stackPin.schema).toBe(ZERATUL_STACK_PIN_SCHEMA_ID)
      expect(frame?.craftedContextTokens).toBeLessThanOrEqual(HARD_CEILING_CRAFTED_CONTEXT_TOKENS)
      expect(frame?.flagSecFindings).toBeGreaterThanOrEqual(1)
      expect(frame?.verifyRejects).toBeGreaterThanOrEqual(1)
      expect(frame?.outcome).toBe("passed")

      expect(transcript).toBeDefined()
      const rawJsonl = fs.readFileSync(transcript!.filePath, "utf8")
      const jsonlLines = rawJsonl
        .trim()
        .split(/\r?\n/)
        .map((line) => JSON.parse(line) as { readonly type?: string; readonly frame?: { readonly schema?: string } })
      const traceEntry = jsonlLines.find((e) => e.type === "zeratul_trace")
      expect(traceEntry).toBeDefined()
      expect(traceEntry?.frame?.schema).toBe(ZERATUL_TRACE_SCHEMA_ID)

      // Darklit v2 status badge discipline (< 2 mid-dots per string, 0 ALL-CAPS chrome labels)
      const badge = formatZeratulStatusSummary({
        s1LatencyMs: 1.24,
        craftedContextTokens: 2_140,
        fallback: false
      })
      expect(badge).toBe("S1 1.2ms, 2.1K ctx")
      expect((badge.match(/·/g) ?? []).length).toBeLessThan(2)
      expect(formatModelDisplayName(endpoint)).toBe("Zeratul")
      const footerLeft = formatFooterLeft({
        endpoint,
        mode: "local",
        zeratulBadge: badge
      })
      expect(footerLeft).toContain("Zeratul")
      expect(footerLeft).toContain("S1 1.2ms, 2.1K ctx")
    } finally {
      clearSessionZeratulMemory(session.getSessionId())
    }
  })

  it("normalizes single-line bash heredocs (`python3 - <<'EOF' ... EOF`) without touching valid multi-line heredocs or `<<<` here-strings", async () => {
    const { normalizeSingleLineBashHeredoc, isLikelyReadOnlyContainerBash } = await import(
      "../plugins/first-party/oa-containers/src/paginationAndSpill.ts"
    )
    const { runContainerBash } = await import(
      "../plugins/first-party/oa-containers/src/workspaceRouter.ts"
    )

    const singleLine =
      "cd /app && python3 - <<'EOF' import sqlite3; print(1 + 1) EOF && ls -la"
    const fixed = normalizeSingleLineBashHeredoc(singleLine)
    expect(fixed.normalized).toBe(true)
    expect(fixed.command).toBe(
      "cd /app && python3 - <<'EOF' && ls -la\nimport sqlite3; print(1 + 1)\nEOF"
    )

    const catRedir = "cat <<'EOF' > /etc/app.conf listen 8080; EOF"
    const fixedCat = normalizeSingleLineBashHeredoc(catRedir)
    expect(fixedCat.normalized).toBe(true)
    expect(fixedCat.command).toBe("cat <<'EOF' > /etc/app.conf\nlisten 8080;\nEOF")
    expect(isLikelyReadOnlyContainerBash(catRedir)).toBe(false)

    const validMultiline = "python3 - <<'EOF'\nimport os\nprint(os.getcwd())\nEOF"
    expect(normalizeSingleLineBashHeredoc(validMultiline)).toEqual({
      command: validMultiline,
      normalized: false
    })

    const hereString = "python3 - <<< 'print(42)'"
    expect(normalizeSingleLineBashHeredoc(hereString)).toEqual({
      command: hereString,
      normalized: false
    })

    let executedCmd = ""
    const tmpDir = makeTempDir("oa-heredoc-test-")
    const bashOut = await runContainerBash(
      JSON.stringify({
        command: "python3 - <<'EOF' import sqlite3 data = 1 EOF"
      }),
      {
        containerName: "oa-tb-mock",
        dockerBin: "docker",
        dockerHost: null,
        containerWorkdir: "/app",
        hostMirrorDir: tmpDir,
        launcherDir: tmpDir
      },
      async (req) => {
        executedCmd = req.args[req.args.length - 1] ?? ""
        return {
          exitCode: 1,
          stdout: Buffer.from("", "utf8"),
          stderr: "  File \"<stdin>\", line 1\n    import sqlite3 data = 1\nSyntaxError: invalid syntax\n",
          timedOut: false,
          aborted: false
        }
      }
    )
    expect(executedCmd).toBe("python3 - <<'EOF'\nimport sqlite3 data = 1\nEOF")
    expect(bashOut.ok).toBe(false)
    expect(bashOut.content).toContain("write({ path: \"/tmp/solve.py\"")
  })

  it("keeps Dragoon-Compact v6.2 quarantined when Zealot-Verify retention < 0.95 and prefers v5.1-clean & v4 by default on disk", async () => {
    const {
      DRAGOON_APPLY_300M_V4_DIR,
      DRAGOON_APPLY_300M_V4_FILE,
      DRAGOON_APPLY_300M_V43_DIR,
      DRAGOON_APPLY_300M_V43_FILE,
      DRAGOON_COMPACT_300M_V51_DIR,
      DRAGOON_COMPACT_300M_V51_FILE,
      DRAGOON_COMPACT_300M_V62_DIR,
      DRAGOON_COMPACT_300M_V62_FILE,
      inspectDragoonStackOnDisk
    } = await import("@openagentsinc/agent/sidecars/dragoonStack.ts")
    const { DEFAULT_MODULAR_ZEALOT_STACK_PIN } = await import(
      "../src/systemone/manifest.ts"
    )
    const {
      buildStackQuarantineInputFromPin,
      evaluateStackQuarantineGate
    } = await import("../src/systemone/stackQuarantineGate.ts")

    const homeDir = makeTempDir("oa-dragoon-quarantine-disk-")
    const modelsRoot = path.join(homeDir, ".openagents", "models")
    for (const [dirName, fileName] of [
      [DRAGOON_COMPACT_300M_V51_DIR, DRAGOON_COMPACT_300M_V51_FILE],
      [DRAGOON_COMPACT_300M_V62_DIR, DRAGOON_COMPACT_300M_V62_FILE],
      [DRAGOON_APPLY_300M_V4_DIR, DRAGOON_APPLY_300M_V4_FILE],
      [DRAGOON_APPLY_300M_V43_DIR, DRAGOON_APPLY_300M_V43_FILE]
    ] as const) {
      const dir = path.join(modelsRoot, dirName)
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, fileName), Buffer.alloc(1_024, 7))
    }

    const defaultDisk = inspectDragoonStackOnDisk({ homeDir, env: {} })
    expect(defaultDisk.compactModelPath).toContain(DRAGOON_COMPACT_300M_V51_FILE)
    expect(defaultDisk.applyModelPath).toContain(DRAGOON_APPLY_300M_V4_FILE)

    const experimentalDisk = inspectDragoonStackOnDisk({
      homeDir,
      env: {
        OA_DRAGOON_ENABLE_EXPERIMENTAL_V62: "1",
        OA_DRAGOON_ENABLE_EXPERIMENTAL_V43: "1"
      }
    })
    expect(experimentalDisk.compactModelPath).toContain(DRAGOON_COMPACT_300M_V62_FILE)
    expect(experimentalDisk.applyModelPath).toContain(DRAGOON_APPLY_300M_V43_FILE)

    const pinWithV62 = {
      ...DEFAULT_MODULAR_ZEALOT_STACK_PIN,
      cartridges: [
        ...DEFAULT_MODULAR_ZEALOT_STACK_PIN.cartridges,
        {
          id: "dragoon-compact-300m-v6.2-2048ctx",
          kind: "zct1_head" as const,
          sha256: "86590e12e8c13db4d9be03fd7fa520997e85638c1d1b8478ed68cc462e241157",
          priority: 90
        }
      ]
    }
    const gateEval = evaluateStackQuarantineGate(buildStackQuarantineInputFromPin(pinWithV62))
    expect(gateEval.unmodifiedStackAdmitted).toBe(false)
    expect(gateEval.stageC.quarantinedCartridgeIds).toContain("dragoon-compact-300m-v6.2-2048ctx")
    const v62Entry = gateEval.stageC.entries.find(
      (e) => e.cartridgeId === "dragoon-compact-300m-v6.2-2048ctx"
    )
    expect(v62Entry?.quarantined).toBe(true)
    expect(v62Entry?.quarantineReasons).toContain("zealot_verify_retention_below_0_95")
    // Clean v3.5 cartridges survive automatic quarantine stripping
    expect(gateEval.status).toBe("admitted_after_quarantine_strip")
    expect(gateEval.admitted).toBe(true)
  })
})
