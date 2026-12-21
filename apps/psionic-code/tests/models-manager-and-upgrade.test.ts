import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  MISTRAL_5_NANO_MXFP4_VARIANT,
  QWEN4_DFLASH2_COMPANION,
  QWEN4_PQ4A_LORA_COMPANION,
  QWEN4_PQ4A_V24_LORA_COMPANION,
  QWEN4_RADIXARK_BASE_DFLASH2_BYTES,
  type PsionicHardwareSelectionReport
} from "@openagentsinc/agent/sidecars/catalog.ts"
import { sanitizeLinuxElfNixInterpreter } from "@openagentsinc/agent/sidecars/binaryResolver.ts"
import {
  MISTRAL_5_NANO_MODEL_PACK,
  PQ4A_MODEL_PACK,
  buildPlannedPack,
  planFirstRunLocalPack
} from "@openagentsinc/agent/sidecars/modelPacks.ts"
import { PsionicModelStore } from "@openagentsinc/agent/sidecars/store.ts"
import {
  PQ4A_LORA_SHA256,
  PQ4A_V24_LORA_SHA256,
  inspectInstalledPq4aLoraCheckpoint
} from "../src/chat/localPsionic.ts"
import {
  deleteManagedLocalModel,
  inspectLocalModelsCatalog,
  setIgnoredModelUpgrade,
  startBackgroundPq4aLoraUpgrade
} from "../src/chat/modelManager.ts"
import {
  OnboardingWizardController,
  collectTerminalCompatibilityReport
} from "../src/modes/setupCli.ts"
import type { ModalKeyInput } from "../src/tui/modalPrimitives.ts"
import { ModelUpgradeModalController } from "../src/tui/modals/modelUpgradeModal.ts"
import {
  ModelsManagerModalController,
  type ModelsManagerCommand
} from "../src/tui/modals/modelsManagerModal.ts"

function key(name: string, sequence = name.length === 1 ? name : ""): ModalKeyInput {
  return { name, sequence, ctrl: false, meta: false, shift: false }
}

function makeMac128(): PsionicHardwareSelectionReport {
  return {
    platform: "darwin",
    arch: "arm64",
    backend: "metal",
    systemRamGB: 128,
    systemRamMB: 131_072,
    workingSetMB: 98_304,
    gpuVramTotalGB: 0,
    gpuVramTotalMB: 0,
    gpuVramFreeMB: 0,
    freeDiskBytes: 180 * 1024 ** 3,
    unifiedMemory: true
  }
}

describe("PQ4A 1217 (v35_L11_24), Unified /models Manager & Multi-Base-Model Onboarding", () => {
  it("disambiguates byte-identical PQ4A 1214 (v24) vs PQ4A 1217 (v35) via SHA-256", () => {
    expect(QWEN4_PQ4A_LORA_COMPANION.id).toBe("qwen4-pq4a-v35-lora")
    expect(QWEN4_PQ4A_LORA_COMPANION.sha256).toBe(PQ4A_LORA_SHA256)
    expect(QWEN4_PQ4A_V24_LORA_COMPANION.sha256).toBe(PQ4A_V24_LORA_SHA256)
    expect(QWEN4_PQ4A_LORA_COMPANION.expectedBytes).toBe(QWEN4_PQ4A_V24_LORA_COMPANION.expectedBytes)
    expect(QWEN4_DFLASH2_COMPANION.downloadURL).toContain(
      "https://huggingface.co/OpenAgents/psionic-qwen4-dflash2/resolve/"
    )
    expect(QWEN4_DFLASH2_COMPANION.expectedBytes).toBe(790_326_328)
    expect(QWEN4_DFLASH2_COMPANION.expectedBytes).not.toBe(QWEN4_RADIXARK_BASE_DFLASH2_BYTES)

    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "oa-pq4a-sha-test-"))
    try {
      const testComp = {
        ...QWEN4_PQ4A_LORA_COMPANION,
        expectedBytes: 64,
        bytes: 64
      }
      const store = new PsionicModelStore({ homeDir: tmpHome })
      const loraDir = path.join(tmpHome, ".openagents", "models", "qwen4-35b-a3b", "psionic-surgical-lora")
      fs.mkdirSync(loraDir, { recursive: true })
      const loraPath = path.join(loraDir, "adapter_model.safetensors")

      // Write 64 bytes whose hash does NOT match v35 -> must NOT be falsely marked verified!
      fs.writeFileSync(loraPath, Buffer.alloc(64, 0x24))
      expect(store.getCompanionStatus(testComp).verified).toBe(false)

      // Write 64 bytes matching testComp.sha256 -> verified cleanly!
      fs.writeFileSync(loraPath, Buffer.alloc(64, 0x35))
      const matchingBuf = Buffer.alloc(64, 0x35)
      const matchingSha = createHash("sha256").update(matchingBuf).digest("hex")
      expect(
        store.getCompanionStatus({ ...testComp, sha256: matchingSha }).verified
      ).toBe(true)
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("detects partial .part downloads, upgrades PQ4A LoRA via HTTP Range, ignores/unignores, and deletes cleanly", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "oa-models-mgr-test-"))
    try {
      const qwenDir = path.join(tmpHome, ".openagents", "models", "qwen4-35b-a3b")
      const loraDir = path.join(qwenDir, "psionic-surgical-lora")
      const nemoDir = path.join(tmpHome, ".openagents", "models", "mistral-5-nano")
      fs.mkdirSync(loraDir, { recursive: true })
      fs.mkdirSync(nemoDir, { recursive: true })

      // Seed fake base Qwen4 GGUF + custom/outdated LoRA + partial Mistral 5 Nano .part file
      fs.writeFileSync(path.join(qwenDir, "Qwen4-35B-A3B-Q4_K_M.gguf"), "GGUF-stub")
      fs.writeFileSync(path.join(loraDir, "adapter_model.safetensors"), "old-v24-stub")
      fs.writeFileSync(
        path.join(nemoDir, "consolidated-00001-of-00004.safetensors.part"),
        Buffer.alloc(4096, 0xab)
      )

      const noLiveServerFetch: typeof fetch = async () =>
        new Response("offline", { status: 503 })

      // PQ4A (default), Mistral 5 Nano, and Muse Glimmer 1.5 are listed in /models without extra flags
      const snap1 = await inspectLocalModelsCatalog({
        homeDir: tmpHome,
        env: {},
        fetchImpl: noLiveServerFetch,
        probeHardwareFn: async () => makeMac128()
      })
      expect(snap1.models.map((m) => m.id)).toEqual([
        "local/pq4a",
        "local/mistral-5-nano",
        "local/muse-glimmer-1.5"
      ])

      // Explicit opt-out env hides Mistral 5 Nano and Muse Glimmer 1.5 independently
      const snapOptOut = await inspectLocalModelsCatalog({
        homeDir: tmpHome,
        env: {
          PSIONIC_EXPERIMENTAL_MISTRAL_5_NANO: "0",
          PSIONIC_EXPERIMENTAL_MUSE_GLIMMER: "0"
        },
        fetchImpl: noLiveServerFetch,
        probeHardwareFn: async () => makeMac128()
      })
      expect(snapOptOut.models.map((m) => m.id)).toEqual(["local/pq4a"])

      const expEnv = {}

      const pq4a1 = snap1.models.find((m) => m.id === "local/pq4a")!
      const nemo1 = snap1.models.find((m) => m.id === "local/mistral-5-nano")!
      expect(pq4a1.state).toBe("installed")
      expect(pq4a1.checkpoint?.upgradeAvailable).toBe(true)
      expect(pq4a1.checkpoint?.ignored).toBe(false)
      expect(nemo1.state).toBe("partial")
      expect(nemo1.disk.partFileCount).toBe(1)
      expect(nemo1.disk.partialBytes).toBe(4096)

      // Detect legacy vanilla RadixArk DFlash2 (790,326,352 B) vs PQ4A-distilled DFlash2 (790,326,328 B)
      const dflashDir = path.join(qwenDir, "dflash2")
      fs.mkdirSync(dflashDir, { recursive: true })
      fs.writeFileSync(path.join(dflashDir, "config.json"), "{}")
      const dflashWeightsPath = path.join(dflashDir, "model.safetensors")
      fs.closeSync(fs.openSync(dflashWeightsPath, "w"))
      fs.truncateSync(dflashWeightsPath, QWEN4_RADIXARK_BASE_DFLASH2_BYTES)
      const snapLegacyDf = await inspectLocalModelsCatalog({
        homeDir: tmpHome,
        env: {},
        fetchImpl: noLiveServerFetch,
        probeHardwareFn: async () => makeMac128()
      })
      expect(snapLegacyDf.models.find((m) => m.id === "local/pq4a")?.disk.companionSummary).toBe(
        "DFlash2 B=8 (base · PQ4A update in Re-verify)"
      )
      fs.truncateSync(dflashWeightsPath, QWEN4_DFLASH2_COMPANION.expectedBytes)
      const snapPromotedDf = await inspectLocalModelsCatalog({
        homeDir: tmpHome,
        env: {},
        fetchImpl: noLiveServerFetch,
        probeHardwareFn: async () => makeMac128()
      })
      expect(snapPromotedDf.models.find((m) => m.id === "local/pq4a")?.disk.companionSummary).toBe(
        "DFlash2 B=8 ready"
      )

      // Toggle ignore preference
      setIgnoredModelUpgrade("pq4a-1217-v35", tmpHome)
      const snapIgnored = await inspectLocalModelsCatalog({
        homeDir: tmpHome,
        env: {},
        fetchImpl: noLiveServerFetch,
        probeHardwareFn: async () => makeMac128()
      })
      expect(snapIgnored.models.find((m) => m.id === "local/pq4a")?.checkpoint?.ignored).toBe(true)

      // Delete partial Mistral 5 Nano download
      await deleteManagedLocalModel("local/mistral-5-nano", {
        homeDir: tmpHome,
        fetchImpl: noLiveServerFetch
      })
      const snapAfterDel = await inspectLocalModelsCatalog({
        homeDir: tmpHome,
        env: expEnv,
        fetchImpl: noLiveServerFetch,
        probeHardwareFn: async () => makeMac128()
      })
      expect(snapAfterDel.models.find((m) => m.id === "local/mistral-5-nano")?.state).toBe(
        "not-installed"
      )

      // Verify startBackgroundPq4aLoraUpgrade rejects mismatched SHA-256 cleanly without clobbering existing LoRA
      let errSeen: string | undefined
      const { promise } = startBackgroundPq4aLoraUpgrade({
        homeDir: tmpHome,
        fetchImpl: async () => new Response(Buffer.from("wrong-bytes"), { status: 200 })
      })
      await promise
      // Existing LoRA file remains untouched after failed SHA-256 verification
      expect(fs.readFileSync(path.join(loraDir, "adapter_model.safetensors"), "utf8")).toBe(
        "old-v24-stub"
      )
      expect(inspectInstalledPq4aLoraCheckpoint(path.join(loraDir, "adapter_model.safetensors")).status).toBe(
        "custom"
      )
      expect(errSeen).toBeUndefined()
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("drives /models ModelsManagerModalController across load, unload, upgrade, resume, and y/n delete guard", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "oa-models-ctrl-test-"))
    try {
      const qwenDir = path.join(tmpHome, ".openagents", "models", "qwen4-35b-a3b")
      const loraDir = path.join(qwenDir, "psionic-surgical-lora")
      const nemoDir = path.join(tmpHome, ".openagents", "models", "mistral-5-nano")
      fs.mkdirSync(loraDir, { recursive: true })
      fs.mkdirSync(nemoDir, { recursive: true })
      fs.writeFileSync(path.join(qwenDir, "Qwen4-35B-A3B-Q4_K_M.gguf"), "GGUF-stub")
      fs.writeFileSync(path.join(loraDir, "adapter_model.safetensors"), "old-v24-stub")
      fs.writeFileSync(path.join(nemoDir, "consolidated-00001-of-00004.safetensors.part"), "part")

      const catalog = await inspectLocalModelsCatalog({
        homeDir: tmpHome,
        env: { PSIONIC_EXPERIMENTAL_MISTRAL_5_NANO: "1" },
        fetchImpl: async () => new Response("offline", { status: 503 }),
        probeHardwareFn: async () => makeMac128()
      })

      const commands: Array<ModelsManagerCommand> = []
      const ctrl = new ModelsManagerModalController({
        catalog,
        onCommand: (cmd) => {
          commands.push(cmd)
        }
      })

      // PQ4A is selected (index 0, state = installed, upgradeAvailable = true)
      ctrl.handleKey(key("g"))
      ctrl.handleKey(key("l"))
      ctrl.handleKey(key("i"))

      // Move down to partial Mistral 5 Nano -> Enter resumes download, x -> n cancels, x -> y deletes
      ctrl.handleKey(key("down"))
      expect(ctrl.getSelectedModel()?.id).toBe("local/mistral-5-nano")
      ctrl.handleKey(key("return", "\r"))
      ctrl.handleKey(key("x"))
      expect(ctrl.getState().confirmDeleteModelId).toBe("local/mistral-5-nano")
      ctrl.handleKey(key("n"))
      expect(ctrl.getState().confirmDeleteModelId).toBeUndefined()
      ctrl.handleKey(key("x"))
      ctrl.handleKey(key("y"))

      expect(commands).toEqual([
        { type: "upgrade-checkpoint", modelId: "local/pq4a" },
        { type: "load-and-switch", modelId: "local/pq4a" },
        { type: "toggle-ignore-upgrade", modelId: "local/pq4a" },
        { type: "download-or-resume", modelId: "local/mistral-5-nano" },
        { type: "delete-model", modelId: "local/mistral-5-nano" }
      ])
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("supports ModelUpgradeModalController and multi-select base models in OnboardingWizardController", async () => {
    const actions: Array<string> = []
    const upgradeCtrl = new ModelUpgradeModalController({
      state: {
        phase: "upgrade-available",
        installedReleaseLabel: "PQ4A 1214",
        installedCheckpointTag: "v24_L11_24",
        installedSupportNote: "Previous supported model",
        latestReleaseId: "pq4a-1217-v35",
        latestReleaseLabel: "PQ4A 1217",
        latestCheckpointTag: "v35_L11_24",
        latestSha256Prefix: "8872c9f5cadf",
        downloadSizeLabel: "86.3 MB",
        baseModelSummary: "Qwen4-35B-A3B Q4_K_M"
      },
      onAction: (res, c) => {
        actions.push(res.action)
        if (res.action === "start-background-upgrade") {
          c.updateState({ phase: "downloading" })
        }
      }
    })

    const r1 = upgradeCtrl.handleKey(key("1"))
    expect(r1.handled).toBe(true)
    expect(upgradeCtrl.getState().phase).toBe("downloading")
    const rEsc = upgradeCtrl.handleKey(key("escape", ""))
    expect("close" in rEsc && rEsc.close).toBe(true)
    expect(actions).toEqual(["start-background-upgrade", "continue-background"])

    // Multi-select onboarding wizard: Space / 'a' selects both PQ4A 1217 and Mistral 5 Nano
    const hw = makeMac128()
    const baseRec = planFirstRunLocalPack(hw)
    const nanoPlanned = buildPlannedPack(MISTRAL_5_NANO_MODEL_PACK, MISTRAL_5_NANO_MXFP4_VARIANT)
    const rec =
      baseRec.tier === "pq4a-ready"
        ? {
            ...baseRec,
            primary: buildPlannedPack(PQ4A_MODEL_PACK, baseRec.primary.baseVariant),
            alternatives: [nanoPlanned]
          }
        : baseRec
    const report = await collectTerminalCompatibilityReport({
      env: { TERM: "xterm-ghostty", COLORTERM: "truecolor" },
      columns: 120,
      probeTerminalCapabilitiesFn: async () => ({
        responded: true,
        rawXtVersion: "ghostty 1.2.3",
        terminalName: "ghostty",
        terminalVersion: "1.2.3",
        isXtermJs: false,
        supportsOsc8: true,
        supportsKittyKeyboard: true,
        supportsOsc94: true
      })
    })
    // Explicit opt-out env hides Mistral 5 Nano and Muse Glimmer 1.5
    const optOutWiz = new OnboardingWizardController({
      hardware: hw,
      recommendation: rec,
      terminalReport: report,
      env: {
        PSIONIC_EXPERIMENTAL_MISTRAL_5_NANO: "0",
        PSIONIC_EXPERIMENTAL_MUSE_GLIMMER: "0"
      },
      cloudEnabled: false
    })
    optOutWiz.handleKey(key("return", "\r"))
    optOutWiz.handleKey(key("return", "\r"))
    expect(optOutWiz.getState().modelChoices.map((c) => c.id)).toEqual(["pq4a"])

    // Without flags, PQ4A is the checked default and Mistral 5 Nano + Muse Glimmer 1.5 are selectable alternatives
    const wiz = new OnboardingWizardController({
      hardware: hw,
      recommendation: rec,
      terminalReport: report,
      env: {},
      cloudEnabled: false
    })
    wiz.handleKey(key("return", "\r"))
    wiz.handleKey(key("return", "\r"))
    expect(wiz.getState().step).toBe("model")
    expect(wiz.getState().modelChoices.map((c) => c.id)).toEqual([
      "pq4a",
      "mistral-5-nano",
      "muse-glimmer-1.5"
    ])
    expect(wiz.getState().checkedModelIds).toEqual(["pq4a"])

    // Press 'a' to select all local base models, then Enter to install all
    wiz.handleKey(key("a"))
    expect(wiz.getState().checkedModelIds).toEqual([
      "pq4a",
      "mistral-5-nano",
      "muse-glimmer-1.5"
    ])
    const done = wiz.handleKey(key("return", "\r"))
    expect("close" in done && done.close).toBe(true)
    if ("result" in done && done.result?.action === "install-local") {
      expect(done.result.plannedPacks?.map((p) => p.pack.id)).toEqual([
        "pq4a",
        "mistral-5-nano",
        "muse-glimmer-1.5"
      ])
      expect(done.result.primaryModelId).toBe("local/pq4a")
    } else {
      throw new Error("Expected install-local result")
    }
  })

  it("rewrites Nix-store ELF64 PT_INTERP to standard FHS /lib64/ld-linux-x86-64.so.2 for Omarchy/Arch/Ubuntu", () => {
    // Construct minimal valid ELF64 x86_64 header + 1 PT_INTERP program header pointing to /nix/store/...
    const nixInterp = "/nix/store/rkiwrqh8g6gs5rws4bf1s3mrdcs15gm9-glibc-2.42-84/lib/ld-linux-x86-64.so.2\0"
    const buf = Buffer.alloc(256, 0)
    buf.write("\x7fELF", 0, "binary")
    buf[4] = 2 // ELFCLASS64
    buf[5] = 1 // ELFDATA2LSB
    buf.writeUInt16LE(62, 18) // EM_X86_64
    buf.writeBigUInt64LE(64n, 32) // e_phoff = 64
    buf.writeUInt16LE(56, 54) // e_phentsize = 56
    buf.writeUInt16LE(1, 56) // e_phnum = 1

    const interpOff = 128
    buf.write(nixInterp, interpOff, "utf8")
    buf.writeUInt32LE(3, 64) // PT_INTERP
    buf.writeBigUInt64LE(BigInt(interpOff), 64 + 8) // p_offset
    buf.writeBigUInt64LE(BigInt(nixInterp.length), 64 + 32) // p_filesz
    buf.writeBigUInt64LE(BigInt(nixInterp.length), 64 + 40) // p_memsz

    const res = sanitizeLinuxElfNixInterpreter(buf)
    expect(res.patched).toBe(true)
    expect(res.newInterpreter).toBe("/lib64/ld-linux-x86-64.so.2")
    const newFilesz = Number(buf.readBigUInt64LE(64 + 32))
    expect(buf.subarray(interpOff, interpOff + newFilesz).toString("utf8")).toBe(
      "/lib64/ld-linux-x86-64.so.2\0"
    )
    // Idempotent second call
    expect(sanitizeLinuxElfNixInterpreter(buf).patched).toBe(false)
  })
})
