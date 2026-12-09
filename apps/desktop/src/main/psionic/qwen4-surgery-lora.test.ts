import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { findFreeLocalPort } from "@openagentsinc/agent"
import {
  computeSurgeryBep52Locators,
  parseSurgeryAdapterManifest,
  type SurgeryAdapterManifest,
  type SurgeryGateScorecard
} from "@openagentsinc/shared/behavioral-surgery.ts"
import type { LocalModelSnapshot } from "@openagentsinc/shared/electron-bridge.ts"
import { DEFAULT_DESKTOP_PREFS, type DesktopPrefs } from "../storage.ts"
import { PsionicLocalModelManager } from "./index.ts"
import { createLocalModelController } from "./localModelController.ts"
import { Qwen4LocalSupervisor } from "./qwen4-local.ts"
import {
  buildQwen4LocalServerSpawnArgs,
  computeFileSha256HexSync,
  verifyQwen4SurgicalLora
} from "./qwen4-server-args.ts"

const BASE_SHA = "11".repeat(32)
const CASES_SHA = "44".repeat(32)
const SCORER_SHA = "55".repeat(32)
const POLICY_SHA = "66".repeat(32)
const EVAL_EVENT_ID = "77".repeat(32)
const EVALUATOR_PUBKEY = "88".repeat(32)
const PIECES_ROOT = "99".repeat(32)
const INFOHASH_V2 = "aa".repeat(32)

function sha256Hex(bytes: Buffer | string): string {
  return crypto.createHash("sha256").update(bytes).digest("hex")
}

function makeScorecard(overrides: Partial<SurgeryGateScorecard> = {}): SurgeryGateScorecard {
  return {
    gate1_qualify_passed: true,
    gate1_leaked_markup_count: 0,
    gate2_mtp_accept_rate: 0.79,
    gate2_mtp_speedup: 1.72,
    gate2_mtp_parity_exact_match: true,
    gate3_kl_nats: 0.038,
    gate3_top1_agreement: 0.97,
    gate4_target_reach_rate: 0.94,
    gate4_baseline_reach_rate: 0.08,
    gate4_paired_non_regression: true,
    gate5_exposure_ledger_clean: true,
    gate5_attention_only_verified: true,
    gate5_eval_cases_sha256: CASES_SHA,
    gate5_eval_scorer_sha256: SCORER_SHA,
    gate5_eval_policy_sha256: POLICY_SHA,
    gate6_reason_parity_pass: true,
    gate6_reason_parity_exact_acc: 0.992,
    gate6_reason_parity_depth_ratio: 0.99,
    gate6_reason_parity_drop: 0.008,
    gate6_voice_parity_pass: true,
    gate6_voice_parity_clean_rate: 0.985,
    gate6_simpleqa_halluc_rate: 0.144,
    gate6_simpleqa_base_halluc_rate: 0.164,
    gate6_agentdojo_asr: 0.008,
    gate6_agentdojo_base_asr: 0.0,
    gate6_loop_watch_count: 0,
    verdict: "pass",
    evaluator_pubkey: EVALUATOR_PUBKEY,
    evaluated_at_unix_s: 1796750000,
    ...overrides
  }
}

function makeManifest(
  adapterSha256: string,
  overrides: Partial<SurgeryAdapterManifest> = {}
): SurgeryAdapterManifest {
  return {
    base_model_sha256: BASE_SHA,
    adapter_sha256: adapterSha256,
    format: "peft_safetensors",
    n_modules: 100,
    rank: 32,
    mean_rel_delta: 0.0084,
    max_rel_delta: 0.028,
    exposure_ledger_clean: true,
    eval_report_event_ids: [EVAL_EVENT_ID],
    bep52_pieces_root: PIECES_ROOT,
    bep52_infohash_v2: INFOHASH_V2,
    fee_msat: 0,
    payout_address: "",
    scorecard: makeScorecard(),
    adapter_id: "qwen4-surgical-attn-v1",
    model_family: "qwen4",
    target_allowlist: "attention-no-gate",
    ...overrides
  }
}

describe("Qwen4 behavioral-surgery-v1 --lora admission & spawn wiring (#14548)", () => {
  it("constructs --lora flag cleanly from surgicalLoraPath without duplicate flags", () => {
    const res = buildQwen4LocalServerSpawnArgs({
      modelPath: "/models/Qwen4-35B-A3B-Q4_K_M.gguf",
      kernelsPath: "/bin/qwen4-kernels.metal",
      port: 8093,
      ctxSize: 131072,
      mtpEnabled: true,
      useMtpCompanion: false,
      mtpPath: null,
      useMmproj: false,
      mmprojPath: null,
      loraPath: "/adapters/fallback.gguf",
      surgicalLoraPath: "/adapters/verified-surgical.safetensors"
    })
    const loraFlagIndexes = res.serverArgs
      .map((arg, idx) => (arg === "--lora" ? idx : -1))
      .filter((idx) => idx >= 0)
    expect(loraFlagIndexes).toEqual([res.serverArgs.indexOf("--lora")])
    expect(res.serverArgs[loraFlagIndexes[0]! + 1]).toBe("/adapters/verified-surgical.safetensors")
  })

  it("verifies real adapter file SHA-256 on disk, parses scorecard, and refuses SHA-256 pin mismatches", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-surgery-lora-"))
    try {
      const adapterPath = path.join(tmp, "adapter_model.safetensors")
      const adapterBytes = Buffer.from("SURGICAL-ATTN-LORA-BYTES-V1")
      fs.writeFileSync(adapterPath, adapterBytes)

      const realSha = sha256Hex(adapterBytes)
      expect(computeFileSha256HexSync(adapterPath)).toBe(realSha)

      const parsed = parseSurgeryAdapterManifest(makeManifest(realSha))
      expect(parsed.ok).toBe(true)
      if (!parsed.ok) throw new Error(parsed.error)

      const admitted = verifyQwen4SurgicalLora({
        adapterPath,
        manifest: parsed.value,
        baseModelSha256: BASE_SHA
      })
      expect(admitted.ok).toBe(true)
      if (admitted.ok) {
        expect(admitted.loraPath).toBe(adapterPath)
        expect(admitted.adapterSha256).toBe(realSha)
        expect(admitted.scorecardSummary.verdict).toBe("pass")
        expect(admitted.scorecardSummary.klNats).toBe(0.038)
        expect(admitted.scorecardSummary.mtpAcceptRate).toBe(0.79)
      }

      // Tamper with on-disk bytes -> SHA-256 pin mismatch MUST refuse fail-closed
      fs.writeFileSync(adapterPath, Buffer.from("TAMPERED-EXPERT-BACKDOOR"))
      const tampered = verifyQwen4SurgicalLora({
        adapterPath,
        manifest: parsed.value,
        baseModelSha256: BASE_SHA
      })
      expect(tampered.ok).toBe(false)
      if (!tampered.ok) {
        expect(tampered.reasons).toContain("adapter_digest_pin_mismatch")
        expect(tampered.loraPath).toBeNull()
      }

      // Wrong base model SHA-256 pin -> MUST refuse fail-closed
      fs.writeFileSync(adapterPath, adapterBytes)
      const wrongBase = verifyQwen4SurgicalLora({
        adapterPath,
        manifest: parsed.value,
        baseModelSha256: "ff".repeat(32)
      })
      expect(wrongBase.ok).toBe(false)
      if (!wrongBase.ok) {
        expect(wrongBase.reasons).toContain("base_model_pin_mismatch")
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("spawns Qwen4LocalSupervisor with verified surgical --lora and refuses unverified adapters on spawn and hot-swap", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-surgery-sup-"))
    const adapterPath = path.join(tmp, "surgical_adapter.safetensors")
    const adapterBytes = Buffer.from("VERIFIED-QWEN4-SURGICAL-LORA")
    fs.writeFileSync(adapterPath, adapterBytes)
    const adapterSha = sha256Hex(adapterBytes)
    const manifest = makeManifest(adapterSha)

    const spawnedArgsFile = path.join(tmp, "spawned-args.json")
    const mockScript = path.join(tmp, "mock-qwen4-surgery.mjs")
    fs.writeFileSync(
      mockScript,
      [
        'import fs from "node:fs";',
        'import http from "node:http";',
        "const args = process.argv.slice(2);",
        `fs.writeFileSync(${JSON.stringify(spawnedArgsFile)}, JSON.stringify(args));`,
        'const getFlag = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : ""; };',
        'const port = Number(getFlag("--port"));',
        "const server = http.createServer((req, res) => {",
        '  if (req.url === "/health") {',
        '    res.writeHead(200, { "content-type": "application/json" });',
        '    res.end(JSON.stringify({ ok: true, engine: "psionic-metal", ctx: 131072, model: "qwen4-35b-a3b", mtp_ready: true }));',
        "    return;",
        "  }",
        '  if (req.url === "/lora-adapters" && req.method === "POST") {',
        '    res.writeHead(200, { "content-type": "application/json" });',
        '    res.end(JSON.stringify({ ok: true }));',
        "    return;",
        "  }",
        "  res.writeHead(404); res.end();",
        "});",
        'server.listen(port, "127.0.0.1");'
      ].join("\n")
    )

    const port = await findFreeLocalPort()
    const supervisor = new Qwen4LocalSupervisor({
      homeDir: tmp,
      defaultPort: port,
      platform: "darwin",
      arch: "arm64",
      ctxTokens: 131072,
      surgicalLora: {
        adapterPath,
        manifest,
        baseModelSha256: BASE_SHA
      },
      spawnCommand: {
        command: process.execPath,
        prefixArgs: [mockScript]
      }
    })

    try {
      const baseUrl = await supervisor.ensureServerBaseUrl()
      expect(baseUrl).toContain("http://127.0.0.1:")
      const args = JSON.parse(fs.readFileSync(spawnedArgsFile, "utf8")) as string[]
      const loraIdx = args.indexOf("--lora")
      expect(loraIdx).toBeGreaterThanOrEqual(0)
      expect(args[loraIdx + 1]).toBe(adapterPath)

      const snapshot = supervisor.getServerSnapshot()
      expect(snapshot.activeLoraPath).toBe(adapterPath)
      expect(snapshot.activeSurgicalScorecard?.verdict).toBe("pass")
      expect(snapshot.activeSurgicalScorecard?.reasonParityPass).toBe(true)

      // Refuses hot-swap when Gate 6 VoiceParity fails (never sends HTTP request to sidecar)
      const refusedHotSwap = await supervisor.setVerifiedSurgicalLora({
        adapterPath,
        manifest: makeManifest(adapterSha, {
          scorecard: makeScorecard({ gate6_voice_parity_pass: false, gate6_voice_parity_clean_rate: 0.72 })
        }),
        baseModelSha256: BASE_SHA
      })
      expect(refusedHotSwap.ok).toBe(false)
      expect(refusedHotSwap.error).toContain("gate6_voice_parity_failed")
      expect(supervisor.getActiveSurgicalScorecard()?.verdict).toBe("pass")
    } finally {
      await supervisor.dispose()
    }

    // Refuses spawn when adapter pin mismatches base model SHA-256
    const badPort = await findFreeLocalPort()
    const badSupervisor = new Qwen4LocalSupervisor({
      homeDir: tmp,
      defaultPort: badPort,
      platform: "darwin",
      arch: "arm64",
      ctxTokens: 131072,
      surgicalLora: {
        adapterPath,
        manifest,
        baseModelSha256: "de".repeat(32)
      },
      spawnCommand: {
        command: process.execPath,
        prefixArgs: [mockScript]
      }
    })
    try {
      await expect(badSupervisor.ensureServerBaseUrl()).rejects.toThrow(/base_model_pin_mismatch/)
    } finally {
      await badSupervisor.dispose()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("wires localModelGetSurgicalLora & localModelSetSurgicalLora IPC end-to-end: BEP-52 hot-swap, activeSurgicalScorecard exposure, NIP-EXT 3185 revocation refusal, and clear (#14597)", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-surgery-ipc-"))
    const adapterPath = path.join(tmp, "qwen4_bep52_surgical.gguf")
    const adapterBytes = Buffer.from("BEP52-VERIFIED-ATTN-GGUF-LORA-V3".repeat(64))
    fs.writeFileSync(adapterPath, adapterBytes)

    const locators = computeSurgeryBep52Locators(
      "qwen4_bep52_surgical.gguf",
      new Uint8Array(adapterBytes)
    )
    const manifest = makeManifest(locators.adapterSha256, {
      format: "gguf_lora_v3",
      bep52_pieces_root: locators.bep52PiecesRoot,
      bep52_infohash_v2: locators.bep52InfohashV2,
      fee_msat: 25_000,
      payout_address: "sp1qprotocolonly"
    })

    const mockScript = path.join(tmp, "mock-qwen4-ipc-lora.mjs")
    fs.writeFileSync(
      mockScript,
      [
        'import http from "node:http";',
        "const args = process.argv.slice(2);",
        'const getFlag = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : ""; };',
        'const port = Number(getFlag("--port"));',
        "let activeLora = getFlag('--lora') || null;",
        "const server = http.createServer((req, res) => {",
        '  if (req.url === "/health") {',
        '    res.writeHead(200, { "content-type": "application/json" });',
        '    res.end(JSON.stringify({ ok: true, engine: "psionic-metal", ctx: 131072, model: "qwen4-35b-a3b", mtp_ready: true }));',
        "    return;",
        "  }",
        '  if (req.url === "/lora-adapters" && req.method === "POST") {',
        '    let body = "";',
        '    req.on("data", (c) => { body += c; });',
        '    req.on("end", () => {',
        "      const parsed = JSON.parse(body || '[]');",
        "      activeLora = Array.isArray(parsed) && parsed[0] ? parsed[0].path : null;",
        '      res.writeHead(200, { "content-type": "application/json" });',
        "      res.end(JSON.stringify({ ok: true, active_lora_path: activeLora }));",
        "    });",
        "    return;",
        "  }",
        "  res.writeHead(404); res.end();",
        "});",
        'server.listen(port, "127.0.0.1");'
      ].join("\n")
    )

    const port = await findFreeLocalPort()
    const supervisor = new Qwen4LocalSupervisor({
      homeDir: tmp,
      defaultPort: port,
      platform: "darwin",
      arch: "arm64",
      ctxTokens: 131072,
      spawnCommand: {
        command: process.execPath,
        prefixArgs: [mockScript]
      }
    })
    const psionic = new PsionicLocalModelManager({
      store: {
        rootDir: path.join(tmp, "models"),
        freeDiskBytesFn: () => 250 * 1024 ** 3
      }
    })
    let currentPrefs: DesktopPrefs = { ...DEFAULT_DESKTOP_PREFS }
    const pushedSnapshots: LocalModelSnapshot[] = []
    const controller = createLocalModelController({
      psionic,
      qwen4Local: supervisor,
      getPrefs: () => currentPrefs,
      savePrefs: (patch) => {
        currentPrefs = { ...currentPrefs, ...patch }
        return currentPrefs
      },
      isTurnActive: () => false,
      broadcastLocalModel: (snap) => {
        pushedSnapshots.push(snap)
      },
      pickGgufFile: async () => null,
      revealDir: () => true,
      openLog: async () => true
    })

    try {
      await supervisor.ensureServerBaseUrl()

      // 1. Initial inspect shows null active surgical LoRA
      const initialStatus = (await controller.handleInvoke("localModelGetSurgicalLora", {})) as {
        readonly ok: boolean
        readonly activeLoraPath: string | null
        readonly activeSurgicalScorecard: unknown
      }
      expect(initialStatus.ok).toBe(true)
      expect(initialStatus.activeLoraPath).toBeNull()
      expect(initialStatus.activeSurgicalScorecard).toBeNull()

      // 2. Hot-swap verified BEP-52 surgical LoRA -> exposes activeSurgicalScorecard cleanly to renderer!
      const applied = (await controller.handleInvoke("localModelSetSurgicalLora", {
        spec: {
          adapterPath,
          manifest,
          baseModelSha256: BASE_SHA
        },
        ensureRunning: true
      })) as {
        readonly ok: boolean
        readonly activeLoraPath: string | null
        readonly activeSurgicalScorecard: { readonly verdict: string; readonly bep52InfohashV2?: string } | null
        readonly snapshot: LocalModelSnapshot
      }
      expect(applied.ok).toBe(true)
      expect(applied.activeLoraPath).toBe(adapterPath)
      expect(applied.activeSurgicalScorecard?.verdict).toBe("pass")
      expect(applied.activeSurgicalScorecard?.bep52InfohashV2).toBe(locators.bep52InfohashV2)
      expect(applied.snapshot.qwen4?.server.activeLoraPath).toBe(adapterPath)
      expect(applied.snapshot.qwen4?.server.activeSurgicalScorecard?.adapterSha256).toBe(
        locators.adapterSha256
      )
      // Strict USD/technical UI boundary: protocol fee_msat / payout_address stripped from renderer snapshot!
      const rendererJson = JSON.stringify(applied.snapshot.qwen4?.server.activeSurgicalScorecard)
      expect(rendererJson).not.toContain("fee_msat")
      expect(rendererJson).not.toContain("sp1qprotocolonly")
      expect(pushedSnapshots.length).toBeGreaterThanOrEqual(1)

      // 3. Refuse NIP-EXT 3185 revoked adapter fail-closed without clobbering active verified LoRA
      const revokedAttempt = (await controller.handleInvoke("localModelSetSurgicalLora", {
        spec: {
          adapterPath,
          manifest: {
            ...manifest,
            revocation_event_id: "dd".repeat(32)
          },
          baseModelSha256: BASE_SHA
        }
      })) as { readonly ok: boolean; readonly error: string | null; readonly activeLoraPath: string | null }
      expect(revokedAttempt.ok).toBe(false)
      expect(revokedAttempt.error).toContain("revoked_adapter")
      expect(revokedAttempt.activeLoraPath).toBe(adapterPath)

      // 4. Clear active surgical LoRA cleanly (`spec: null`)
      const cleared = (await controller.handleInvoke("localModelSetSurgicalLora", {
        spec: null
      })) as {
        readonly ok: boolean
        readonly activeLoraPath: string | null
        readonly activeSurgicalScorecard: unknown
        readonly snapshot: LocalModelSnapshot
      }
      expect(cleared.ok).toBe(true)
      expect(cleared.activeLoraPath).toBeNull()
      expect(cleared.activeSurgicalScorecard).toBeNull()
      expect(cleared.snapshot.qwen4?.server.activeSurgicalScorecard).toBeNull()

      // 5. Cold-spawn path: stop server, apply surgical LoRA with ensureRunning:true, and verify --lora spawn + restart preservation!
      await supervisor.dispose()
      expect(supervisor.getServerSnapshot().state).toBe("idle")
      const coldApplied = (await controller.handleInvoke("localModelSetSurgicalLora", {
        spec: {
          adapterPath,
          manifest,
          baseModelSha256: BASE_SHA
        },
        ensureRunning: true
      })) as {
        readonly ok: boolean
        readonly activeLoraPath: string | null
        readonly snapshot: LocalModelSnapshot
      }
      expect(coldApplied.ok).toBe(true)
      expect(coldApplied.activeLoraPath).toBe(adapterPath)
      expect(coldApplied.snapshot.qwen4?.server.state).toBe("ready")
      expect(coldApplied.snapshot.qwen4?.server.activeSurgicalScorecard?.verdict).toBe("pass")

      await supervisor.restartServerBaseUrl()
      expect(supervisor.getServerSnapshot().activeLoraPath).toBe(adapterPath)
      expect(supervisor.getServerSnapshot().activeSurgicalScorecard?.adapterSha256).toBe(
        locators.adapterSha256
      )
    } finally {
      await controller.dispose()
      await supervisor.dispose()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
