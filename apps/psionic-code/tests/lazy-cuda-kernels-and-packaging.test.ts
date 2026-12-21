import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import zlib from "node:zlib"
import { describe, expect, it } from "vitest"
import {
  PSIONIC_CUDA_KERNEL_ASSETS,
  ensurePsionicCudaKernel,
  ensurePsionicReleaseBinaries,
  kernelKindForEngineBinary,
  resolveLocalCudaKernelPath,
  type PsionicCudaKernelKind
} from "@openagentsinc/agent/sidecars/binaryResolver.ts"
import {
  MISTRAL_5_NANO_MXFP4_VARIANT,
  MUSE_GLIMMER_1_5_Q4K_VARIANT,
  QWEN4_35B_A3B_Q4KM,
  type PsionicHardwareSelectionReport
} from "@openagentsinc/agent/sidecars/catalog.ts"
import {
  MISTRAL_5_NANO_MODEL_PACK,
  MUSE_GLIMMER_1_5_MODEL_PACK,
  PQ4A_MODEL_PACK,
  buildPlannedPack
} from "@openagentsinc/agent/sidecars/modelPacks.ts"
import {
  LAZY_CUDA_KERNEL_FILES,
  PLATFORM_TARGETS,
  assertPlatformPackageExcludesLazyCudaKernels,
  isLazyCudaKernelFile
} from "../scripts/build-npm.ts"
import {
  ensureLocalPsionicServer,
  stopManagedPsionicServers,
  type InstalledLocalPsionicModel
} from "../src/chat/localPsionic.ts"
import { formatHelp } from "../src/cliArgs.ts"
import { isCloudFeatureEnabled } from "../src/features.ts"
import { installPlannedPack } from "../src/modes/setup/typesAndProgress.ts"
import { runFirstRunOnboarding } from "../src/modes/setupCli.ts"

function sha256Hex(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex")
}

async function withHttpFixtureServer(
  routes: Readonly<Record<string, Buffer>>,
  fn: (ctx: { readonly baseUrl: string; readonly requests: string[] }) => Promise<void>
): Promise<void> {
  const requests: string[] = []
  const server = http.createServer((req, res) => {
    const reqPath = req.url ?? "/"
    requests.push(reqPath)
    const body = routes[reqPath]
    if (!body) {
      res.writeHead(404, { "content-type": "text/plain" })
      res.end("not found")
      return
    }
    res.writeHead(200, {
      "content-type": "application/octet-stream",
      "content-length": String(body.byteLength)
    })
    res.end(body)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const { port } = server.address() as AddressInfo
  try {
    await fn({ baseUrl: `http://127.0.0.1:${port}`, requests })
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

function buildTarGzFixture(files: Readonly<Record<string, Buffer>>): Buffer {
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-ptxb-tar-stage-"))
  const outTgz = path.join(stageDir, "fixture.tar.gz")
  const contentDir = path.join(stageDir, "content")
  fs.mkdirSync(contentDir, { recursive: true })
  try {
    const names = Object.keys(files)
    for (const [name, buf] of Object.entries(files)) {
      fs.writeFileSync(path.join(contentDir, name), buf)
    }
    execFileSync("tar", ["-C", contentDir, "-czf", outTgz, ...names], { stdio: "pipe" })
    return fs.readFileSync(outTgz)
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true })
  }
}

function makeLinuxCudaHw(): PsionicHardwareSelectionReport {
  return {
    platform: "linux",
    arch: "x64",
    backend: "cuda",
    systemRamGB: 64,
    systemRamMB: 65_536,
    workingSetMB: 49_152,
    gpuVramTotalGB: 24,
    gpuVramTotalMB: 24_576,
    gpuVramFreeMB: 22_000,
    freeDiskBytes: 200 * 1024 ** 3,
    unifiedMemory: false
  }
}

describe("Lazy CUDA kernel delivery & lean base npm packaging (#14990)", () => {
  it("excludes all *.ptxb CUDA kernel blobs from every base platform npm package while keeping lightweight serve binaries", () => {
    expect(LAZY_CUDA_KERNEL_FILES).toEqual([
      "qwen4-kernels-cuda.ptxb",
      "glimmer-kernels-cuda.ptxb",
      "nemochonk-kernels-cuda.ptxb"
    ])
    expect(isLazyCudaKernelFile("qwen4-kernels-cuda.ptxb")).toBe(true)
    expect(isLazyCudaKernelFile("qwen4-kernels.metal")).toBe(false)
    expect(isLazyCudaKernelFile("psionic-qwen4-serve")).toBe(false)

    for (const target of PLATFORM_TARGETS) {
      const allStaged = [...target.nativeFiles, ...target.optionalNativeFiles]
      const bundledPtxb = allStaged.filter((file) => isLazyCudaKernelFile(file))
      expect(bundledPtxb, `${target.npmName} must not bundle *.ptxb`).toEqual([])
    }

    const linuxX64 = PLATFORM_TARGETS.find((t) => t.slug === "linux-x64")!
    expect(linuxX64.nativeFiles).toContain("openagents-swarm")
    expect(linuxX64.nativeFiles).toContain("psionic-qwen4-serve")
    expect(linuxX64.nativeFiles).toContain("psionic-nemochonk-serve")
    expect(linuxX64.nativeFiles).toContain("psionic-glimmer-serve")

    const darwinArm64 = PLATFORM_TARGETS.find((t) => t.slug === "darwin-arm64")!
    expect(darwinArm64.nativeFiles).toContain("qwen4-kernels.metal")
    expect(darwinArm64.nativeFiles).toContain("glimmer-kernels.metal")
    expect(darwinArm64.nativeFiles).toContain("nemochonk-kernels.metal")

    // Guard helper passes on clean bin/ and throws if a .ptxb file is placed in bin/
    const tmpPkg = fs.mkdtempSync(path.join(os.tmpdir(), "oa-npm-pkg-guard-"))
    try {
      const binDir = path.join(tmpPkg, "bin")
      fs.mkdirSync(binDir, { recursive: true })
      fs.writeFileSync(path.join(binDir, "psionic-code"), "bin")
      fs.writeFileSync(path.join(binDir, "psionic-qwen4-serve"), "serve")
      expect(() => assertPlatformPackageExcludesLazyCudaKernels(tmpPkg)).not.toThrow()

      fs.writeFileSync(path.join(binDir, "qwen4-kernels-cuda.ptxb"), "PSPTX1")
      expect(() => assertPlatformPackageExcludesLazyCudaKernels(tmpPkg)).toThrow(
        /qwen4-kernels-cuda\.ptxb/
      )
    } finally {
      fs.rmSync(tmpPkg, { recursive: true, force: true })
    }

    // Combined pinned CUDA kernel savings exceed 300 MiB on linux-x64
    const combinedBytes = (Object.keys(PSIONIC_CUDA_KERNEL_ASSETS) as PsionicCudaKernelKind[]).reduce(
      (sum, kind) => sum + (PSIONIC_CUDA_KERNEL_ASSETS[kind].uncompressedBytesByPlatform["linux-x64"] ?? 0),
      0
    )
    expect(combinedBytes).toBeGreaterThan(300 * 1024 * 1024)
    expect(kernelKindForEngineBinary("psionic-qwen4-serve")).toBe("pq4a")
    expect(kernelKindForEngineBinary("psionic-glimmer-serve.exe")).toBe("glimmer")
    expect(kernelKindForEngineBinary("psionic-nemochonk-serve")).toBe("nemochonk")
    expect(kernelKindForEngineBinary("psionic-decision-serve")).toBeUndefined()
  })

  it("lazily downloads, SHA-256 verifies, selectively extracts, and caches exact per-model CUDA kernels from a local HTTP fixture", async () => {
    const pq4aBytes = Buffer.from("PSPTX1-qwen4-kernel-payload-v049")
    const glimmerBytes = Buffer.from("PSPTX1-glimmer-kernel-payload-v049")
    const nemoBytes = Buffer.from("PSPTX1-nemochonk-kernel-payload-v049")
    const bundleTgz = buildTarGzFixture({
      "qwen4-kernels-cuda.ptxb": pq4aBytes,
      "glimmer-kernels-cuda.ptxb": glimmerBytes,
      "nemochonk-kernels-cuda.ptxb": nemoBytes,
      "psionic-qwen4-serve": Buffer.from("serve-bin")
    })
    const bundleSha = sha256Hex(bundleTgz)
    const glimmerGz = zlib.gzipSync(glimmerBytes)
    const glimmerGzSha = sha256Hex(glimmerGz)

    const bundleName = "psionic-sidecar-test-linux-x64.tar.gz"
    const standaloneName = "glimmer-kernels-cuda-test-linux-x64.ptxb.gz"

    await withHttpFixtureServer(
      {
        [`/${bundleName}`]: bundleTgz,
        [`/${standaloneName}`]: glimmerGz
      },
      async ({ baseUrl, requests }) => {
        const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "oa-lazy-kernel-home-"))
        try {
          // 1. Non-CUDA darwin returns immediately with 0 HTTP requests
          const macRes = await ensurePsionicCudaKernel("pq4a", {
            homeDir: tmpHome,
            platform: "darwin",
            arch: "arm64",
            env: { OA_PSIONIC_RELEASE_BASE_URL: baseUrl }
          })
          expect(macRes).toEqual({
            installed: true,
            downloaded: false,
            kernelsPath: null,
            source: "not-needed"
          })
          expect(requests).toHaveLength(0)

          // 2. Selective extraction from release tarball: requesting pq4a installs ONLY qwen4-kernels-cuda.ptxb
          const progressMsgs: string[] = []
          const pq4aRes = await ensurePsionicCudaKernel("pq4a", {
            homeDir: tmpHome,
            platform: "linux",
            arch: "x64",
            env: { OA_PSIONIC_RELEASE_BASE_URL: baseUrl },
            onProgress: (m) => progressMsgs.push(m),
            releaseOverride: {
              tag: "v0.4.9-test",
              bundleAsset: { filename: bundleName, sha256: bundleSha },
              kernelSha256: sha256Hex(pq4aBytes)
            }
          })
          const expectedPq4aPath = path.join(tmpHome, ".openagents", "bin", "qwen4-kernels-cuda.ptxb")
          expect(pq4aRes).toEqual({
            installed: true,
            downloaded: true,
            kernelsPath: expectedPq4aPath,
            source: "release-bundle"
          })
          expect(fs.readFileSync(expectedPq4aPath)).toEqual(pq4aBytes)
          expect(
            fs.existsSync(path.join(tmpHome, ".openagents", "bin", "glimmer-kernels-cuda.ptxb"))
          ).toBe(false)
          expect(
            fs.existsSync(path.join(tmpHome, ".openagents", "bin", "nemochonk-kernels-cuda.ptxb"))
          ).toBe(false)
          expect(progressMsgs.some((m) => m.includes("qwen4-kernels-cuda.ptxb"))).toBe(true)
          expect(requests).toEqual([`/${bundleName}`])

          // 3. Cache hit on second call -> 0 additional HTTP requests!
          const cachedRes = await ensurePsionicCudaKernel("pq4a", {
            homeDir: tmpHome,
            platform: "linux",
            arch: "x64",
            env: { OA_PSIONIC_RELEASE_BASE_URL: baseUrl },
            releaseOverride: {
              tag: "v0.4.9-test",
              bundleAsset: { filename: bundleName, sha256: bundleSha },
              kernelSha256: sha256Hex(pq4aBytes)
            }
          })
          expect(cachedRes).toEqual({
            installed: true,
            downloaded: false,
            kernelsPath: expectedPq4aPath,
            source: "local-cache"
          })
          expect(requests).toEqual([`/${bundleName}`])

          // 4. Standalone per-model .ptxb.gz asset download for glimmer
          const glimmerRes = await ensurePsionicCudaKernel("glimmer", {
            homeDir: tmpHome,
            platform: "linux",
            arch: "x64",
            env: { OA_PSIONIC_RELEASE_BASE_URL: baseUrl },
            releaseOverride: {
              tag: "v0.4.9-test",
              kernelSha256: sha256Hex(glimmerBytes),
              standaloneAsset: {
                filename: standaloneName,
                sha256: glimmerGzSha,
                gzip: true
              }
            }
          })
          const expectedGlimmerPath = path.join(
            tmpHome,
            ".openagents",
            "bin",
            "glimmer-kernels-cuda.ptxb"
          )
          expect(glimmerRes).toEqual({
            installed: true,
            downloaded: true,
            kernelsPath: expectedGlimmerPath,
            source: "standalone-asset"
          })
          expect(fs.readFileSync(expectedGlimmerPath)).toEqual(glimmerBytes)
          expect(requests).toEqual([`/${bundleName}`, `/${standaloneName}`])

          // 5. SHA-256 mismatch fails closed without writing corrupted file for nemochonk
          const badRes = await ensurePsionicCudaKernel("nemochonk", {
            homeDir: tmpHome,
            platform: "linux",
            arch: "x64",
            env: { OA_PSIONIC_RELEASE_BASE_URL: baseUrl },
            releaseOverride: {
              tag: "v0.4.9-test",
              bundleAsset: { filename: bundleName, sha256: bundleSha },
              kernelSha256: "0".repeat(64)
            }
          })
          expect(badRes.installed).toBe(false)
          expect(badRes.source).toBe("unavailable")
          expect(badRes.reason).toContain("SHA-256 mismatch")
          expect(
            fs.existsSync(path.join(tmpHome, ".openagents", "bin", "nemochonk-kernels-cuda.ptxb"))
          ).toBe(false)

          // 6. Valid nemochonk download succeeds after mismatch rejection
          const nemoRes = await ensurePsionicCudaKernel("nemochonk", {
            homeDir: tmpHome,
            platform: "linux",
            arch: "x64",
            env: { OA_PSIONIC_RELEASE_BASE_URL: baseUrl },
            releaseOverride: {
              tag: "v0.4.9-test",
              bundleAsset: { filename: bundleName, sha256: bundleSha },
              kernelSha256: sha256Hex(nemoBytes)
            }
          })
          expect(nemoRes.installed).toBe(true)
          expect(nemoRes.downloaded).toBe(true)
          expect(fs.readFileSync(nemoRes.kernelsPath!)).toEqual(nemoBytes)

          // 7. Release tag bump invalidates managed .release-tag stamp and refreshes
          const reqCountBeforeBump = requests.length
          const bumpedRes = await ensurePsionicCudaKernel("pq4a", {
            homeDir: tmpHome,
            platform: "linux",
            arch: "x64",
            env: { OA_PSIONIC_RELEASE_BASE_URL: baseUrl },
            releaseOverride: {
              tag: "v0.4.10-test",
              bundleAsset: { filename: bundleName, sha256: bundleSha },
              kernelSha256: sha256Hex(pq4aBytes)
            }
          })
          expect(bumpedRes.downloaded).toBe(true)
          expect(requests.length).toBe(reqCountBeforeBump + 1)
        } finally {
          fs.rmSync(tmpHome, { recursive: true, force: true })
        }
      }
    )
  })

  it("honors PSIONIC_DIR, OA_PSIONIC_PREBUILT_DIR, env overrides, and bundled fallback with zero network calls", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-kernel-local-override-"))
    try {
      const homeDir = path.join(tmp, "home")
      const psionicDir = path.join(tmp, "psionic-dev")
      const buildDir = path.join(psionicDir, "psionic", "build")
      fs.mkdirSync(homeDir, { recursive: true })
      fs.mkdirSync(buildDir, { recursive: true })
      const devPtxb = path.join(buildDir, "qwen4-kernels-cuda.ptxb")
      fs.writeFileSync(devPtxb, "PSPTX1-dev-override")

      let fetchCalls = 0
      const failFetch = (async () => {
        fetchCalls += 1
        throw new Error("should not fetch when local override exists")
      }) as unknown as typeof fetch

      const resolved = resolveLocalCudaKernelPath("pq4a", {
        homeDir,
        platform: "linux",
        arch: "x64",
        env: { PSIONIC_DIR: psionicDir }
      })
      expect(resolved).toBe(devPtxb)

      const ensureRes = await ensurePsionicCudaKernel("pq4a", {
        homeDir,
        platform: "linux",
        arch: "x64",
        env: { PSIONIC_DIR: psionicDir },
        fetchImpl: failFetch
      })
      expect(ensureRes).toEqual({
        installed: true,
        downloaded: false,
        kernelsPath: devPtxb,
        source: "local-cache"
      })
      expect(fetchCalls).toBe(0)

      // Explicit per-model env override takes highest priority
      const explicitGlimmer = path.join(tmp, "custom-glimmer.ptxb")
      fs.writeFileSync(explicitGlimmer, "PSPTX1-custom")
      expect(
        resolveLocalCudaKernelPath("glimmer", {
          homeDir,
          platform: "linux",
          arch: "x64",
          env: { OA_PSIONIC_GLIMMER_KERNELS: explicitGlimmer }
        })
      ).toBe(explicitGlimmer)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("skips CUDA kernel downloads on Cloud-only setup and fetches only the selected pack kernel during local Linux setup", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-setup-lazy-kernel-"))
    try {
      const homeDir = path.join(tmp, "home")
      const bundledBin = path.join(tmp, "bundled-bin")
      fs.mkdirSync(homeDir, { recursive: true })
      fs.mkdirSync(bundledBin, { recursive: true })
      for (const binName of [
        "psionic-qwen4-serve",
        "psionic-glimmer-serve",
        "psionic-nemochonk-serve"
      ]) {
        fs.writeFileSync(path.join(bundledBin, binName), "#!/bin/sh\nexit 0\n", { mode: 0o755 })
      }

      // 1. Cloud-only onboarding NEVER downloads CUDA kernels or sidecars
      if (isCloudFeatureEnabled()) {
        let binariesCalled = 0
        let kernelCalled = 0
        const cloudOutcome = await runFirstRunOnboarding({
          homeDir,
          env: { OA_PSIONIC_BUNDLED_BIN_DIR: bundledBin },
          requestedMode: "cloud",
          probeHardwareFn: async () => makeLinuxCudaHw(),
          askFn: async () => "1",
          writeOut: () => {},
          writeErr: () => {},
          runCloudLoginFn: async () => 0,
          ensureBinariesFn: async () => {
            binariesCalled += 1
            return { installed: true, binDir: path.join(homeDir, ".openagents", "bin") }
          },
          ensureCudaKernelFn: async () => {
            kernelCalled += 1
            return {
              installed: true,
              downloaded: true,
              kernelsPath: "/tmp/unused.ptxb",
              source: "release-bundle"
            }
          }
        })
        expect(cloudOutcome.action).toBe("cloud-ready")
        expect(binariesCalled).toBe(0)
        expect(kernelCalled).toBe(0)
      }

      // 2. Local installPlannedPack on linux-x64 with bundled serve binary & missing .ptxb
      //    calls ensureCudaKernelFn ONLY for the selected pack and skips full binary re-download!
      const cases: ReadonlyArray<{
        readonly planned: ReturnType<typeof buildPlannedPack>
        readonly expectedKind: PsionicCudaKernelKind
      }> = [
        {
          planned: buildPlannedPack(PQ4A_MODEL_PACK, QWEN4_35B_A3B_Q4KM),
          expectedKind: "pq4a"
        },
        {
          planned: buildPlannedPack(MUSE_GLIMMER_1_5_MODEL_PACK, MUSE_GLIMMER_1_5_Q4K_VARIANT),
          expectedKind: "glimmer"
        },
        {
          planned: buildPlannedPack(MISTRAL_5_NANO_MODEL_PACK, MISTRAL_5_NANO_MXFP4_VARIANT),
          expectedKind: "nemochonk"
        }
      ]

      for (const tc of cases) {
        let binariesCalled = 0
        const requestedKinds: PsionicCudaKernelKind[] = []
        let out = ""
        const ok = await installPlannedPack(tc.planned, {
          homeDir,
          env: { OA_PSIONIC_BUNDLED_BIN_DIR: bundledBin },
          platform: "linux",
          arch: "x64",
          interactive: false,
          writeOut: (s) => {
            out += s
          },
          writeErr: (s) => {
            out += s
          },
          ensureBinariesFn: async () => {
            binariesCalled += 1
            return { installed: true, binDir: path.join(homeDir, ".openagents", "bin") }
          },
          ensureCudaKernelFn: async (kind, opts) => {
            requestedKinds.push(kind)
            opts?.onProgress?.(`Downloading ${kind} CUDA kernels…`)
            return {
              installed: true,
              downloaded: true,
              kernelsPath: path.join(
                homeDir,
                ".openagents",
                "bin",
                PSIONIC_CUDA_KERNEL_ASSETS[kind].kernelFile
              ),
              source: "release-bundle"
            }
          },
          downloadPackFn: async (_planned, opts) => {
            opts?.onProgress?.({
              stage: "done",
              itemLabel: `${tc.planned.pack.shortName} ready`,
              itemIndex: 1,
              itemTotal: 1
            })
          }
        })
        expect(ok).toBe(true)
        expect(binariesCalled).toBe(0)
        expect(requestedKinds).toEqual([tc.expectedKind])
        expect(out).toContain(`Downloading ${tc.expectedKind} CUDA kernels`)
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("lazily fetches CUDA kernel on first ensureLocalPsionicServer boot and passes --kernels to the serve binary", async () => {
    const pq4aBytes = Buffer.from("PSPTX1-boot-time-lazy-kernel")
    const bundleTgz = buildTarGzFixture({
      "qwen4-kernels-cuda.ptxb": pq4aBytes
    })
    const bundleName = "psionic-sidecar-boot-linux-x64.tar.gz"
    const bundleSha = sha256Hex(bundleTgz)

    await withHttpFixtureServer({ [`/${bundleName}`]: bundleTgz }, async ({ baseUrl, requests }) => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-lazy-boot-"))
      const fakeBin = path.join(tmp, "psionic-qwen4-serve")
      const loraFile = path.join(tmp, "adapter_model.safetensors")
      const argsFile = path.join(tmp, "spawned.args")
      fs.writeFileSync(loraFile, "fake-lora")
      fs.writeFileSync(
        fakeBin,
        [
          "#!/usr/bin/env sh",
          'for a in "$@"; do',
          '  if [ "$a" = "--help" ]; then',
          '    echo "Usage: psionic-qwen4-serve --model --kernels --host --port --lora --auto-prefix-cache"',
          "    exit 0",
          "  fi",
          "done",
          `printf '%s\\n' "$*" > "${argsFile}"`,
          "sleep 30"
        ].join("\n"),
        { mode: 0o755 }
      )

      const spec: InstalledLocalPsionicModel = {
        id: "local/pq4a",
        label: "PQ4A (Local CUDA)",
        binaryPath: fakeBin,
        kernelsPath: undefined,
        modelPath: path.join(tmp, "qwen4.gguf"),
        mtpPath: undefined,
        dflashDir: undefined,
        mmprojPath: undefined,
        loraPath: loraFile,
        loraInstalled: true,
        port: 18998,
        kind: "pq4a"
      }

      const progress: string[] = []
      const fakeHealthFetch = (async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        if (url.endsWith("/health") && fs.existsSync(argsFile)) {
          return new Response(JSON.stringify({ status: "ok" }), { status: 200 })
        }
        throw new Error("not ready")
      }) as typeof fetch

      try {
        const url = await ensureLocalPsionicServer(spec, {
          homeDir: tmp,
          platform: "linux",
          arch: "x64",
          env: { OA_PSIONIC_RELEASE_BASE_URL: baseUrl },
          fetchImpl: fakeHealthFetch,
          timeoutMs: 8_000,
          onProgress: (msg) => progress.push(msg),
          ensureCudaKernel: (kind, opts) =>
            ensurePsionicCudaKernel(kind, {
              ...opts,
              // Use real fetch against our local HTTP server fixture (not the /health mock)
              fetchImpl: fetch,
              releaseOverride: {
                tag: "v0.4.9-boot",
                bundleAsset: { filename: bundleName, sha256: bundleSha },
                kernelSha256: sha256Hex(pq4aBytes)
              }
            })
        })

        expect(url).toBe("http://127.0.0.1:18998/v1")
        const expectedKernelPath = path.join(tmp, ".openagents", "bin", "qwen4-kernels-cuda.ptxb")
        expect(fs.existsSync(expectedKernelPath)).toBe(true)
        const spawnedArgs = fs.readFileSync(argsFile, "utf8")
        expect(spawnedArgs).toContain(`--kernels ${expectedKernelPath}`)
        expect(requests).toEqual([`/${bundleName}`])
        expect(progress.some((m) => m.includes("qwen4-kernels-cuda.ptxb"))).toBe(true)
      } finally {
        stopManagedPsionicServers()
        fs.rmSync(tmp, { recursive: true, force: true })
      }
    })
  })

  it("documents per-platform install sizes in README.md and on-demand CUDA kernels in --help", () => {
    const readme = fs.readFileSync(
      path.resolve(import.meta.dirname, "..", "README.md"),
      "utf8"
    )
    for (const slug of ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64", "win32-x64"]) {
      expect(readme).toContain(slug)
    }
    expect(readme).toContain("qwen4-kernels-cuda.ptxb")
    expect(readme).toContain("glimmer-kernels-cuda.ptxb")
    expect(readme).toContain("nemochonk-kernels-cuda.ptxb")
    expect(readme).toContain("265 MiB")
    expect(readme).toContain("46 MiB")
    expect(readme).toContain("20 MiB")

    const help = formatHelp()
    expect(help).toContain("CUDA kernels")
    expect(typeof ensurePsionicReleaseBinaries).toBe("function")
  })
})
