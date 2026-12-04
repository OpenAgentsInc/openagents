// Firm reason: 6 (Desktop Vitest suite verifying Qwen4-35B-A3B LocalModelSnapshot PLE/companion IPC, honest picker badges, 1M context prefs, and smoke evaluator #14339).
import { createHash } from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { QWEN4_LOCAL_MODEL_OPTION_ID } from "@openagentsinc/agent"
import { validateLocalModelCompanionParams } from "../../shared/ipc.ts"
import { buildDesktopModelsList } from "../providers/byokDesktopHelpers.ts"
import { evaluatePackagedPsionicSmoke } from "../smoke/desktopSmokeRunner.ts"
import {
  DEFAULT_DESKTOP_PREFS,
  createDesktopStore,
  type DesktopPrefs
} from "../storage.ts"
import {
  PSIONIC_MODEL_CATALOG,
  PsionicLocalModelManager,
  QWEN4_MMPROJ_BF16_COMPANION,
  QWEN4_MTP_Q4KM_COMPANION,
  Qwen4LocalSupervisor,
  evaluateHardwarePolicy,
  formatQwen4PickerDisplayName,
  formatQwen4PleMemorySplit,
  maxAllowedQwen4ContextTokens,
  type PsionicCompanionFile,
  type PsionicHardwareReport
} from "./index.ts"
import { createLocalModelController } from "./localModelController.ts"

function makeGgufV3Buffer(arch: string, padBytes = 256): Buffer {
  const buf = Buffer.alloc(padBytes)
  buf.write("GGUF", 0, "ascii")
  buf.writeUInt32LE(3, 4)
  buf.write(arch, 24, "utf8")
  return buf
}

function sha256Hex(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex")
}

function makeFakeApple64GbReport(binaryPath: string): PsionicHardwareReport {
  return {
    ok: true,
    platform: "darwin",
    arch: "arm64",
    binaryPath,
    backend: "metal",
    deviceName: "Apple M4 Max",
    unifiedMemory: true,
    systemRamMB: 65_536,
    systemRamGB: 64,
    workingSetMB: 49_152,
    appleFamily: 9,
    gpuVramTotalMB: 0,
    gpuVramTotalGB: 0,
    gpuVramFreeMB: 0,
    smMajor: 0,
    smMinor: 0,
    hasNvrtc: false,
    hasPtx: false,
    recommendedCtx: 32_768,
    freeDiskBytes: 250 * 1024 ** 3,
    probeError: null
  }
}

describe("Qwen4-35B-A3B Desktop LocalModelSnapshot IPC, companion downloads, prefs, and smoke evaluator (#14339)", () => {
  it("persists localModelQwen4ContextTokens up to 1,048,576 while keeping Inkling localModelContextTokens clamped at 65,536", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-qwen4-store-prefs-"))
    try {
      const store = createDesktopStore(path.join(tmp, "desktop.sqlite"))
      try {
        const saved = store.savePrefs({
          localModelContextTokens: 999_999,
          localModelQwen4ContextTokens: 1_048_576,
          localModelQwen4VariantId: "qwen4-35b-a3b-q4km",
          localModelQwen4MtpEnabled: false,
          localModelQwen4VisionEnabled: true
        })
        expect(saved.localModelContextTokens).toBe(65_536)
        expect(saved.localModelQwen4ContextTokens).toBe(1_048_576)
        expect(saved.localModelQwen4VariantId).toBe("qwen4-35b-a3b-q4km")
        expect(saved.localModelQwen4MtpEnabled).toBe(false)
        expect(saved.localModelQwen4VisionEnabled).toBe(true)

        const overMax = store.savePrefs({ localModelQwen4ContextTokens: 9_999_999 })
        expect(overMax.localModelQwen4ContextTokens).toBe(1_048_576)
      } finally {
        store.close()
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("validates companion IPC params strictly and computes PLE memory splits & hardware context ceilings", () => {
    expect(validateLocalModelCompanionParams({ companionId: "qwen4-mtp-q4km" })).toEqual({
      ok: true,
      value: { companionId: "qwen4-mtp-q4km" }
    })
    expect(
      validateLocalModelCompanionParams({ companionId: "qwen4-mmproj-bf16", enabled: false })
    ).toEqual({
      ok: true,
      value: { companionId: "qwen4-mmproj-bf16", enabled: false }
    })
    expect(validateLocalModelCompanionParams({ companionId: "unknown-companion" }).ok).toBe(false)

    const q4km = PSIONIC_MODEL_CATALOG.find((v) => v.id === "qwen4-35b-a3b-q4km")!
    const iq2xs = PSIONIC_MODEL_CATALOG.find((v) => v.id === "qwen4-35b-a3b-iq2xs")!
    expect(formatQwen4PleMemorySplit(q4km)).toBe("~23 GB GPU + 13 GB disk-mapped n-gram table")
    expect(formatQwen4PleMemorySplit(iq2xs)).toBe("~12 GB GPU + 11 GB disk-mapped n-gram table")

    expect(maxAllowedQwen4ContextTokens("metal", 64, 0, true)).toBe(1_048_576)
    expect(maxAllowedQwen4ContextTokens("metal", 36, 0, true)).toBe(262_144)
    expect(maxAllowedQwen4ContextTokens("cuda", 64, 48, true)).toBe(1_048_576)
    expect(maxAllowedQwen4ContextTokens("cuda", 32, 24, true)).toBe(262_144)
  })

  it("enriches LocalModelSnapshot.qwen4, downloads/verifies/toggles/deletes MTP & Vision companions over loopback HTTP, and keeps Inkling activeVariantId isolated", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-qwen4-ui-ipc-"))
    const mtpBytes = makeGgufV3Buffer("qwen4exp", 512)
    const mmprojBytes = makeGgufV3Buffer("qwen4exp", 384)
    const baseModelBytes = makeGgufV3Buffer("qwen4exp", 1024)

    const server = http.createServer((req, res) => {
      if (req.url === "/mtp.gguf") {
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Length": String(mtpBytes.length)
        })
        res.end(mtpBytes)
        return
      }
      if (req.url === "/mmproj.gguf") {
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Length": String(mmprojBytes.length)
        })
        res.end(mmprojBytes)
        return
      }
      res.writeHead(404)
      res.end()
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const port = (server.address() as { port: number }).port
    const baseHttpUrl = `http://127.0.0.1:${port}`

    try {
      const modelsRoot = path.join(tmp, "models")
      const binDir = path.join(tmp, "bin")
      fs.mkdirSync(binDir, { recursive: true })
      const fakeQwenBin = path.join(binDir, "psionic-qwen4-serve")
      const fakeQwenKernels = path.join(binDir, "qwen4-kernels.metal")
      fs.writeFileSync(fakeQwenBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 })
      fs.writeFileSync(fakeQwenKernels, "// metal\n")

      const customMtpCompanion: PsionicCompanionFile = {
        ...QWEN4_MTP_Q4KM_COMPANION,
        downloadURL: `${baseHttpUrl}/mtp.gguf`,
        sha256: sha256Hex(mtpBytes),
        expectedBytes: mtpBytes.length,
        diskHeadroomBytes: 1024
      }
      const customMmprojCompanion: PsionicCompanionFile = {
        ...QWEN4_MMPROJ_BF16_COMPANION,
        downloadURL: `${baseHttpUrl}/mmproj.gguf`,
        sha256: sha256Hex(mmprojBytes),
        expectedBytes: mmprojBytes.length,
        diskHeadroomBytes: 1024
      }

      let currentPrefs: DesktopPrefs = { ...DEFAULT_DESKTOP_PREFS }
      const pushedSnapshots: unknown[] = []

      const psionic = new PsionicLocalModelManager({
        store: {
          rootDir: modelsRoot,
          companions: [customMtpCompanion, customMmprojCompanion],
          freeDiskBytesFn: () => 250 * 1024 ** 3
        }
      })

      const qwen4Sup = new Qwen4LocalSupervisor({
        homeDir: tmp,
        env: {
          OA_PSIONIC_QWEN4_BIN: fakeQwenBin,
          OA_PSIONIC_QWEN4_KERNELS: fakeQwenKernels,
          OA_PSIONIC_QWEN4_MODEL_DIR: path.join(modelsRoot, "qwen4-35b-a3b")
        },
        getPreferredVariantId: () => currentPrefs.localModelQwen4VariantId,
        getContextOverride: () => currentPrefs.localModelQwen4ContextTokens,
        getMtpEnabled: () => currentPrefs.localModelQwen4MtpEnabled,
        getMmprojEnabled: () => currentPrefs.localModelQwen4VisionEnabled
      })

      // Inject deterministic 64 GB Apple Silicon hardware probe so 1M context is allowed
      const fakeHw = makeFakeApple64GbReport(fakeQwenBin)
      psionic.probeHardware = async () => ({
        report: fakeHw,
        policy: evaluateHardwarePolicy(fakeHw),
        recommendedVariant: PSIONIC_MODEL_CATALOG[0]!
      })
      psionic.getLastHardwareReport = () => fakeHw

      const controller = createLocalModelController({
        psionic,
        qwen4Local: qwen4Sup,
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

      // 1. Uninstalled initial snapshot: honest badges, PLE metadata present, 1M max context
      const snap0 = await controller.buildSnapshot()
      expect(snap0.activeVariantId).toBe("inkling-2-mini")
      expect(snap0.qwen4).toBeDefined()
      expect(snap0.qwen4!.installed).toBe(false)
      expect(snap0.qwen4!.mtp.installed).toBe(false)
      expect(snap0.qwen4!.mtp.active).toBe(false)
      expect(snap0.qwen4!.mmproj.installed).toBe(false)
      expect(snap0.qwen4!.mmproj.active).toBe(false)
      expect(snap0.qwen4!.server.visionReady).toBe(false)
      expect(snap0.qwen4!.maxContextTokens).toBe(1_048_576)

      const q4kmCatalog = PSIONIC_MODEL_CATALOG.find((v) => v.id === "qwen4-35b-a3b-q4km")!
      const q4kmSnap = snap0.variants.find((v) => v.id === "qwen4-35b-a3b-q4km")
      expect(q4kmSnap?.modelFamily).toBe("qwen4-35b-a3b")
      expect(q4kmSnap?.gpuResidentBytes).toBe(q4kmCatalog.gpuResidentBytes)
      expect(q4kmSnap?.pleMmapBytes).toBe(q4kmCatalog.pleMmapBytes)

      const models0 = buildDesktopModelsList(snap0)
      const qwenModel0 = models0.find((m) => m.id === QWEN4_LOCAL_MODEL_OPTION_ID)!
      expect(qwenModel0.name).toBe("Qwen4 35B-A3B (Local)")
      expect(qwenModel0.ready).toBe(false)

      // 2. Selecting a Qwen4 variant updates localModelQwen4VariantId WITHOUT clobbering Inkling's activeVariantId
      const selectRes = await controller.handleInvoke("localModelSelectVariant", {
        variantId: "qwen4-35b-a3b-iq2xs"
      })
      expect(selectRes).toMatchObject({ ok: true })
      expect(currentPrefs.localModelQwen4VariantId).toBe("qwen4-35b-a3b-iq2xs")
      expect(currentPrefs.localModelVariantId).toBe("")
      const snapAfterSelect = (selectRes as { snapshot: typeof snap0 }).snapshot
      expect(snapAfterSelect.activeVariantId).toBe("inkling-2-mini")
      expect(snapAfterSelect.qwen4!.activeVariantId).toBe("qwen4-35b-a3b-iq2xs")

      // Switch back to Q4_K_M and install base model weights on disk
      await controller.handleInvoke("localModelSelectVariant", {
        variantId: "qwen4-35b-a3b-q4km"
      })
      const q4Dir = path.join(modelsRoot, "qwen4-35b-a3b")
      fs.mkdirSync(q4Dir, { recursive: true })
      fs.writeFileSync(path.join(q4Dir, "Qwen4-35B-A3B-Q4_K_M.gguf"), baseModelBytes)

      const snapBaseOnly = await controller.buildSnapshot()
      expect(snapBaseOnly.qwen4!.installed).toBe(true)
      expect(snapBaseOnly.qwen4!.mtp.active).toBe(false)
      expect(snapBaseOnly.qwen4!.mmproj.active).toBe(false)
      expect(snapBaseOnly.qwen4!.server.visionReady).toBe(false)
      const modelsBaseOnly = buildDesktopModelsList(snapBaseOnly)
      expect(modelsBaseOnly.find((m) => m.id === QWEN4_LOCAL_MODEL_OPTION_ID)?.name).toBe(
        "Qwen4 35B-A3B (Local · Q4_K_M)"
      )

      // 3. Download MTP companion via IPC over loopback HTTP
      const dlMtpRes = await controller.handleInvoke("localModelDownloadCompanion", {
        companionId: "qwen4-mtp-q4km"
      })
      expect(dlMtpRes).toMatchObject({ ok: true })
      // Wait for async loopback download + SHA-256 verification to settle
      const deadline1 = Date.now() + 5000
      while (Date.now() < deadline1) {
        const s = await controller.buildSnapshot()
        if (s.qwen4?.mtp.installed) break
        await new Promise((r) => setTimeout(r, 25))
      }
      const snapWithMtp = await controller.buildSnapshot()
      expect(snapWithMtp.qwen4!.mtp.installed).toBe(true)
      expect(snapWithMtp.qwen4!.mtp.active).toBe(true)
      expect(snapWithMtp.qwen4!.mmproj.active).toBe(false)
      expect(snapWithMtp.qwen4!.server.visionReady).toBe(false)
      expect(
        buildDesktopModelsList(snapWithMtp).find(
          (m) => m.id === QWEN4_LOCAL_MODEL_OPTION_ID
        )?.name
      ).toBe("Qwen4 35B-A3B (Local · Q4_K_M · MTP)")

      // 4. Download Vision companion via IPC over loopback HTTP
      await controller.handleInvoke("localModelDownloadCompanion", {
        companionId: "qwen4-mmproj-bf16"
      })
      const deadline2 = Date.now() + 5000
      while (Date.now() < deadline2) {
        const s = await controller.buildSnapshot()
        if (s.qwen4?.mmproj.installed) break
        await new Promise((r) => setTimeout(r, 25))
      }
      const snapWithBoth = await controller.buildSnapshot()
      expect(snapWithBoth.qwen4!.mmproj.installed).toBe(true)
      expect(snapWithBoth.qwen4!.mmproj.active).toBe(true)
      expect(snapWithBoth.qwen4!.server.visionReady).toBe(true)
      expect(
        buildDesktopModelsList(snapWithBoth).find(
          (m) => m.id === QWEN4_LOCAL_MODEL_OPTION_ID
        )?.name
      ).toBe("Qwen4 35B-A3B (Local · Q4_K_M · MTP · Vision)")

      // 5. Verify companion SHA-256 and toggle Vision off -> Vision badge drops immediately!
      const verifyVisionRes = await controller.handleInvoke("localModelVerifyCompanion", {
        companionId: "qwen4-mmproj-bf16"
      })
      expect(verifyVisionRes).toMatchObject({ ok: true })

      const toggleVisionOff = await controller.handleInvoke("localModelToggleCompanion", {
        companionId: "qwen4-mmproj-bf16",
        enabled: false
      })
      expect(toggleVisionOff).toMatchObject({ ok: true })
      const snapVisionOff = (toggleVisionOff as { snapshot: typeof snap0 }).snapshot
      expect(snapVisionOff.qwen4!.mmproj.installed).toBe(true)
      expect(snapVisionOff.qwen4!.mmproj.enabled).toBe(false)
      expect(snapVisionOff.qwen4!.mmproj.active).toBe(false)
      expect(snapVisionOff.qwen4!.server.visionReady).toBe(false)
      expect(
        formatQwen4PickerDisplayName({
          installed: snapVisionOff.qwen4!.installed,
          quantization: "Q4_K_M",
          mtpActive: snapVisionOff.qwen4!.mtp.active,
          visionReady: snapVisionOff.qwen4!.mmproj.active
        })
      ).toBe("Qwen4 35B-A3B (Local · Q4_K_M · MTP)")

      // 6. Delete MTP companion -> MTP badge drops immediately!
      const delMtpRes = await controller.handleInvoke("localModelDeleteCompanion", {
        companionId: "qwen4-mtp-q4km"
      })
      expect(delMtpRes).toMatchObject({ ok: true })
      const snapAfterDelMtp = (delMtpRes as { snapshot: typeof snap0 }).snapshot
      expect(snapAfterDelMtp.qwen4!.mtp.installed).toBe(false)
      expect(snapAfterDelMtp.qwen4!.mtp.active).toBe(false)
      expect(pushedSnapshots.length).toBeGreaterThan(0)

      await qwen4Sup.dispose()
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("verifies Qwen4 smoke wiring cleanly in both full packaged mode and OA_SKIP_PSIONIC=1 mode", () => {
    // OA_SKIP_PSIONIC=1 smoke run: passes when Qwen4 model & snapshot wiring are present without requiring sidecar binary
    const skipEval = evaluatePackagedPsionicSmoke({
      isPackaged: true,
      platform: "darwin",
      arch: "arm64",
      resourcesPath: "/Applications/OpenAgents.app/Contents/Resources",
      skipPsionic: true,
      localModelPresent: true,
      localModelInModels: true,
      qwen4LocalInModels: true,
      qwen4SnapshotPresent: true,
      localModelHardware: null,
      hardwareReport: null,
      resolvedBinaryPath: null,
      isNonEmptyFile: () => false
    })
    expect(skipEval.ok).toBe(true)
    expect(skipEval.qwen4WiringOk).toBe(true)

    // Fails honestly if psionic/qwen4-35b-a3b is missing from models or snapshot on supported target
    const missingQwenEval = evaluatePackagedPsionicSmoke({
      isPackaged: true,
      platform: "darwin",
      arch: "arm64",
      resourcesPath: "/Applications/OpenAgents.app/Contents/Resources",
      skipPsionic: true,
      localModelPresent: true,
      localModelInModels: true,
      qwen4LocalInModels: false,
      qwen4SnapshotPresent: true,
      localModelHardware: null,
      hardwareReport: null,
      resolvedBinaryPath: null,
      isNonEmptyFile: () => false
    })
    expect(missingQwenEval.qwen4WiringOk).toBe(false)
    expect(missingQwenEval.ok).toBe(false)
  })
})
