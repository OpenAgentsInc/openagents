// Firm reason: 6 (Vitest unit + live integration tests for Psionic Cohere Transcribe 2 Desktop supervisor & dictation controller #14454 #14455).

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { resolveTranscribeStagePlan } from "../../../script/stage-psionic.ts"
import { DesktopDictationController } from "../dictation.ts"
import {
  COHERE_TRANSCRIBE_2_2B,
  COHERE_TRANSCRIBE_2_CATALOG,
  COHERE_TRANSCRIBE_2_NANO,
  TranscribeLocalSupervisor
} from "./transcribe-local.ts"

const tmpDirs: Array<string> = []

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-transcribe-test-"))
  tmpDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Cohere Transcribe 2 Desktop staging & catalog (#14454)", () => {
  it("resolves darwin-arm64 Metal and Linux/Windows CUDA stage plans", () => {
    const mac = resolveTranscribeStagePlan({
      os: "darwin",
      cpu: "arm64",
      target: "darwin-arm64"
    })
    expect(mac.supported).toBe(true)
    expect(mac.backend).toBe("metal")
    expect(mac.binaryName).toBe("psionic-transcribe-serve")
    expect(mac.primaryKernel).toBe("cohere-asr-kernels.metal")

    const lin = resolveTranscribeStagePlan({
      os: "linux",
      cpu: "x64",
      target: "linux-x64"
    })
    expect(lin.supported).toBe(true)
    expect(lin.backend).toBe("cuda")
    expect(lin.binaryName).toBe("psionic-transcribe-serve")

    const intelMac = resolveTranscribeStagePlan({
      os: "darwin",
      cpu: "x64",
      target: "darwin-x64"
    })
    expect(intelMac.supported).toBe(false)
  })

  it("exposes Nano (450M) and 2B Apache-2.0 catalog entries with pinned Nano SHA-256", () => {
    expect(COHERE_TRANSCRIBE_2_CATALOG).toHaveLength(2)
    expect(COHERE_TRANSCRIBE_2_NANO.expectedBytes).toBe(912_147_414)
    expect(COHERE_TRANSCRIBE_2_NANO.license).toBe("Apache-2.0")
    const nanoWeights = COHERE_TRANSCRIBE_2_NANO.files.find((f) => f.relativePath === "model.safetensors")
    expect(nanoWeights?.sha256).toBe("4b59b6cec716eb988ac7e2e519293d42c5ddd6c615f58914849508f6d2bedc14")
    expect(COHERE_TRANSCRIBE_2_2B.expectedBytes).toBe(4_294_823_566)
  })
})

describe("DesktopDictationController (#14455)", () => {
  it("persists clean/verbatim, language, and model config and reports needsDownload when missing", async () => {
    const tmp = makeTmpDir()
    const fakeBinDir = path.join(tmp, "bin")
    fs.mkdirSync(fakeBinDir, { recursive: true })
    const fakeBin = path.join(fakeBinDir, "psionic-transcribe-serve")
    const fakeKernel = path.join(fakeBinDir, "cohere-asr-kernels.metal")
    fs.writeFileSync(fakeBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 })
    fs.writeFileSync(fakeKernel, "// metal\n")

    const prevEnv = process.env["OA_PSIONIC_TRANSCRIBE_DIR"]
    process.env["OA_PSIONIC_TRANSCRIBE_DIR"] = fakeBinDir
    try {
      const sup = new TranscribeLocalSupervisor({
        modelsRootDir: path.join(tmp, "models")
      })
      const cfgPath = path.join(tmp, "dictation.json")
      const ctrl = new DesktopDictationController({
        supervisor: sup,
        configPath: cfgPath
      })

      const initial = ctrl.getStatus()
      expect(initial.binaryReady).toBe(true)
      expect(initial.config.mode).toBe("clean")
      expect(initial.config.language).toBe("auto")
      expect(initial.models.every((m) => !m.installed)).toBe(true)

      const updated = ctrl.setConfig({ mode: "verbatim", language: "de", modelId: "cohere-transcribe-2-2b" })
      expect(updated.config.mode).toBe("verbatim")
      expect(updated.config.language).toBe("de")
      expect(updated.config.modelId).toBe("cohere-transcribe-2-2b")

      // Reload from disk to verify persistence
      const ctrl2 = new DesktopDictationController({ supervisor: sup, configPath: cfgPath })
      expect(ctrl2.getStatus().config).toEqual(updated.config)

      // Starting without downloaded weights requests download cleanly
      const startRes = await ctrl2.startSession({ requestMicPermission: false })
      expect(startRes.ok).toBe(false)
      if (!startRes.ok) {
        expect(startRes.needsDownload).toBe(true)
      }
      await ctrl.dispose()
    } finally {
      if (prevEnv === undefined) delete process.env["OA_PSIONIC_TRANSCRIBE_DIR"]
      else process.env["OA_PSIONIC_TRANSCRIBE_DIR"] = prevEnv
    }
  })

  it("runs real Metal transcription end-to-end when psionic-transcribe-serve and Nano weights are present", async () => {
    const modelDir = path.join(os.homedir(), ".openagents", "models", "cohere-transcribe-2", "nano")
    const wavPath = path.join(modelDir, "tests", "audio", "en_us-1671__row_000110.wav")
    const builtBin = "/Users/christopherdavid/work/psionic-cohere-transcribe/psionic/build"
    if (!fs.existsSync(wavPath) || !fs.existsSync(path.join(builtBin, "psionic-transcribe-serve"))) {
      return
    }
    const prevEnv = process.env["OA_PSIONIC_TRANSCRIBE_DIR"]
    process.env["OA_PSIONIC_TRANSCRIBE_DIR"] = builtBin
    const tmp = makeTmpDir()
    const sup = new TranscribeLocalSupervisor({
      modelsRootDir: path.join(os.homedir(), ".openagents", "models", "cohere-transcribe-2"),
      idleUnloadSeconds: 30
    })
    const ctrl = new DesktopDictationController({
      supervisor: sup,
      configPath: path.join(tmp, "dictation.json")
    })
    try {
      const wavBase64 = fs.readFileSync(wavPath).toString("base64")
      const res = await ctrl.transcribeWav({
        wavBase64,
        mode: "clean",
        language: "auto",
        timestamps: true
      })
      expect(res.ok).toBe(true)
      if (res.ok) {
        expect(res.result.text).toContain("Congress began funding the Obscenity Initiative")
        expect(res.result.words?.length).toBeGreaterThan(10)
        expect(res.result.words?.[0]?.word).toBe("Congress")
      }
    } finally {
      await ctrl.dispose()
      if (prevEnv === undefined) delete process.env["OA_PSIONIC_TRANSCRIBE_DIR"]
      else process.env["OA_PSIONIC_TRANSCRIBE_DIR"] = prevEnv
    }
  }, 45_000)
})
