// Firm reason: 6 (Unit & live loopback tests for Qwen4-35B-A3B sidecar staging, path/companion discovery, Qwen4LocalSupervisor, and 3-way Inkling/Ergo/Qwen4 mutual exclusion #14337).

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  DEFAULT_QWEN4_CONTEXT_TOKENS,
  DEFAULT_QWEN4_OUTPUT_TOKENS,
  ErgoLocalSupervisor,
  PSIONIC_PROVIDER_ID,
  PSIONIC_QWEN4_MODEL_ID,
  QWEN4_LOCAL_MODEL_OPTION_ID,
  findFreeLocalPort,
  isPsionicQwen4ModelId,
  isQwen4LocalModelSelection,
  parseModelRef,
  probeSidecarHealth
} from "@openagentsinc/agent"
import { signMacPsionicSidecar } from "../../../electron-builder.config.ts"
import {
  resolveQwen4CudaKernelPolicy,
  resolveQwen4StagePlan,
  stagePsionic
} from "../../../script/stage-psionic.ts"
import { DESKTOP_TARGETS } from "../../../script/utils.ts"
import { createAuthModeCoordinator } from "../authModeCoordinator.ts"
import {
  createDesktopSidecarMutualExclusion,
  type DesktopRuntime
} from "../desktopRuntime.ts"
import {
  buildDesktopModelsList,
  isLocalModelSelection,
  isTextOnlyModelSelection,
  shouldBypassCloudAuthForSubmit
} from "../providers/byokDesktopHelpers.ts"
import { DEFAULT_DESKTOP_PREFS, type DesktopPrefs } from "../storage.ts"
import type { DesktopWindowBus } from "../windows/windowBus.ts"
import { PsionicProcessSupervisor } from "./index.ts"
import {
  Qwen4LocalSupervisor,
  parseQwen4LocalHealthPayload,
  resolveQwen4LocalPaths
} from "./qwen4-local.ts"

function makeMachOArm64(): Buffer {
  const b = Buffer.alloc(32)
  b.writeUInt32LE(0xfeedfacf, 0)
  b.writeUInt32LE(0x0100000c, 4)
  return b
}

function makePeX64(): Buffer {
  const b = Buffer.alloc(128)
  b[0] = 0x4d
  b[1] = 0x5a
  b.writeUInt32LE(0x40, 0x3c)
  b.write("PE\0\0", 0x40, "ascii")
  b.writeUInt16LE(0x8664, 0x44)
  return b
}

function makeElf(machine: number): Buffer {
  const b = Buffer.alloc(64)
  b[0] = 0x7f
  b.write("ELF", 1, "ascii")
  b[4] = 2
  b[5] = 1
  b.writeUInt16LE(machine, 18)
  return b
}

function makePtxb(): Buffer {
  const b = Buffer.alloc(32)
  b.write("PSPTX1", 0, "ascii")
  b.writeUInt16LE(1, 6)
  return b
}

describe("Qwen4-35B-A3B Desktop packaging, path discovery, supervisor & 3-way mutual exclusion (#14337)", () => {
  it("resolves Qwen4 stage plans across darwin-arm64, win32-x64, linux-x64, linux-arm64, and darwin-x64, stages prebuilt Qwen4 binaries, signs macOS sidecars, and skips missing qwen4-build.sh gracefully", async () => {
    const plans = Object.fromEntries(DESKTOP_TARGETS.map((t) => [t.target, resolveQwen4StagePlan(t)]))

    expect(plans["darwin-arm64"]).toMatchObject({
      supported: true,
      backend: "metal",
      binaryName: "psionic-qwen4-serve",
      binaryFormat: "macho-arm64",
      primaryKernel: "qwen4-kernels.metal",
      fallbackKernel: null,
      buildScriptRelPath: "psionic/platform/qwen4-build.sh",
      stagingRelDir: "resources/psionic/darwin-arm64"
    })
    expect(plans["win32-x64"]).toMatchObject({
      supported: true,
      backend: "cuda",
      binaryName: "psionic-qwen4-serve.exe",
      binaryFormat: "pe-x64",
      primaryKernel: "qwen4-kernels-cuda.ptxb",
      fallbackKernel: "qwen4-kernels-cuda.cu",
      buildScriptRelPath: "psionic/platform/qwen4-cuda-build.sh",
      cudaTarget: "windows"
    })
    expect(plans["linux-x64"]).toMatchObject({
      supported: true,
      backend: "cuda",
      binaryName: "psionic-qwen4-serve",
      binaryFormat: "elf-x64",
      primaryKernel: "qwen4-kernels-cuda.ptxb",
      fallbackKernel: "qwen4-kernels-cuda.cu",
      buildScriptRelPath: "psionic/platform/qwen4-cuda-build.sh",
      cudaTarget: "linux"
    })
    expect(plans["linux-arm64"]).toMatchObject({
      supported: true,
      backend: "cuda",
      binaryName: "psionic-qwen4-serve",
      binaryFormat: "elf-arm64",
      primaryKernel: "qwen4-kernels-cuda.ptxb",
      fallbackKernel: "qwen4-kernels-cuda.cu",
      buildScriptRelPath: "psionic/platform/qwen4-cuda-build.sh",
      cudaTarget: "linux"
    })
    expect(plans["darwin-x64"]).toMatchObject({
      supported: false,
      backend: "none",
      binaryName: null
    })
    expect(plans["win32-arm64"]).toMatchObject({
      supported: false,
      backend: "none",
      binaryName: null
    })

    expect(
      resolveQwen4CudaKernelPolicy({ channel: "prod", env: {}, hasPtxb: true, hasCu: false })
    ).toEqual({ ok: true, kernelFile: "qwen4-kernels-cuda.ptxb", warning: null })
    expect(
      resolveQwen4CudaKernelPolicy({
        channel: "prod",
        env: { OA_ALLOW_CUDA_CU_FALLBACK: "1" },
        hasPtxb: false,
        hasCu: true
      }).ok
    ).toBe(false)

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-qwen4-stage-test-"))
    try {
      const desktopDir = path.join(tmp, "desktop")
      const prebuiltDir = path.join(tmp, "prebuilt")
      const macMockExec = ((cmd: string) => {
        if (cmd === "lipo") return "arm64\n"
        if (cmd === "file") return "Mach-O 64-bit executable arm64\n"
        return ""
      }) as unknown as typeof execFileSync

      // 1. Prebuilt darwin-arm64 with both Inkling and Qwen4 binaries
      const macPre = path.join(prebuiltDir, "darwin-arm64")
      fs.mkdirSync(macPre, { recursive: true })
      fs.writeFileSync(path.join(macPre, "psionic-inkling-serve"), makeMachOArm64())
      fs.writeFileSync(path.join(macPre, "inkling-kernels.metal"), "kernel void ink() {}\n")
      fs.writeFileSync(path.join(macPre, "psionic-qwen4-serve"), makeMachOArm64())
      fs.writeFileSync(path.join(macPre, "qwen4-kernels.metal"), "kernel void qwen4() {}\n")

      const armTarget = DESKTOP_TARGETS.find((t) => t.target === "darwin-arm64")!
      const macRes = stagePsionic({
        desktopDir,
        target: armTarget,
        channel: "prod",
        env: { OA_PSIONIC_PREBUILT_DIR: prebuiltDir },
        hostPlatform: "darwin",
        execFileSyncFn: macMockExec,
        log: () => {}
      })
      expect(macRes.stagedFiles).toEqual([
        "psionic-inkling-serve",
        "inkling-kernels.metal",
        "psionic-qwen4-serve",
        "qwen4-kernels.metal"
      ])

      // 2. Prebuilt win32-x64 and linux-x64 with Qwen4 CUDA .ptxb
      const winPre = path.join(prebuiltDir, "win32-x64")
      fs.mkdirSync(winPre, { recursive: true })
      fs.writeFileSync(path.join(winPre, "psionic-inkling-serve.exe"), makePeX64())
      fs.writeFileSync(path.join(winPre, "inkling-kernels-cuda.ptxb"), makePtxb())
      fs.writeFileSync(path.join(winPre, "psionic-qwen4-serve.exe"), makePeX64())
      fs.writeFileSync(path.join(winPre, "qwen4-kernels-cuda.ptxb"), makePtxb())
      const winRes = stagePsionic({
        desktopDir,
        target: DESKTOP_TARGETS.find((t) => t.target === "win32-x64")!,
        channel: "prod",
        env: { OA_PSIONIC_PREBUILT_DIR: prebuiltDir },
        log: () => {}
      })
      expect(winRes.stagedFiles).toEqual([
        "psionic-inkling-serve.exe",
        "inkling-kernels-cuda.ptxb",
        "psionic-qwen4-serve.exe",
        "qwen4-kernels-cuda.ptxb"
      ])

      const linuxPre = path.join(prebuiltDir, "linux-x64")
      fs.mkdirSync(linuxPre, { recursive: true })
      fs.writeFileSync(path.join(linuxPre, "psionic-inkling-serve"), makeElf(62))
      fs.writeFileSync(path.join(linuxPre, "inkling-kernels-cuda.ptxb"), makePtxb())
      fs.writeFileSync(path.join(linuxPre, "psionic-qwen4-serve"), makeElf(62))
      fs.writeFileSync(path.join(linuxPre, "qwen4-kernels-cuda.ptxb"), makePtxb())
      const linuxRes = stagePsionic({
        desktopDir,
        target: DESKTOP_TARGETS.find((t) => t.target === "linux-x64")!,
        channel: "prod",
        env: { OA_PSIONIC_PREBUILT_DIR: prebuiltDir },
        log: () => {}
      })
      expect(linuxRes.stagedFiles).toEqual([
        "psionic-inkling-serve",
        "inkling-kernels-cuda.ptxb",
        "psionic-qwen4-serve",
        "qwen4-kernels-cuda.ptxb"
      ])

      // 3. Source build without qwen4-build.sh warns and still stages Inkling cleanly
      const fakeRepo = path.join(tmp, "fake-repo")
      const fakePlatform = path.join(fakeRepo, "psionic", "platform")
      const fakeCoaxBin = path.join(tmp, "fake-coax")
      fs.mkdirSync(fakePlatform, { recursive: true })
      fs.mkdirSync(path.join(fakeRepo, "coax", "lib"), { recursive: true })
      fs.writeFileSync(fakeCoaxBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 })
      fs.writeFileSync(path.join(fakePlatform, "inkling-build.sh"), "#!/bin/sh\nexit 0\n", {
        mode: 0o755
      })

      const sourceWarnings: string[] = []
      const srcExec = ((cmd: string, args: ReadonlyArray<string>) => {
        if (cmd === "bash" && args[0]?.endsWith("inkling-build.sh")) {
          const outDir = args[1]!
          fs.mkdirSync(outDir, { recursive: true })
          fs.writeFileSync(path.join(outDir, "psionic-inkling-serve"), makeMachOArm64())
          fs.writeFileSync(path.join(outDir, "inkling-kernels.metal"), "kernel void k() {}\n")
          return ""
        }
        if (cmd === "lipo") return "arm64\n"
        if (cmd === "file") return "Mach-O 64-bit executable arm64\n"
        return ""
      }) as unknown as typeof execFileSync

      const builtWithoutQwen4 = stagePsionic({
        desktopDir,
        repoRoot: fakeRepo,
        target: armTarget,
        channel: "dev",
        env: { OA_PSIONIC_BUILD_FROM_SOURCE: "1", COAX: fakeCoaxBin },
        hostPlatform: "darwin",
        execFileSyncFn: srcExec,
        log: () => {},
        warn: (m) => sourceWarnings.push(m)
      })
      expect(builtWithoutQwen4.source).toBe("built")
      expect(builtWithoutQwen4.stagedFiles).toEqual([
        "psionic-inkling-serve",
        "inkling-kernels.metal"
      ])
      expect(sourceWarnings.some((w) => w.includes("qwen4-build.sh"))).toBe(true)

      // 3b. Source build with vendor/psionic/psionic/platform/qwen4-build.sh stages Qwen4 with zero warnings
      const vendorPlatform = path.join(fakeRepo, "vendor", "psionic", "psionic", "platform")
      fs.mkdirSync(vendorPlatform, { recursive: true })
      fs.writeFileSync(path.join(vendorPlatform, "qwen4-build.sh"), "#!/bin/sh\nexit 0\n", {
        mode: 0o755
      })
      const vendorWarnings: string[] = []
      const vendorSrcExec = ((cmd: string, args: ReadonlyArray<string>) => {
        if (cmd === "bash" && args[0]?.endsWith("inkling-build.sh")) {
          const outDir = args[1]!
          fs.mkdirSync(outDir, { recursive: true })
          fs.writeFileSync(path.join(outDir, "psionic-inkling-serve"), makeMachOArm64())
          fs.writeFileSync(path.join(outDir, "inkling-kernels.metal"), "kernel void k() {}\n")
          return ""
        }
        if (cmd === "bash" && args[0]?.endsWith("qwen4-build.sh")) {
          const outDir = args[1]!
          fs.mkdirSync(outDir, { recursive: true })
          fs.writeFileSync(path.join(outDir, "psionic-qwen4-serve"), makeMachOArm64())
          fs.writeFileSync(path.join(outDir, "qwen4-kernels.metal"), "kernel void q4() {}\n")
          return ""
        }
        if (cmd === "lipo") return "arm64\n"
        if (cmd === "file") return "Mach-O 64-bit executable arm64\n"
        return ""
      }) as unknown as typeof execFileSync

      const builtWithVendorQwen4 = stagePsionic({
        desktopDir,
        repoRoot: fakeRepo,
        target: armTarget,
        channel: "prod",
        env: { OA_PSIONIC_BUILD_FROM_SOURCE: "1", COAX: fakeCoaxBin },
        hostPlatform: "darwin",
        execFileSyncFn: vendorSrcExec,
        log: () => {},
        warn: (m) => vendorWarnings.push(m)
      })
      expect(builtWithVendorQwen4.source).toBe("built")
      expect(builtWithVendorQwen4.warning).toBeNull()
      expect(vendorWarnings).toEqual([])
      expect(builtWithVendorQwen4.stagedFiles).toEqual([
        "psionic-inkling-serve",
        "inkling-kernels.metal",
        "psionic-qwen4-serve",
        "qwen4-kernels.metal"
      ])

      // 4. macOS codesign signs both psionic-inkling-serve and psionic-qwen4-serve
      const signResources = path.join(tmp, "resources-sign")
      fs.mkdirSync(path.join(signResources, "psionic"), { recursive: true })
      fs.writeFileSync(path.join(signResources, "psionic", "psionic-inkling-serve"), makeMachOArm64())
      fs.writeFileSync(path.join(signResources, "psionic", "psionic-qwen4-serve"), makeMachOArm64())
      const signedPaths: string[] = []
      const signOk = await signMacPsionicSidecar(signResources, "-", {
        execFileSyncFn: ((_cmd: string, args: ReadonlyArray<string>) => {
          signedPaths.push(args[args.length - 1]!)
          return Buffer.alloc(0)
        }) as unknown as typeof execFileSync
      })
      expect(signOk).toBe(true)
      expect(signedPaths.map((p) => path.basename(p))).toEqual([
        "psionic-inkling-serve",
        "psionic-qwen4-serve"
      ])
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("discovers psionic-qwen4-serve, kernels, single & 2-shard GGUFs, and mtp/mmproj companions across darwin-arm64, linux-x64, win32-x64, and darwin-x64", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-qwen4-paths-test-"))
    try {
      const resourcesDir = path.join(tmp, "resources")
      const macBinDir = path.join(resourcesDir, "psionic", "darwin-arm64")
      const linuxBinDir = path.join(resourcesDir, "psionic", "linux-x64")
      const winBinDir = path.join(resourcesDir, "psionic", "win32-x64")
      const homeDir = path.join(tmp, "home")
      const modelDir = path.join(homeDir, ".openagents", "models", "qwen4-35b-a3b")

      fs.mkdirSync(macBinDir, { recursive: true })
      fs.mkdirSync(linuxBinDir, { recursive: true })
      fs.mkdirSync(winBinDir, { recursive: true })
      fs.mkdirSync(modelDir, { recursive: true })

      fs.writeFileSync(path.join(macBinDir, "psionic-qwen4-serve"), "#!/bin/sh\nexit 0\n")
      fs.writeFileSync(path.join(macBinDir, "qwen4-kernels.metal"), "// metal kernels\n")
      fs.writeFileSync(path.join(linuxBinDir, "psionic-qwen4-serve"), "#!/bin/sh\nexit 0\n")
      fs.writeFileSync(path.join(linuxBinDir, "qwen4-kernels-cuda.ptxb"), makePtxb())
      fs.writeFileSync(path.join(winBinDir, "psionic-qwen4-serve.exe"), makePeX64())
      fs.writeFileSync(path.join(winBinDir, "qwen4-kernels-cuda.ptxb"), makePtxb())

      // Incomplete 2-shard (only shard 1 present) is NOT marked installed
      fs.writeFileSync(
        path.join(modelDir, "Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf"),
        "GGUF-SHARD-1"
      )
      const incomplete = resolveQwen4LocalPaths({
        resourcesPath: resourcesDir,
        homeDir,
        repoRoot: null,
        platform: "darwin",
        arch: "arm64",
        env: {}
      })
      expect(incomplete.installed).toBe(false)

      // Adding shard 2 + mtp + mmproj marks installed=true, mtpPresent=true, mmprojPresent=true
      fs.writeFileSync(
        path.join(modelDir, "Qwen4-35B-A3B-UD-IQ2_XS-00002-of-00002.gguf"),
        "GGUF-SHARD-2"
      )
      fs.writeFileSync(path.join(modelDir, "mtp-Qwen4-35B-A3B-Q4_K_M.gguf"), "MTP")
      fs.writeFileSync(path.join(modelDir, "mmproj-Qwen4-35B-A3B-BF16.gguf"), "MMPROJ")

      const macResolved = resolveQwen4LocalPaths({
        resourcesPath: resourcesDir,
        homeDir,
        repoRoot: null,
        platform: "darwin",
        arch: "arm64",
        env: {}
      })
      expect(macResolved.supported).toBe(true)
      expect(macResolved.backend).toBe("metal")
      expect(macResolved.installed).toBe(true)
      expect(macResolved.variantId).toBe("qwen4-35b-a3b-iq2xs")
      expect(macResolved.mtpPresent).toBe(true)
      expect(macResolved.mmprojPresent).toBe(true)
      expect(macResolved.binaryPath).toBe(path.join(macBinDir, "psionic-qwen4-serve"))
      expect(macResolved.kernelsPath).toBe(path.join(macBinDir, "qwen4-kernels.metal"))

      const linuxResolved = resolveQwen4LocalPaths({
        resourcesPath: resourcesDir,
        homeDir,
        repoRoot: null,
        platform: "linux",
        arch: "x64",
        env: {}
      })
      expect(linuxResolved.supported).toBe(true)
      expect(linuxResolved.backend).toBe("cuda")
      expect(linuxResolved.installed).toBe(true)
      expect(linuxResolved.kernelsPath).toBe(path.join(linuxBinDir, "qwen4-kernels-cuda.ptxb"))

      const winResolved = resolveQwen4LocalPaths({
        resourcesPath: resourcesDir,
        homeDir,
        repoRoot: null,
        platform: "win32",
        arch: "x64",
        env: {}
      })
      expect(winResolved.supported).toBe(true)
      expect(winResolved.backend).toBe("cuda")
      expect(winResolved.installed).toBe(true)
      expect(winResolved.binaryPath).toBe(path.join(winBinDir, "psionic-qwen4-serve.exe"))

      const intelMacResolved = resolveQwen4LocalPaths({
        resourcesPath: resourcesDir,
        homeDir,
        repoRoot: null,
        platform: "darwin",
        arch: "x64",
        env: {}
      })
      expect(intelMacResolved.supported).toBe(false)
      expect(intelMacResolved.installed).toBe(false)

      // Verify OA_PSIONIC_QWEN4_BIN and OA_PSIONIC_QWEN4_MODEL_PATH overrides
      const customBin = path.join(tmp, "custom-qwen4-bin")
      const customKernels = path.join(tmp, "qwen4-kernels.metal")
      const customModel = path.join(tmp, "my-qwen4.gguf")
      fs.writeFileSync(customBin, "#!/bin/sh\n")
      fs.writeFileSync(customKernels, "// kernels\n")
      fs.writeFileSync(customModel, "GGUF")
      const envOverride = resolveQwen4LocalPaths({
        homeDir,
        repoRoot: null,
        platform: "darwin",
        arch: "arm64",
        env: {
          OA_PSIONIC_QWEN4_BIN: customBin,
          OA_PSIONIC_QWEN4_MODEL_PATH: customModel
        }
      })
      expect(envOverride.installed).toBe(true)
      expect(envOverride.binaryPath).toBe(customBin)
      expect(envOverride.modelPath).toBe(customModel)

      expect(parseQwen4LocalHealthPayload({ status: "ok", engine: "psionic-metal", ctx: 262144 }))
        .toEqual({ ok: true, engine: "psionic-metal", ctx: 262144, model: null })
      expect(
        parseQwen4LocalHealthPayload({
          status: "ok",
          backend: "psionic-metal",
          model: "qwen4-35b-a3b",
          mtp_ready: true,
          vision_ready: true,
          max_ctx: 262144,
          allocated_mb: 22968,
          ple_mmap_mb: 13200
        })
      ).toEqual({
        ok: true,
        engine: "psionic-metal",
        ctx: 262144,
        model: "qwen4-35b-a3b",
        mtpReady: true,
        visionReady: true,
        allocatedMb: 22968,
        pleMmapMb: 13200
      })
      expect(parseQwen4LocalHealthPayload({ ok: true, model: "qwen4-35b-a3b" })).toEqual({
        ok: true,
        engine: null,
        ctx: null,
        model: "qwen4-35b-a3b"
      })
      expect(parseQwen4LocalHealthPayload({ status: "loading" })).toBeNull()
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("spawns Qwen4LocalSupervisor with --mtp / --mmproj flags, polls /health, and enforces 3-way mutual exclusion across Inkling, Ergo, and Qwen4", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-qwen4-mutex-test-"))
    try {
      const homeDir = path.join(tmp, "home")
      const qwenModelDir = path.join(homeDir, ".openagents", "models", "qwen4-35b-a3b")
      fs.mkdirSync(qwenModelDir, { recursive: true })
      const qwenModelPath = path.join(qwenModelDir, "Qwen4-35B-A3B-Q4_K_M.gguf")
      const qwenMtpPath = path.join(qwenModelDir, "mtp-Qwen4-35B-A3B-Q4_K_M.gguf")
      const qwenMmprojPath = path.join(qwenModelDir, "mmproj-Qwen4-35B-A3B-BF16.gguf")
      const qwenKernelsPath = path.join(tmp, "qwen4-kernels.metal")
      const qwenBinPath = path.join(tmp, "psionic-qwen4-serve")
      fs.writeFileSync(qwenModelPath, "GGUF")
      fs.writeFileSync(qwenMtpPath, "MTP")
      fs.writeFileSync(qwenMmprojPath, "MMPROJ")
      fs.writeFileSync(qwenKernelsPath, "// kernels\n")
      fs.writeFileSync(qwenBinPath, "#!/bin/sh\nexit 0\n")

      const qwenArgsLog = path.join(tmp, "qwen-args.jsonl")
      const qwenEnvLog = path.join(tmp, "qwen-env.jsonl")
      const mockSidecarScript = path.join(tmp, "mock-sidecar.mjs")
      fs.writeFileSync(
        mockSidecarScript,
        [
          'import fs from "node:fs";',
          'import http from "node:http";',
          "const args = process.argv.slice(2);",
          'const getFlag = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : ""; };',
          'const port = Number(getFlag("--port"));',
          'const kind = process.env.SIDECAR_KIND || "qwen4";',
          "if (process.env.ARGS_LOG_OUT) {",
          '  fs.appendFileSync(process.env.ARGS_LOG_OUT, JSON.stringify(args) + "\\n");',
          "}",
          "if (process.env.ENV_LOG_OUT) {",
          '  fs.appendFileSync(process.env.ENV_LOG_OUT, JSON.stringify({ QWEN4_PREFIX_CACHE_DIR: process.env.QWEN4_PREFIX_CACHE_DIR || null, QWEN4_REPACK_CACHE_DIR: process.env.QWEN4_REPACK_CACHE_DIR || null }) + "\\n");',
          "}",
          "const server = http.createServer((req, res) => {",
          '  if (req.url === "/health") {',
          '    res.writeHead(200, { "content-type": "application/json" });',
          "    res.end(JSON.stringify({",
          '      ok: true,',
          '      status: "ok",',
          '      engine: "psionic-metal",',
          '      ctx: Number(getFlag("--ctx-size") || getFlag("--ctx") || "32768"),',
          "      lora: false,",
          "      busy: false,",
          "      model: kind,",
          '      lora_file: ""',
          "    }));",
          "    return;",
          "  }",
          "  res.writeHead(404); res.end();",
          "});",
          'server.listen(port, "127.0.0.1");',
          'process.on("SIGTERM", () => { server.close(() => process.exit(0)); });'
        ].join("\n"),
        "utf8"
      )

      const inklingPort = await findFreeLocalPort()
      const ergoPort = await findFreeLocalPort()
      const qwenPort = await findFreeLocalPort()

      const inklingSup = new PsionicProcessSupervisor({
        homeDir,
        runDir: path.join(tmp, "run-inkling"),
        logFilePath: path.join(tmp, "logs", "inkling.log"),
        defaultPort: inklingPort,
        portRangeStart: inklingPort,
        portRangeEnd: inklingPort + 10,
        healthPollMs: 25,
        bootTimeoutMs: 4_000,
        stopTimeoutMs: 1_500,
        env: { ...process.env, SIDECAR_KIND: "inkling" },
        spawnCommand: { command: process.execPath, prefixArgs: [mockSidecarScript] }
      })

      const ergoSup = new ErgoLocalSupervisor({
        homeDir,
        defaultPort: ergoPort,
        healthPollMs: 25,
        bootTimeoutMs: 4_000,
        stopTimeoutMs: 1_500,
        env: { ...process.env, SIDECAR_KIND: "ergo" },
        spawnCommand: { command: process.execPath, prefixArgs: [mockSidecarScript] }
      })

      const qwenSup = new Qwen4LocalSupervisor({
        homeDir,
        repoRoot: null,
        platform: "darwin",
        arch: "arm64",
        defaultPort: qwenPort,
        healthPollMs: 25,
        bootTimeoutMs: 4_000,
        stopTimeoutMs: 1_500,
        totalMemBytes: 128 * 1024 ** 3,
        env: {
          ...process.env,
          OA_PSIONIC_QWEN4_BIN: qwenBinPath,
          OA_PSIONIC_QWEN4_KERNELS: qwenKernelsPath,
          SIDECAR_KIND: "qwen4",
          ARGS_LOG_OUT: qwenArgsLog,
          ENV_LOG_OUT: qwenEnvLog
        },
        spawnCommand: { command: process.execPath, prefixArgs: [mockSidecarScript] }
      })

      const isPortServing = async (url: string): Promise<boolean> =>
        (await probeSidecarHealth(url, {
          timeoutMs: 250,
          parseHealth: (b) => (typeof b === "object" && b !== null ? b : null)
        })) !== null

      const mutex = createDesktopSidecarMutualExclusion({
        psionic: { stopServer: () => inklingSup.stop() },
        localModels: {
          ensureServerBaseUrl: async () => {
            const snap = await inklingSup.ensureReady({
              variantId: "inkling-2-mini",
              modelPath: path.join(tmp, "inkling.gguf"),
              ctxTokens: 32768
            })
            return `${snap.baseUrl}/v1`
          },
          restartServerBaseUrl: async () => {
            const snap = await inklingSup.restartForVariantChange({
              variantId: "inkling-2-mini",
              modelPath: path.join(tmp, "inkling.gguf"),
              ctxTokens: 32768
            })
            return `${snap.baseUrl}/v1`
          }
        },
        ergoLocal: ergoSup,
        qwen4Local: qwenSup
      })

      try {
        // 1. Start Inkling -> Inkling serves on loopback
        const inkUrl = await mutex.ensureServerBaseUrl()
        expect(await isPortServing(inkUrl)).toBe(true)

        // 2. Start Qwen4 (single-flight deduplicated) -> stops Inkling, spawns Qwen4 with --mtp & --mmproj & --ctx-size 262144
        const [qwenUrl1, qwenUrl2] = await Promise.all([
          mutex.ensureQwen4ServerBaseUrl(),
          mutex.ensureQwen4ServerBaseUrl()
        ])
        expect(qwenUrl1).toBe(qwenUrl2)
        expect(await isPortServing(inkUrl)).toBe(false)
        expect(await isPortServing(qwenUrl1)).toBe(true)
        expect(qwenSup.isMtpActive()).toBe(true)
        expect(qwenSup.isVisionReady()).toBe(true)
        expect(qwenSup.getModelDisplayName()).toBe("Qwen4 35B-A3B")

        const argLines = fs.readFileSync(qwenArgsLog, "utf8").trim().split("\n")
        expect(argLines).toHaveLength(1)
        const spawnedArgs = JSON.parse(argLines[0]!) as string[]
        expect(spawnedArgs).toEqual([
          "--model",
          qwenModelPath,
          "--kernels",
          qwenKernelsPath,
          "--host",
          "127.0.0.1",
          "--port",
          String(new URL(qwenUrl1).port),
          "--ctx-size",
          "262144",
          "--max-slots",
          "1",
          "--prefix-slots",
          "4",
          "--local-kv-reserve-percent",
          "35",
          "--auto-prefix-cache",
          "--mtp",
          qwenMtpPath,
          "--mmproj",
          qwenMmprojPath
        ])
        const expectedCacheDir = path.join(homeDir, ".openagents", "cache", "psionic")
        const spawnedEnv = JSON.parse(fs.readFileSync(qwenEnvLog, "utf8").trim().split("\n")[0]!) as {
          QWEN4_PREFIX_CACHE_DIR: string | null
          QWEN4_REPACK_CACHE_DIR: string | null
        }
        expect(spawnedEnv.QWEN4_PREFIX_CACHE_DIR).toBe(expectedCacheDir)
        expect(spawnedEnv.QWEN4_REPACK_CACHE_DIR).toBe(expectedCacheDir)
        expect(fs.existsSync(expectedCacheDir)).toBe(true)

        // 3. Start Ergo -> stops Qwen4, boots Ergo
        const ergoUrl = await mutex.ensureErgoLocalServerBaseUrl()
        expect(await isPortServing(qwenUrl1)).toBe(false)
        expect(await isPortServing(ergoUrl)).toBe(true)

        // 4. Start Inkling again -> stops Ergo, boots Inkling
        const inkUrl2 = await mutex.ensureServerBaseUrl()
        expect(await isPortServing(ergoUrl)).toBe(false)
        expect(await isPortServing(inkUrl2)).toBe(true)
      } finally {
        await Promise.allSettled([inklingSup.stop(), ergoSup.dispose(), qwenSup.dispose()])
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("wires psionic/qwen4-35b-a3b into Desktop models picker, multimodal vision gating, and AuthModeCoordinator local_only fallback", () => {
    expect(QWEN4_LOCAL_MODEL_OPTION_ID).toBe("psionic/qwen4-35b-a3b")
    expect(isPsionicQwen4ModelId("qwen4-35b-a3b")).toBe(true)
    expect(isQwen4LocalModelSelection(QWEN4_LOCAL_MODEL_OPTION_ID)).toBe(true)
    expect(isLocalModelSelection(QWEN4_LOCAL_MODEL_OPTION_ID)).toBe(false)
    expect(shouldBypassCloudAuthForSubmit(QWEN4_LOCAL_MODEL_OPTION_ID)).toBe(true)

    const ref = parseModelRef(QWEN4_LOCAL_MODEL_OPTION_ID)
    expect(ref.providerID).toBe(PSIONIC_PROVIDER_ID)
    expect(ref.id).toBe(PSIONIC_QWEN4_MODEL_ID)

    // Vision attachment gating honors mmproj companion readiness
    expect(
      isTextOnlyModelSelection(QWEN4_LOCAL_MODEL_OPTION_ID, { qwen4VisionReady: true })
    ).toBe(false)
    expect(
      isTextOnlyModelSelection(QWEN4_LOCAL_MODEL_OPTION_ID, { qwen4VisionReady: false })
    ).toBe(true)

    const readyModels = buildDesktopModelsList(null, null, null, null, false, true)
    const qwenReadyOpt = readyModels.find((m) => m.id === QWEN4_LOCAL_MODEL_OPTION_ID)
    expect(qwenReadyOpt).toBeDefined()
    expect(qwenReadyOpt?.local).toBe(true)
    expect(qwenReadyOpt?.ready).toBe(true)
    expect(qwenReadyOpt?.contextLimit).toBe(DEFAULT_QWEN4_CONTEXT_TOKENS)
    expect(qwenReadyOpt?.outputLimit).toBe(DEFAULT_QWEN4_OUTPUT_TOKENS)

    const missingModels = buildDesktopModelsList(null, null, null, null, false, false)
    expect(missingModels.find((m) => m.id === QWEN4_LOCAL_MODEL_OPTION_ID)?.ready).toBe(false)

    // AuthModeCoordinator selects psionic/qwen4-35b-a3b when Qwen4 is the installed local model
    let currentPrefs: DesktopPrefs = {
      ...DEFAULT_DESKTOP_PREFS,
      selectedModel: "google/gemini-4-neon",
      localOnlyMode: false
    }
    let engineModel = currentPrefs.selectedModel
    const fakeBus = {
      primaryWindow: () => null,
      sendToAllRenderers: () => {},
      sendToFocusedRenderer: () => {},
      pushEventToWeb: () => {},
      pushIdeEventToWeb: () => {},
      pushRpcReplyToWeb: () => {},
      pushSubmitAckToWeb: () => {},
      focusWebInput: () => {},
      pushCwdStateToWeb: () => {},
      refreshGitStatusAndPush: async () => ({
        isGitRepo: false,
        cwd: os.tmpdir(),
        branch: "",
        totalAdditions: 0,
        totalDeletions: 0,
        files: []
      }),
      attachWindowListeners: () => {}
    } satisfies DesktopWindowBus

    const fakeRt = {
      get prefs() {
        return currentPrefs
      },
      set prefs(next: DesktopPrefs) {
        currentPrefs = next
      },
      localOnlyMode: false,
      authVerified: false,
      authCheckInFlight: false,
      store: {
        savePrefs: (patch: Partial<DesktopPrefs>) => {
          currentPrefs = { ...currentPrefs, ...patch }
          return currentPrefs
        }
      },
      localModels: {
        hasAnyInstalledVariant: () => false,
        handlePrefsChanged: () => {},
        probeAndPrewarmIfConfigured: async () => {},
        prewarmIfConfigured: () => {},
        ensureProbed: async () => null
      },
      ergoLocal: {
        resolvePaths: () => ({
          supported: true,
          binaryPath: null,
          kernelsPath: null,
          modelDir: null,
          installed: false,
          dsparkPresent: false
        })
      },
      qwen4Local: {
        resolvePaths: () => ({
          supported: true,
          backend: "metal" as const,
          binaryPath: "/bin/psionic-qwen4-serve",
          kernelsPath: "/bin/qwen4-kernels.metal",
          modelDir: "/models/qwen4-35b-a3b",
          modelPath: "/models/qwen4-35b-a3b/Qwen4-35B-A3B-Q4_K_M.gguf",
          variantId: "qwen4-35b-a3b-q4km",
          installed: true,
          mtpPresent: true,
          mtpPath: "/models/qwen4-35b-a3b/mtp-Qwen4-35B-A3B-Q4_K_M.gguf",
          mmprojPresent: true,
          mmprojPath: "/models/qwen4-35b-a3b/mmproj-Qwen4-35B-A3B-BF16.gguf"
        })
      },
      engine: {
        setModel: (m: string) => {
          engineModel = m
        },
        start: async () => {},
        setAccessToken: () => {},
        hydrateJobsForConversation: async () => []
      },
      logger: { info: () => {}, warn: () => {}, error: () => {} }
    } as unknown as DesktopRuntime

    const coordinator = createAuthModeCoordinator({
      ensureRuntime: () => fakeRt,
      windowBus: fakeBus
    })
    const nextPrefs = coordinator.enterLocalOnlyMode()
    expect(nextPrefs.selectedModel).toBe("psionic/qwen4-35b-a3b")
    expect(engineModel).toBe("psionic/qwen4-35b-a3b")
  })

  it("reuses a live owned psionic-qwen4-serve child while /health is busy in single-threaded inference and cancels cleanly on dispose()", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-qwen4-livechild-test-"))
    try {
      const homeDir = path.join(tmp, "home")
      const qwenModelDir = path.join(homeDir, ".openagents", "models", "qwen4-35b-a3b")
      fs.mkdirSync(qwenModelDir, { recursive: true })
      const qwenModelPath = path.join(qwenModelDir, "Qwen4-35B-A3B-Q4_K_M.gguf")
      const qwenKernelsPath = path.join(tmp, "qwen4-kernels.metal")
      const qwenBinPath = path.join(tmp, "psionic-qwen4-serve")
      fs.writeFileSync(qwenModelPath, "GGUF")
      fs.writeFileSync(qwenKernelsPath, "// kernels\n")
      fs.writeFileSync(qwenBinPath, "#!/bin/sh\nexit 0\n")

      const spawnCountFile = path.join(tmp, "spawn-count.txt")
      const stallFlagFile = path.join(tmp, "stall-health.flag")
      const mockBusySidecar = path.join(tmp, "mock-busy-sidecar.mjs")
      fs.writeFileSync(
        mockBusySidecar,
        [
          'import fs from "node:fs";',
          'import http from "node:http";',
          "const args = process.argv.slice(2);",
          'const getFlag = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : ""; };',
          'const port = Number(getFlag("--port"));',
          "const prev = fs.existsSync(process.env.SPAWN_COUNT_FILE) ? Number(fs.readFileSync(process.env.SPAWN_COUNT_FILE, 'utf8')) : 0;",
          "fs.writeFileSync(process.env.SPAWN_COUNT_FILE, String(prev + 1), 'utf8');",
          "const server = http.createServer((req, res) => {",
          '  if (req.url === "/health") {',
          "    if (fs.existsSync(process.env.STALL_FLAG_FILE)) {",
          "      // Simulate single-threaded server blocked in inference beyond 1.5s probe timeout",
          "      return;",
          "    }",
          '    res.writeHead(200, { "content-type": "application/json" });',
          '    res.end(JSON.stringify({ status: "ok", backend: "psionic-metal", max_ctx: 262144, model: "qwen4-35b-a3b", mtp_ready: true, vision_ready: true }));',
          "    return;",
          "  }",
          "  res.writeHead(404); res.end();",
          "});",
          'server.listen(port, "127.0.0.1");',
          'process.on("SIGTERM", () => { server.close(() => process.exit(0)); });'
        ].join("\n"),
        "utf8"
      )

      const qwenPort = await findFreeLocalPort()
      const qwenSup = new Qwen4LocalSupervisor({
        homeDir,
        repoRoot: null,
        platform: "darwin",
        arch: "arm64",
        defaultPort: qwenPort,
        healthPollMs: 25,
        bootTimeoutMs: 4_000,
        stopTimeoutMs: 1_500,
        env: {
          ...process.env,
          OA_PSIONIC_QWEN4_BIN: qwenBinPath,
          OA_PSIONIC_QWEN4_KERNELS: qwenKernelsPath,
          SPAWN_COUNT_FILE: spawnCountFile,
          STALL_FLAG_FILE: stallFlagFile
        },
        spawnCommand: { command: process.execPath, prefixArgs: [mockBusySidecar] }
      })

      try {
        const url1 = await qwenSup.ensureServerBaseUrl()
        expect(url1).toBe(`http://127.0.0.1:${qwenPort}/v1`)
        expect(Number(fs.readFileSync(spawnCountFile, "utf8"))).toBe(1)

        // Now stall /health and call ensureServerBaseUrl() again -> must reuse live owned child immediately!
        fs.writeFileSync(stallFlagFile, "1", "utf8")
        const t0 = Date.now()
        const url2 = await qwenSup.ensureServerBaseUrl()
        const elapsedMs = Date.now() - t0
        expect(url2).toBe(url1)
        expect(elapsedMs).toBeLessThan(500)
        expect(Number(fs.readFileSync(spawnCountFile, "utf8"))).toBe(1)
      } finally {
        await qwenSup.dispose()
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("consumes and strips OA_SMOKE_* env vars once so child processes never inherit smoke flags", async () => {
    const { consumeDesktopSmokeEnv } = await import("../smoke/smokeEnv.ts")
    const fakeEnv: NodeJS.ProcessEnv = {
      PATH: "/usr/bin",
      OA_SMOKE_EXIT: "1",
      OA_SMOKE_QWEN4_LOCAL: "1",
      OA_SMOKE_QWEN4_SCREENSHOT_DIR: "/tmp/shots"
    }
    const snap = consumeDesktopSmokeEnv(fakeEnv)
    expect(snap.exit).toBe(true)
    expect(snap.qwen4Local).toBe(true)
    expect(snap.qwen4ScreenshotDir).toBe("/tmp/shots")
    expect(fakeEnv["OA_SMOKE_EXIT"]).toBeUndefined()
    expect(fakeEnv["OA_SMOKE_QWEN4_LOCAL"]).toBeUndefined()
    expect(fakeEnv["OA_SMOKE_QWEN4_SCREENSHOT_DIR"]).toBeUndefined()
    expect(fakeEnv["PATH"]).toBe("/usr/bin")
  })

  it("parses [psionic-qwen4-status] stderr lines (including 16 GB trunk repack progress) and streams startupPhase/startupDetail live during Qwen4 boot", async () => {
    const { parseQwen4StartupStatusLine } = await import("./qwen4-local.ts")
    expect(
      parseQwen4StartupStatusLine(
        '[psionic-qwen4-status] {"phase":"Compiling Metal 4 shaders…","detail":"Loading qwen4-kernels pipelines"}'
      )
    ).toEqual({
      phase: "Compiling Metal 4 shaders…",
      detail: "Loading qwen4-kernels pipelines"
    })
    expect(
      parseQwen4StartupStatusLine(
        '[psionic-qwen4-status] {"phase":"Repacking 16 GB Q4 trunk…","repack_done_mb":1024,"repack_total_mb":2048}'
      )
    ).toEqual({
      phase: "Repacking 16 GB Q4 trunk…",
      detail: "50% (1024 / 2048 MiB · cached in ~/.openagents/cache/psionic)"
    })
    expect(
      parseQwen4StartupStatusLine(
        '[psionic-qwen4-status] {"phase":"repack","repack_pct":25,"repack_done_mb":3200,"repack_total_mb":12800}'
      )
    ).toEqual({
      phase: "Repacking 16 GB Q4 trunk…",
      detail: "25% (3200 / 12800 MiB · cached in ~/.openagents/cache/psionic)"
    })
    expect(parseQwen4StartupStatusLine("unrelated log line")).toBeNull()

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-qwen4-status-test-"))
    try {
      const homeDir = path.join(tmp, "home")
      const qwenModelDir = path.join(homeDir, ".openagents", "models", "qwen4-35b-a3b")
      fs.mkdirSync(qwenModelDir, { recursive: true })
      const qwenModelPath = path.join(qwenModelDir, "Qwen4-35B-A3B-Q4_K_M.gguf")
      const qwenKernelsPath = path.join(tmp, "qwen4-kernels.metal")
      const qwenBinPath = path.join(tmp, "psionic-qwen4-serve")
      fs.writeFileSync(qwenModelPath, "GGUF")
      fs.writeFileSync(qwenKernelsPath, "// kernels\n")
      fs.writeFileSync(qwenBinPath, "#!/bin/sh\nexit 0\n")

      const mockStatusSidecar = path.join(tmp, "mock-status-sidecar.mjs")
      fs.writeFileSync(
        mockStatusSidecar,
        [
          'import http from "node:http";',
          "const args = process.argv.slice(2);",
          'const getFlag = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : ""; };',
          'const port = Number(getFlag("--port"));',
          'process.stderr.write(\'[psionic-qwen4-status] {"phase":"Loading Qwen4 weights…","detail":"Apple M5 Max"}\\n\');',
          "setTimeout(() => {",
          '  process.stderr.write(\'[psionic-qwen4-status] {"phase":"Preparing GPU weights…","detail":"Packing Q8S HC"}\\n\');',
          "  const server = http.createServer((req, res) => {",
          '    if (req.url === "/health") {',
          '      res.writeHead(200, { "content-type": "application/json" });',
          '      res.end(JSON.stringify({ status: "ok", backend: "psionic-metal", max_ctx: 262144, model: "qwen4-35b-a3b", mtp_ready: true, vision_ready: true }));',
          "      return;",
          "    }",
          "    res.writeHead(404); res.end();",
          "  });",
          '  server.listen(port, "127.0.0.1");',
          '  process.on("SIGTERM", () => { server.close(() => process.exit(0)); });',
          "}, 80);"
        ].join("\n"),
        "utf8"
      )

      const qwenPort = await findFreeLocalPort()
      const qwenSup = new Qwen4LocalSupervisor({
        homeDir,
        repoRoot: null,
        platform: "darwin",
        arch: "arm64",
        defaultPort: qwenPort,
        healthPollMs: 25,
        bootTimeoutMs: 4_000,
        stopTimeoutMs: 1_500,
        env: {
          ...process.env,
          OA_PSIONIC_QWEN4_BIN: qwenBinPath,
          OA_PSIONIC_QWEN4_KERNELS: qwenKernelsPath
        },
        spawnCommand: { command: process.execPath, prefixArgs: [mockStatusSidecar] }
      })

      const observed: Array<string> = []
      qwenSup.onStartupStatusChange((st) => {
        if (st) observed.push(`${st.phase}|${st.detail ?? ""}`)
      })
      try {
        await qwenSup.ensureServerBaseUrl()
        expect(observed.some((s) => s.includes("Loading Qwen4 weights…|Apple M5 Max"))).toBe(true)
        expect(observed.some((s) => s.includes("Preparing GPU weights…|Packing Q8S HC"))).toBe(true)
        expect(qwenSup.getServerSnapshot().startupPhase).toBeNull()
      } finally {
        await qwenSup.dispose()
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("restarts without the companion --mtp when the GGUF already embeds a NextN MTP block, instead of failing Agent Q startup", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-qwen4-embedded-mtp-test-"))
    try {
      const homeDir = path.join(tmp, "home")
      const qwenModelDir = path.join(homeDir, ".openagents", "models", "qwen4-35b-a3b")
      fs.mkdirSync(qwenModelDir, { recursive: true })
      fs.writeFileSync(path.join(qwenModelDir, "Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf"), "GGUF")
      fs.writeFileSync(path.join(qwenModelDir, "Qwen4-35B-A3B-UD-IQ2_XS-00002-of-00002.gguf"), "GGUF")
      fs.writeFileSync(path.join(qwenModelDir, "mtp-Qwen4-35B-A3B-Q4_0.gguf"), "GGUF")
      const qwenKernelsPath = path.join(tmp, "qwen4-kernels-cuda.ptxb")
      const qwenBinPath = path.join(tmp, "psionic-qwen4-serve")
      fs.writeFileSync(qwenKernelsPath, makePtxb())
      fs.writeFileSync(qwenBinPath, "#!/bin/sh\nexit 0\n")

      const argLog = path.join(tmp, "spawn-args.log")
      const mockSidecar = path.join(tmp, "mock-embedded-mtp-sidecar.mjs")
      fs.writeFileSync(
        mockSidecar,
        [
          'import fs from "node:fs";',
          'import http from "node:http";',
          "const args = process.argv.slice(2);",
          `fs.appendFileSync(${JSON.stringify(argLog)}, JSON.stringify(args) + "\\n");`,
          'if (args.includes("--mtp")) {',
          '  process.stderr.write("psionic-qwen4-serve: failed to open session: model already has a NextN MTP block\\n");',
          "  process.exit(1);",
          "}",
          'const port = Number(args[args.indexOf("--port") + 1]);',
          "const server = http.createServer((req, res) => {",
          '  if (req.url === "/health") {',
          '    res.writeHead(200, { "content-type": "application/json" });',
          '    res.end(JSON.stringify({ status: "ok", backend: "psionic-cuda", max_ctx: 8192, model: "qwen4-35b-a3b", mtp_ready: true }));',
          "    return;",
          "  }",
          "  res.writeHead(404); res.end();",
          "});",
          'server.listen(port, "127.0.0.1");',
          'process.on("SIGTERM", () => { server.close(() => process.exit(0)); });'
        ].join("\n"),
        "utf8"
      )

      const warnings: Array<string> = []
      const qwenSup = new Qwen4LocalSupervisor({
        homeDir,
        repoRoot: null,
        platform: "linux",
        arch: "x64",
        defaultPort: await findFreeLocalPort(),
        healthPollMs: 25,
        bootTimeoutMs: 4_000,
        stopTimeoutMs: 1_500,
        env: {
          ...process.env,
          OA_PSIONIC_QWEN4_BIN: qwenBinPath,
          OA_PSIONIC_QWEN4_KERNELS: qwenKernelsPath
        },
        logWarn: (msg) => warnings.push(msg),
        spawnCommand: { command: process.execPath, prefixArgs: [mockSidecar] }
      })
      try {
        await qwenSup.ensureServerBaseUrl()
        const snapshot = qwenSup.getServerSnapshot()
        expect(snapshot.state).toBe("ready")
        expect(snapshot.error).toBeNull()
        expect(snapshot.mtpActive).toBe(true)
        const spawns = fs
          .readFileSync(argLog, "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l) as Array<string>)
        expect(spawns).toHaveLength(2)
        expect(spawns[0]).toContain("--mtp")
        expect(spawns[1]).not.toContain("--mtp")
        expect(warnings.some((w) => w.includes("already embeds an MTP block"))).toBe(true)

        // A restart (e.g. the banner's Retry) goes straight to the working arguments.
        await qwenSup.restartServerBaseUrl()
        const after = fs.readFileSync(argLog, "utf8").trim().split("\n")
        expect(after).toHaveLength(3)
        expect(JSON.parse(after[2]!) as Array<string>).not.toContain("--mtp")
      } finally {
        await qwenSup.dispose()
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("runs background prefix prewarm (/v1/prefix/prewarm -> 404 fallback), aborts prewarm on ensureServerBaseUrl(), and forwards <= 64 KB workspace context (#14357)", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-qwen4-prewarm-sup-test-"))
    try {
      const homeDir = path.join(tmp, "home")
      const qwenModelDir = path.join(homeDir, ".openagents", "models", "qwen4-35b-a3b")
      fs.mkdirSync(qwenModelDir, { recursive: true })
      const qwenModelPath = path.join(qwenModelDir, "Qwen4-35B-A3B-Q4_K_M.gguf")
      const qwenKernelsPath = path.join(tmp, "qwen4-kernels.metal")
      const qwenBinPath = path.join(tmp, "psionic-qwen4-serve")
      fs.writeFileSync(qwenModelPath, "GGUF")
      fs.writeFileSync(qwenKernelsPath, "// kernels\n")
      fs.writeFileSync(qwenBinPath, "#!/bin/sh\nexit 0\n")

      const seenRequestsPath = path.join(tmp, "seen-requests.jsonl")
      const stallPrewarmFlag = path.join(tmp, "stall-prewarm.flag")
      const abortedFlagPath = path.join(tmp, "prewarm-aborted.flag")
      const mockPrewarmSidecar = path.join(tmp, "mock-prewarm-sidecar.mjs")
      fs.writeFileSync(
        mockPrewarmSidecar,
        [
          'import fs from "node:fs";',
          'import http from "node:http";',
          "const args = process.argv.slice(2);",
          'const getFlag = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : ""; };',
          'const port = Number(getFlag("--port"));',
          "const server = http.createServer(async (req, res) => {",
          '  if (req.url === "/health") {',
          '    res.writeHead(200, { "content-type": "application/json" });',
          '    res.end(JSON.stringify({ status: "ok", backend: "psionic-metal", max_ctx: 262144, model: "qwen4-35b-a3b" }));',
          "    return;",
          "  }",
          "  const chunks = [];",
          "  for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));",
          '  const bodyStr = Buffer.concat(chunks).toString("utf8");',
          '  fs.appendFileSync(process.env.SEEN_REQ_FILE, JSON.stringify({ url: req.url, bytes: Buffer.byteLength(bodyStr, "utf8") }) + "\\n");',
          '  if (req.url === "/v1/prefix/prewarm") {',
          "    if (fs.existsSync(process.env.STALL_PREWARM_FLAG)) {",
          '      res.on("close", () => fs.writeFileSync(process.env.ABORTED_FLAG_FILE, "1", "utf8"));',
          "      return;",
          "    }",
          "    res.writeHead(404); res.end();",
          "    return;",
          "  }",
          '  if (req.url === "/v1/chat/completions") {',
          '    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });',
          '    res.write(\'data: {"id":"w1","object":"chat.completion.chunk","created":1,"model":"qwen4-35b-a3b","choices":[{"index":0,"delta":{"content":"."},"finish_reason":"length"}]}\\n\\n\');',
          '    res.write("data: [DONE]\\n\\n");',
          "    res.end();",
          "    return;",
          "  }",
          '  if (req.url === "/v1/workspace-context") {',
          '    res.writeHead(200, { "content-type": "application/json" });',
          '    res.end(JSON.stringify({ ok: true }));',
          "    return;",
          "  }",
          "  res.writeHead(404); res.end();",
          "});",
          'server.listen(port, "127.0.0.1");',
          'process.on("SIGTERM", () => { server.close(() => process.exit(0)); });'
        ].join("\n"),
        "utf8"
      )

      const qwenPort = await findFreeLocalPort()
      const qwenSup = new Qwen4LocalSupervisor({
        homeDir,
        repoRoot: null,
        platform: "darwin",
        arch: "arm64",
        defaultPort: qwenPort,
        healthPollMs: 25,
        bootTimeoutMs: 4_000,
        stopTimeoutMs: 1_500,
        env: {
          ...process.env,
          OA_PSIONIC_QWEN4_BIN: qwenBinPath,
          OA_PSIONIC_QWEN4_KERNELS: qwenKernelsPath,
          SEEN_REQ_FILE: seenRequestsPath,
          STALL_PREWARM_FLAG: stallPrewarmFlag,
          ABORTED_FLAG_FILE: abortedFlagPath
        },
        spawnCommand: { command: process.execPath, prefixArgs: [mockPrewarmSidecar] }
      })

      try {
        // 1. prewarm() boots sidecar and falls back cleanly from 404 /v1/prefix/prewarm to max_tokens=1 /v1/chat/completions
        const warmUrl = await qwenSup.prewarm()
        expect(warmUrl).toBe(`http://127.0.0.1:${qwenPort}/v1`)
        await qwenSup.waitForPrewarmIdle()
        const seen1 = fs
          .readFileSync(seenRequestsPath, "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l) as { url: string; bytes: number })
        expect(seen1.map((s) => s.url)).toEqual(["/v1/prefix/prewarm", "/v1/chat/completions"])

        // 2. pushWorkspaceContext forwards bounded <= 64 KB payload
        const pushed = await qwenSup.pushWorkspaceContext([
          {
            path: "src/engine.ts",
            action: "edit",
            content: `export const DATA = "${"a".repeat(80_000)}"`
          }
        ])
        expect(pushed).toBe(true)
        const seen2 = fs
          .readFileSync(seenRequestsPath, "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l) as { url: string; bytes: number })
        const wsReq = seen2.find((s) => s.url === "/v1/workspace-context")
        expect(wsReq).toBeDefined()
        expect(wsReq!.bytes).toBeLessThanOrEqual(64 * 1024)

        // 3. Stalled prewarm is immediately aborted when ensureServerBaseUrl() is called for a real user turn!
        fs.writeFileSync(stallPrewarmFlag, "1", "utf8")
        const stalledPromise = qwenSup.prewarmPrefixSnapshot({ timeoutMs: 10_000 })
        await new Promise((r) => setTimeout(r, 60))
        await qwenSup.ensureServerBaseUrl()
        expect(await stalledPromise).toBe(false)
        for (let i = 0; i < 20 && !fs.existsSync(abortedFlagPath); i++) {
          await new Promise((r) => setTimeout(r, 20))
        }
        expect(fs.existsSync(abortedFlagPath)).toBe(true)
      } finally {
        await qwenSup.dispose()
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("detects embedded NextN MTP blocks in GGUF v3 headers upfront and boots in 1 pass without companion --mtp (#14485)", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-qwen4-gguf-header-mtp-"))
    try {
      // Build a spec-valid GGUF v3 header containing general.architecture="qwen4exp" and qwen4exp.nextn_predict_layers=1
      const buildGgufWithNextN = (nextnLayers: number): Buffer => {
        const parts: Buffer[] = []
        const head = Buffer.alloc(24)
        head.write("GGUF", 0, 4, "ascii")
        head.writeUInt32LE(3, 4) // version 3
        head.writeBigUInt64LE(0n, 8) // tensor_count = 0
        head.writeBigUInt64LE(2n, 16) // metadata_kv_count = 2
        parts.push(head)

        const writeKvStr = (key: string, val: string) => {
          const kb = Buffer.from(key, "utf8")
          const vb = Buffer.from(val, "utf8")
          const b = Buffer.alloc(8 + kb.length + 4 + 8 + vb.length)
          b.writeBigUInt64LE(BigInt(kb.length), 0)
          kb.copy(b, 8)
          b.writeUInt32LE(8, 8 + kb.length) // GGUF_TYPE_STRING
          b.writeBigUInt64LE(BigInt(vb.length), 12 + kb.length)
          vb.copy(b, 20 + kb.length)
          parts.push(b)
        }
        const writeKvU32 = (key: string, val: number) => {
          const kb = Buffer.from(key, "utf8")
          const b = Buffer.alloc(8 + kb.length + 4 + 4)
          b.writeBigUInt64LE(BigInt(kb.length), 0)
          kb.copy(b, 8)
          b.writeUInt32LE(4, 8 + kb.length) // GGUF_TYPE_UINT32
          b.writeUInt32LE(val, 12 + kb.length)
          parts.push(b)
        }

        writeKvStr("general.architecture", "qwen4exp")
        writeKvU32("qwen4exp.nextn_predict_layers", nextnLayers)
        return Buffer.concat(parts)
      }

      const homeDir = path.join(tmp, "home")
      const qwenModelDir = path.join(homeDir, ".openagents", "models", "qwen4-35b-a3b")
      fs.mkdirSync(qwenModelDir, { recursive: true })
      const shard1 = path.join(qwenModelDir, "Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf")
      const shard2 = path.join(qwenModelDir, "Qwen4-35B-A3B-UD-IQ2_XS-00002-of-00002.gguf")
      fs.writeFileSync(shard1, buildGgufWithNextN(1))
      fs.writeFileSync(shard2, "GGUF")
      fs.writeFileSync(path.join(qwenModelDir, "mtp-Qwen4-35B-A3B-Q4_0.gguf"), buildGgufWithNextN(0))

      const qwenKernelsPath = path.join(tmp, "qwen4-kernels-cuda.ptxb")
      const qwenBinPath = path.join(tmp, "psionic-qwen4-serve")
      fs.writeFileSync(qwenKernelsPath, makePtxb())
      fs.writeFileSync(qwenBinPath, "#!/bin/sh\nexit 0\n")

      const argLog = path.join(tmp, "spawn-args.log")
      const mockSidecar = path.join(tmp, "mock-upfront-mtp.mjs")
      fs.writeFileSync(
        mockSidecar,
        [
          'import fs from "node:fs";',
          'import http from "node:http";',
          "const args = process.argv.slice(2);",
          `fs.appendFileSync(${JSON.stringify(argLog)}, JSON.stringify(args) + "\\n");`,
          'if (args.includes("--mtp")) { process.exit(1); }',
          'const port = Number(args[args.indexOf("--port") + 1]);',
          "const server = http.createServer((req, res) => {",
          '  if (req.url === "/health") {',
          '    res.writeHead(200, { "content-type": "application/json" });',
          '    res.end(JSON.stringify({ status: "ok", backend: "psionic-cuda", max_ctx: 32768, model: "qwen4-35b-a3b", mtp_ready: true }));',
          "    return;",
          "  }",
          "  res.writeHead(404); res.end();",
          "});",
          'server.listen(port, "127.0.0.1");',
          'process.on("SIGTERM", () => { server.close(() => process.exit(0)); });'
        ].join("\n"),
        "utf8"
      )

      const infos: string[] = []
      const qwenSup = new Qwen4LocalSupervisor({
        homeDir,
        repoRoot: null,
        platform: "linux",
        arch: "x64",
        defaultPort: await findFreeLocalPort(),
        healthPollMs: 25,
        bootTimeoutMs: 4_000,
        stopTimeoutMs: 1_500,
        env: {
          ...process.env,
          OA_PSIONIC_QWEN4_BIN: qwenBinPath,
          OA_PSIONIC_QWEN4_KERNELS: qwenKernelsPath
        },
        logInfo: (msg) => infos.push(msg),
        spawnCommand: { command: process.execPath, prefixArgs: [mockSidecar] }
      })
      try {
        await qwenSup.ensureServerBaseUrl()
        const spawns = fs
          .readFileSync(argLog, "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l) as string[])
        // Single pass boot — zero failed --mtp retry!
        expect(spawns).toHaveLength(1)
        expect(spawns[0]).not.toContain("--mtp")
        expect(spawns[0]).toContain("--max-slots")
        expect(spawns[0]![spawns[0]!.indexOf("--max-slots") + 1]).toBe("1")
        expect(spawns[0]).toContain("--prefix-slots")
        expect(spawns[0]![spawns[0]!.indexOf("--prefix-slots") + 1]).toBe("4")
        expect(spawns[0]).toContain("--auto-prefix-cache")
        expect(qwenSup.isMtpActive()).toBe(true)
        expect(infos.some((m) => m.includes("already embeds a NextN MTP block"))).toBe(true)
      } finally {
        await qwenSup.dispose()
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("persists Snapshot A as prefix-<sha256>.bin on Launch 1, mmaps via --prefix-snapshot-load on cold Launch 2, and invalidates cleanly on tool/model change (#14645)", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-qwen4-snapshot-a-mmap-"))
    try {
      const homeDir = path.join(tmp, "home")
      const qwenModelDir = path.join(homeDir, ".openagents", "models", "qwen4-35b-a3b")
      fs.mkdirSync(qwenModelDir, { recursive: true })
      const qwenModelPath = path.join(qwenModelDir, "qwen4-35b-a3b-q4_k_m.gguf")
      fs.writeFileSync(qwenModelPath, "GGUF-model-v1-bytes", "utf8")

      const qwenBinPath = path.join(tmp, "psionic-qwen4-serve")
      const qwenKernelsPath = path.join(tmp, "qwen4-kernels.metal")
      fs.writeFileSync(qwenBinPath, "#!/bin/sh\nexit 0\n", { mode: 0o755 })
      fs.writeFileSync(qwenKernelsPath, "// metal kernels\n", "utf8")

      const argLog = path.join(tmp, "snapshot-spawn-args.jsonl")
      const prewarmLog = path.join(tmp, "snapshot-prewarm-reqs.jsonl")
      const mockSidecar = path.join(tmp, "mock-snapshot-a-sidecar.cjs")
      fs.writeFileSync(
        mockSidecar,
        [
          'const fs = require("node:fs");',
          'const path = require("node:path");',
          'const http = require("node:http");',
          "const args = process.argv.slice(2);",
          `fs.appendFileSync(${JSON.stringify(argLog)}, JSON.stringify(args) + "\\n");`,
          'const port = Number(args[args.indexOf("--port") + 1]);',
          'const cacheDir = process.env.QWEN4_PREFIX_CACHE_DIR;',
          "const server = http.createServer((req, res) => {",
          '  if (req.url === "/health") {',
          '    res.writeHead(200, { "content-type": "application/json" });',
          '    res.end(JSON.stringify({ status: "ok", backend: "psionic-metal", max_ctx: 262144, model: "qwen4-35b-a3b", mtp_ready: true }));',
          "    return;",
          "  }",
          '  if (req.url === "/v1/prefix/prewarm") {',
          "    const chunks = [];",
          '    req.on("data", (c) => chunks.push(c));',
          '    req.on("end", () => {',
          '      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));',
          `      fs.appendFileSync(${JSON.stringify(prewarmLog)}, JSON.stringify(body) + "\\n");`,
          "      if (cacheDir) {",
          "        fs.mkdirSync(cacheDir, { recursive: true });",
          "        const snapBuf = Buffer.alloc(128, 0x41);",
          '        snapBuf.write("QW4PMMAP", 0, 8, "ascii");',
          '        fs.writeFileSync(path.join(cacheDir, "prefix-latest.q4p"), snapBuf);',
          "      }",
          '      res.writeHead(200, { "content-type": "application/json" });',
          '      res.end(JSON.stringify({ ok: true, prewarmed_tokens: 2840 }));',
          "    });",
          "    return;",
          "  }",
          "  res.writeHead(404); res.end();",
          "});",
          'server.listen(port, "127.0.0.1");',
          'process.on("SIGTERM", () => { server.close(() => process.exit(0)); });'
        ].join("\n"),
        "utf8"
      )

      let currentTools: Array<Record<string, unknown>> = [
        {
          type: "function",
          function: {
            name: "read",
            description: "Read file v1",
            parameters: {
              type: "object",
              properties: { path: { type: "string" } },
              required: ["path"]
            }
          }
        }
      ]

      const makeSup = async () =>
        new Qwen4LocalSupervisor({
          homeDir,
          repoRoot: null,
          platform: "darwin",
          arch: "arm64",
          defaultPort: await findFreeLocalPort(),
          healthPollMs: 25,
          bootTimeoutMs: 4_000,
          stopTimeoutMs: 1_500,
          getPrewarmCwd: () => "/tmp/oa-ws",
          getPrewarmPayload: () => ({
            systemPrompt: "Static coding system prompt v1",
            tools: currentTools,
            reasoningEffort: "medium"
          }),
          env: {
            ...process.env,
            OA_PSIONIC_QWEN4_BIN: qwenBinPath,
            OA_PSIONIC_QWEN4_KERNELS: qwenKernelsPath
          },
          spawnCommand: { command: process.execPath, prefixArgs: [mockSidecar] }
        })

      // Launch 1: Cold start with empty cache -> spawns without `--prefix-snapshot-load`,
      // runs `/v1/prefix/prewarm` (`system_only: true`), and promotes `prefix-<sha256>.bin`!
      const sup1 = await makeSup()
      let sha1 = ""
      let binPath1 = ""
      try {
        await sup1.prewarm()
        await sup1.waitForPrewarmIdle()

        const spawns1 = fs
          .readFileSync(argLog, "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l) as string[])
        expect(spawns1).toHaveLength(1)
        expect(spawns1[0]).not.toContain("--prefix-snapshot-load")

        const prewarms1 = fs
          .readFileSync(prewarmLog, "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l) as Record<string, unknown>)
        expect(prewarms1).toHaveLength(1)
        expect(prewarms1[0]!["system_only"]).toBe(true)
        expect(prewarms1[0]!["reasoning_effort"]).toBe("high")
        expect(Array.isArray(prewarms1[0]!["tools"])).toBe(true)

        sha1 = sup1.getLastSnapshotASha256() ?? ""
        binPath1 = sup1.getLastLoadedSnapshotAPath() ?? ""
        expect(sha1).toMatch(/^[0-9a-f]{64}$/)
        expect(path.basename(binPath1)).toBe(`prefix-${sha1}.bin`)
        expect(fs.existsSync(binPath1)).toBe(true)

        // Simulate multi-turn chat overwriting `prefix-latest.q4p` with non-system turns —
        // `prefix-<sha256>.bin` remains untouched on disk for Launch 2!
        const cacheDir = sup1.getPrefixCacheDir()
        fs.writeFileSync(path.join(cacheDir, "prefix-latest.q4p"), "corrupted-or-overwritten", "utf8")
      } finally {
        await sup1.dispose()
      }

      // Launch 2: Cold supervisor boot -> passes `--prefix-snapshot-load .../prefix-<sha256>.bin`
      // and skips redundant HTTP `/v1/prefix/prewarm`!
      const sup2 = await makeSup()
      try {
        await sup2.prewarm()
        await sup2.waitForPrewarmIdle()

        const spawns2 = fs
          .readFileSync(argLog, "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l) as string[])
        expect(spawns2).toHaveLength(2)
        const loadIdx = spawns2[1]!.indexOf("--prefix-snapshot-load")
        expect(loadIdx).toBeGreaterThan(0)
        expect(spawns2[1]![loadIdx + 1]).toBe(binPath1)
        expect(spawns2[1]).not.toContain("--auto-prefix-cache")

        // Zero redundant HTTP prewarm calls on Launch 2!
        const prewarms2 = fs
          .readFileSync(prewarmLog, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
        expect(prewarms2).toHaveLength(1)
      } finally {
        await sup2.dispose()
      }

      // Launch 3: Tool schema changes -> old `binPath1` is NOT loaded at boot (`--prefix-snapshot-load` omitted)
      // and new `prefix-<sha2>.bin` is materialized!
      currentTools = [
        {
          type: "function",
          function: {
            name: "read",
            description: "Read file v2 with extra offset parameter",
            parameters: {
              type: "object",
              properties: {
                path: { type: "string" },
                offset: { type: "integer" }
              },
              required: ["path"]
            }
          }
        }
      ]
      const sup3 = await makeSup()
      try {
        await sup3.prewarm()
        await sup3.waitForPrewarmIdle()

        const spawns3 = fs
          .readFileSync(argLog, "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l) as string[])
        expect(spawns3).toHaveLength(3)
        expect(spawns3[2]).not.toContain("--prefix-snapshot-load")

        const sha3 = sup3.getLastSnapshotASha256() ?? ""
        expect(sha3).toMatch(/^[0-9a-f]{64}$/)
        expect(sha3).not.toBe(sha1)
      } finally {
        await sup3.dispose()
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
