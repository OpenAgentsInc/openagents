// Firm reason: 5 (thin Electron packaging staging wrapper invoking psionic build scripts; holds no product logic)
import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  getCurrentTarget,
  resolveChannel,
  type DesktopChannel,
  type DesktopTarget
} from "./utils.ts"
import { stageHostDaemonIfPossible } from "./stage-host-daemon.ts"
import { stageSwarmHelperIfPossible } from "./stage-swarm-helper.ts"
import { buildTranscribeIfPresent, resolveTranscribeStagePlan, stageTranscribeFallbackIfMissing, stageTranscribeMetalIfPresent } from "./stage-transcribe.ts"
export { resolveTranscribeStagePlan }

export type PsionicBackendKind = "metal" | "cuda" | "none"
export type PsionicBinaryFormat = "macho-arm64" | "pe-x64" | "elf-x64" | "elf-arm64"

export interface PsionicStagePlan {
  readonly target: DesktopTarget
  readonly stagingRelDir: string
  readonly supported: boolean
  readonly backend: PsionicBackendKind
  readonly binaryName: string | null
  readonly binaryFormat: PsionicBinaryFormat | null
  readonly primaryKernel: string | null
  readonly fallbackKernel: string | null
  readonly buildScriptRelPath: string | null
  readonly cudaTarget: "linux" | "windows" | null
}

export interface BinaryValidationResult {
  readonly ok: boolean
  readonly detail: string
}

export type CudaKernelDecision =
  | {
      readonly ok: true
      readonly kernelFile: "inkling-kernels-cuda.ptxb" | "inkling-kernels-cuda.cu"
      readonly warning: string | null
    }
  | {
      readonly ok: false
      readonly error: string
    }

export type Qwen4CudaKernelDecision =
  | {
      readonly ok: true
      readonly kernelFile: "qwen4-kernels-cuda.ptxb" | "qwen4-kernels-cuda.cu"
      readonly warning: string | null
    }
  | {
      readonly ok: false
      readonly error: string
    }

export interface StagePsionicResult {
  readonly target: DesktopTarget
  readonly plan: PsionicStagePlan
  readonly stagingDir: string
  readonly skipped: boolean
  readonly supported: boolean
  readonly source: "skipped" | "unsupported" | "prebuilt" | "release" | "built"
  readonly stagedFiles: ReadonlyArray<string>
  readonly warning: string | null
}

export interface PinnedPsionicReleaseAsset {
  readonly filename: string
  readonly sha256: string
}

// Pinned to OpenAgentsInc/psionic v0.4.1 (`a56bbda9e1ba65e01b0a8c193d07df0bf680b639`, Inkling 278 tok/s M5 Max & 653 tok/s Blackwell CC + Qwen4/Inkling Hopper DP4A).
export const PINNED_PSIONIC_RELEASE: {
  readonly repo: string
  readonly tag: string
  readonly assets: Readonly<Record<string, PinnedPsionicReleaseAsset>>
} = {
  repo: "OpenAgentsInc/psionic",
  tag: "v0.4.1",
  assets: {
    "darwin-arm64": {
      filename: "psionic-sidecar-v0.4.1-darwin-arm64.tar.gz",
      sha256: "06267972454a53fb839448f0709422ef09dde6eedc3aad66b1a0307bc20f8b42"
    }
  }
}

export interface StagePsionicOptions {
  readonly desktopDir?: string | undefined
  readonly repoRoot?: string | undefined
  readonly target?: DesktopTarget | undefined
  readonly channel?: DesktopChannel | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly skip?: boolean | undefined
  readonly hostPlatform?: NodeJS.Platform | undefined
  readonly hostArch?: string | undefined
  readonly execFileSyncFn?: typeof execFileSync | undefined
  readonly log?: ((message: string) => void) | undefined
  readonly warn?: ((message: string) => void) | undefined
}

const DEFAULT_DESKTOP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const DEFAULT_REPO_ROOT = path.resolve(DEFAULT_DESKTOP_DIR, "..", "..")

const PTXB_MAGIC = Buffer.from("PSPTX1", "ascii")
const MACHO_MAGIC_64_LE = 0xfeedfacf
const MACHO_FAT_MAGIC_BE = 0xcafebabe
const MACHO_FAT_MAGIC_64_BE = 0xcafebabf
const MACHO_CPU_TYPE_ARM64 = 0x0100000c
const PE_MACHINE_AMD64 = 0x8664
const ELF_CLASS_64 = 2
const ELF_DATA_LSB = 1
const ELF_DATA_MSB = 2
const ELF_MACHINE_X86_64 = 62
const ELF_MACHINE_AARCH64 = 183

export function resolveStagePlan(target: DesktopTarget): PsionicStagePlan {
  const stagingRelDir = path.posix.join("resources", "psionic", `${target.os}-${target.cpu}`)

  if (target.os === "darwin" && target.cpu === "arm64") {
    return {
      target,
      stagingRelDir,
      supported: true,
      backend: "metal",
      binaryName: "psionic-inkling-serve",
      binaryFormat: "macho-arm64",
      primaryKernel: "inkling-kernels.metal",
      fallbackKernel: null,
      buildScriptRelPath: "psionic/platform/inkling-build.sh",
      cudaTarget: null
    }
  }

  if (target.os === "win32" && target.cpu === "x64") {
    return {
      target,
      stagingRelDir,
      supported: true,
      backend: "cuda",
      binaryName: "psionic-inkling-serve.exe",
      binaryFormat: "pe-x64",
      primaryKernel: "inkling-kernels-cuda.ptxb",
      fallbackKernel: "inkling-kernels-cuda.cu",
      buildScriptRelPath: "psionic/platform/inkling-cuda-build.sh",
      cudaTarget: "windows"
    }
  }

  if (target.os === "linux" && (target.cpu === "x64" || target.cpu === "arm64")) {
    return {
      target,
      stagingRelDir,
      supported: true,
      backend: "cuda",
      binaryName: "psionic-inkling-serve",
      binaryFormat: target.cpu === "arm64" ? "elf-arm64" : "elf-x64",
      primaryKernel: "inkling-kernels-cuda.ptxb",
      fallbackKernel: "inkling-kernels-cuda.cu",
      buildScriptRelPath: "psionic/platform/inkling-cuda-build.sh",
      cudaTarget: "linux"
    }
  }

  // darwin-x64 and win32-arm64 ship an empty staging dir and gracefully use Cloud Gemini 4 Neon.
  return {
    target,
    stagingRelDir,
    supported: false,
    backend: "none",
    binaryName: null,
    binaryFormat: null,
    primaryKernel: null,
    fallbackKernel: null,
    buildScriptRelPath: null,
    cudaTarget: null
  }
}

export function resolveQwen4StagePlan(target: DesktopTarget): PsionicStagePlan {
  const stagingRelDir = path.posix.join("resources", "psionic", `${target.os}-${target.cpu}`)

  if (target.os === "darwin" && target.cpu === "arm64") {
    return {
      target,
      stagingRelDir,
      supported: true,
      backend: "metal",
      binaryName: "psionic-qwen4-serve",
      binaryFormat: "macho-arm64",
      primaryKernel: "qwen4-kernels.metal",
      fallbackKernel: null,
      buildScriptRelPath: "psionic/platform/qwen4-build.sh",
      cudaTarget: null
    }
  }

  if (target.os === "win32" && target.cpu === "x64") {
    return {
      target,
      stagingRelDir,
      supported: true,
      backend: "cuda",
      binaryName: "psionic-qwen4-serve.exe",
      binaryFormat: "pe-x64",
      primaryKernel: "qwen4-kernels-cuda.ptxb",
      fallbackKernel: "qwen4-kernels-cuda.cu",
      buildScriptRelPath: "psionic/platform/qwen4-cuda-build.sh",
      cudaTarget: "windows"
    }
  }

  if (target.os === "linux" && (target.cpu === "x64" || target.cpu === "arm64")) {
    return {
      target,
      stagingRelDir,
      supported: true,
      backend: "cuda",
      binaryName: "psionic-qwen4-serve",
      binaryFormat: target.cpu === "arm64" ? "elf-arm64" : "elf-x64",
      primaryKernel: "qwen4-kernels-cuda.ptxb",
      fallbackKernel: "qwen4-kernels-cuda.cu",
      buildScriptRelPath: "psionic/platform/qwen4-cuda-build.sh",
      cudaTarget: "linux"
    }
  }

  return {
    target,
    stagingRelDir,
    supported: false,
    backend: "none",
    binaryName: null,
    binaryFormat: null,
    primaryKernel: null,
    fallbackKernel: null,
    buildScriptRelPath: null,
    cudaTarget: null
  }
}

export function resolveCudaKernelPolicy(opts: {
  readonly channel: DesktopChannel
  readonly env: NodeJS.ProcessEnv
  readonly hasPtxb: boolean
  readonly hasCu: boolean
}): CudaKernelDecision {
  if (opts.hasPtxb) {
    return {
      ok: true,
      kernelFile: "inkling-kernels-cuda.ptxb",
      warning: null
    }
  }

  const allowFallback = opts.env["OA_ALLOW_CUDA_CU_FALLBACK"] === "1"
  if (opts.hasCu && allowFallback) {
    if (opts.channel === "prod") {
      return {
        ok: false,
        error:
          "Refusing OA_ALLOW_CUDA_CU_FALLBACK=1 in prod release mode: inkling-kernels-cuda.ptxb is required so consumer NVIDIA PCs run without CUDA Toolkit/NVRTC. Build with PTX_BUNDLE=1 psionic/platform/inkling-cuda-build.sh or set OA_PSIONIC_PREBUILT_DIR."
      }
    }
    return {
      ok: true,
      kernelFile: "inkling-kernels-cuda.cu",
      warning:
        "WARNING: staging inkling-kernels-cuda.cu dev fallback without inkling-kernels-cuda.ptxb; consumer NVIDIA PCs without CUDA Toolkit/NVRTC will fail at runtime."
    }
  }

  return {
    ok: false,
    error:
      "Missing precompiled inkling-kernels-cuda.ptxb for CUDA target. Consumer NVIDIA PCs do not ship NVRTC; build with PTX_BUNDLE=1 psionic/platform/inkling-cuda-build.sh on a host with nvcc or set OA_PSIONIC_PREBUILT_DIR (dev-only fallback: set OA_ALLOW_CUDA_CU_FALLBACK=1 with OA_CHANNEL=dev|beta)."
  }
}

export function resolveQwen4CudaKernelPolicy(opts: {
  readonly channel: DesktopChannel
  readonly env: NodeJS.ProcessEnv
  readonly hasPtxb: boolean
  readonly hasCu: boolean
}): Qwen4CudaKernelDecision {
  if (opts.hasPtxb) {
    return {
      ok: true,
      kernelFile: "qwen4-kernels-cuda.ptxb",
      warning: null
    }
  }

  const allowFallback = opts.env["OA_ALLOW_CUDA_CU_FALLBACK"] === "1"
  if (opts.hasCu && allowFallback) {
    if (opts.channel === "prod") {
      return {
        ok: false,
        error:
          "Refusing OA_ALLOW_CUDA_CU_FALLBACK=1 in prod release mode: qwen4-kernels-cuda.ptxb is required so consumer NVIDIA PCs run without CUDA Toolkit/NVRTC. Build with PTX_BUNDLE=1 psionic/platform/qwen4-cuda-build.sh or set OA_PSIONIC_PREBUILT_DIR."
      }
    }
    return {
      ok: true,
      kernelFile: "qwen4-kernels-cuda.cu",
      warning:
        "WARNING: staging qwen4-kernels-cuda.cu dev fallback without qwen4-kernels-cuda.ptxb; consumer NVIDIA PCs without CUDA Toolkit/NVRTC will fail at runtime."
    }
  }

  return {
    ok: false,
    error:
      "Missing precompiled qwen4-kernels-cuda.ptxb for CUDA target. Consumer NVIDIA PCs do not ship NVRTC; build with PTX_BUNDLE=1 psionic/platform/qwen4-cuda-build.sh on a host with nvcc or set OA_PSIONIC_PREBUILT_DIR (dev-only fallback: set OA_ALLOW_CUDA_CU_FALLBACK=1 with OA_CHANNEL=dev|beta)."
  }
}

export function validateBinaryHeader(
  header: Buffer,
  expected: PsionicBinaryFormat
): BinaryValidationResult {
  if (header.length < 16) {
    return { ok: false, detail: `Binary is truncated (${header.length} bytes)` }
  }

  if (expected === "macho-arm64") {
    const magicLE = header.readUInt32LE(0)
    if (magicLE === MACHO_MAGIC_64_LE) {
      const cpuType = header.readUInt32LE(4)
      if (cpuType === MACHO_CPU_TYPE_ARM64) {
        return { ok: true, detail: "Mach-O 64-bit arm64" }
      }
      return {
        ok: false,
        detail: `Expected Mach-O arm64 (0x${MACHO_CPU_TYPE_ARM64.toString(16)}), got cputype 0x${cpuType.toString(16)}`
      }
    }
    const magicBE = header.readUInt32BE(0)
    if (magicBE === MACHO_FAT_MAGIC_BE || magicBE === MACHO_FAT_MAGIC_64_BE) {
      const nfat = header.readUInt32BE(4)
      const stride = magicBE === MACHO_FAT_MAGIC_64_BE ? 32 : 20
      const arches: Array<string> = []
      for (let i = 0; i < nfat; i += 1) {
        const off = 8 + i * stride
        if (off + 4 > header.length) break
        const cpuType = header.readUInt32BE(off)
        arches.push(`0x${cpuType.toString(16)}`)
        if (cpuType === MACHO_CPU_TYPE_ARM64) {
          return { ok: true, detail: "Mach-O universal binary containing arm64" }
        }
      }
      return {
        ok: false,
        detail: `Mach-O universal binary does not contain arm64 (found: ${arches.join(", ") || "none"})`
      }
    }
    return {
      ok: false,
      detail: `Expected Mach-O arm64 binary, got magic 0x${magicLE.toString(16)}`
    }
  }

  if (expected === "pe-x64") {
    if (header[0] !== 0x4d || header[1] !== 0x5a || header.length < 0x40) {
      return { ok: false, detail: "Expected Windows PE executable starting with MZ header" }
    }
    const peOffset = header.readUInt32LE(0x3c)
    if (peOffset + 6 > header.length) {
      return {
        ok: false,
        detail: `Windows PE header offset 0x${peOffset.toString(16)} exceeds inspected header (${header.length} bytes)`
      }
    }
    if (
      header[peOffset] !== 0x50 ||
      header[peOffset + 1] !== 0x45 ||
      header[peOffset + 2] !== 0x00 ||
      header[peOffset + 3] !== 0x00
    ) {
      return { ok: false, detail: "Missing PE\\0\\0 signature in Windows executable" }
    }
    const machine = header.readUInt16LE(peOffset + 4)
    if (machine !== PE_MACHINE_AMD64) {
      return {
        ok: false,
        detail: `Expected PE x86_64 (0x${PE_MACHINE_AMD64.toString(16)}), got machine 0x${machine.toString(16)}`
      }
    }
    return { ok: true, detail: "PE32+ x86_64 executable" }
  }

  // ELF x64 / arm64
  if (
    header.length < 20 ||
    header[0] !== 0x7f ||
    header[1] !== 0x45 ||
    header[2] !== 0x4c ||
    header[3] !== 0x46
  ) {
    return { ok: false, detail: `Expected ELF executable for ${expected}` }
  }
  const elfClass = header[4]
  const elfData = header[5]
  if (elfClass !== ELF_CLASS_64) {
    return { ok: false, detail: `Expected 64-bit ELF (class=2), got class=${elfClass}` }
  }
  const machine =
    elfData === ELF_DATA_MSB
      ? header.readUInt16BE(18)
      : elfData === ELF_DATA_LSB
        ? header.readUInt16LE(18)
        : -1
  const wantMachine = expected === "elf-arm64" ? ELF_MACHINE_AARCH64 : ELF_MACHINE_X86_64
  if (machine !== wantMachine) {
    return {
      ok: false,
      detail: `Expected ELF ${expected} (e_machine=${wantMachine}), got e_machine=${machine}`
    }
  }
  return {
    ok: true,
    detail: expected === "elf-arm64" ? "ELF 64-bit aarch64" : "ELF 64-bit x86_64"
  }
}

export function validateStagedBinaryFile(
  binaryPath: string,
  expected: PsionicBinaryFormat,
  opts?: {
    readonly hostPlatform?: NodeJS.Platform | undefined
    readonly execFileSyncFn?: typeof execFileSync | undefined
  }
): string {
  const info = fs.statSync(binaryPath)
  if (!info.isFile() || info.size === 0) {
    throw new Error(`Expected non-empty Psionic sidecar binary at ${binaryPath}`)
  }

  const fd = fs.openSync(binaryPath, "r")
  let header: Buffer
  try {
    const sampleSize = Math.min(info.size, 4096)
    header = Buffer.alloc(sampleSize)
    fs.readSync(fd, header, 0, sampleSize, 0)
  } finally {
    fs.closeSync(fd)
  }

  const parsed = validateBinaryHeader(header, expected)
  if (!parsed.ok) {
    throw new Error(`Invalid Psionic sidecar architecture at ${binaryPath}: ${parsed.detail}`)
  }

  const hostPlatform = opts?.hostPlatform ?? process.platform
  const runExec = opts?.execFileSyncFn ?? execFileSync

  if (expected === "macho-arm64" && hostPlatform === "darwin") {
    const lipoOut = runExec("lipo", ["-archs", binaryPath], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"]
    }).trim()
    const arches = lipoOut.split(/\s+/).filter(Boolean)
    if (!arches.includes("arm64")) {
      throw new Error(
        `lipo reported unexpected architectures for ${binaryPath}: "${lipoOut}" (expected arm64)`
      )
    }
    const fileOut = runExec("file", ["-b", binaryPath], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"]
    }).trim()
    if (!/\barm64\b/i.test(fileOut)) {
      throw new Error(
        `file(1) did not report arm64 for ${binaryPath}: "${fileOut}"`
      )
    }
    return `${parsed.detail} (lipo=${lipoOut})`
  }

  return parsed.detail
}

export function validateKernelFile(kernelPath: string): number {
  const info = fs.statSync(kernelPath)
  if (!info.isFile() || info.size === 0) {
    throw new Error(`Expected non-empty Psionic kernel file at ${kernelPath}`)
  }
  if (kernelPath.endsWith(".ptxb")) {
    const fd = fs.openSync(kernelPath, "r")
    try {
      const magic = Buffer.alloc(PTXB_MAGIC.length)
      const n = fs.readSync(fd, magic, 0, PTXB_MAGIC.length, 0)
      if (n < PTXB_MAGIC.length || !magic.equals(PTXB_MAGIC)) {
        throw new Error(
          `Invalid Psionic PTX bundle magic at ${kernelPath} (expected PSPTX1 header)`
        )
      }
    } finally {
      fs.closeSync(fd)
    }
  }
  return info.size
}

function isExecutableFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath)
    if (!stat.isFile()) return false
    if (process.platform === "win32") return true
    fs.accessSync(filePath, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

export function findExecutableOnPath(
  name: string,
  env: NodeJS.ProcessEnv = process.env
): string | null {
  const rawPath = env["PATH"] ?? env["Path"] ?? ""
  const dirs = rawPath.split(path.delimiter).filter(Boolean)
  const exts =
    process.platform === "win32"
      ? (env["PATHEXT"] ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean)
      : [""]
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, ext && !name.endsWith(ext) ? `${name}${ext}` : name)
      if (isExecutableFile(candidate)) {
        return candidate
      }
    }
  }
  return null
}

export function findCoaxBinary(
  repoRoot: string,
  env: NodeJS.ProcessEnv = process.env,
  opts?: {
    readonly homeDir?: string | undefined
    readonly execFileSyncFn?: typeof execFileSync | undefined
  }
): string | null {
  const envCoax = env["COAX"]?.trim()
  if (envCoax && isExecutableFile(envCoax)) {
    return envCoax
  }

  const runExec = opts?.execFileSyncFn ?? execFileSync
  const homeDir = opts?.homeDir ?? os.homedir()
  const cacheRoot = env["COAX_RELEASE_CACHE"]?.trim() || path.join(homeDir, ".cache", "coax-release")
  const provenanceScript = path.join(repoRoot, "coax", "provenance.sh")
  const hasProvenance = isExecutableFile(provenanceScript)
  let coaxRoot = repoRoot
  try {
    coaxRoot = path.dirname(fs.realpathSync(path.join(repoRoot, "coax")))
  } catch {
    // keep repoRoot
  }

  const verifyCoaxDir = (dir: string): string | null => {
    const bin = path.join(dir, "coax")
    if (!isExecutableFile(bin)) return null
    if (!hasProvenance) return bin
    const helper = path.join(dir, "provenance-check")
    const record = path.join(dir, "provenance.record")
    if (!isExecutableFile(helper) || !fs.existsSync(record)) return null
    try {
      runExec("bash", [provenanceScript, "verify", coaxRoot, bin, helper, record], {
        cwd: coaxRoot,
        env,
        stdio: ["ignore", "ignore", "ignore"]
      })
      return bin
    } catch {
      return null
    }
  }

  // 1. Prefer repoRoot/coax/bin/coax only when its provenance matches this tree's coax/ sources.
  const localVerified = verifyCoaxDir(path.join(repoRoot, "coax", "bin"))
  if (localVerified) {
    return localVerified
  }

  // 2. Check the exact provenance-fingerprinted release cache entry before touching other worktrees.
  if (hasProvenance) {
    try {
      const fp = runExec("bash", [provenanceScript, "fingerprint", coaxRoot], {
        cwd: coaxRoot,
        env,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"]
      }).trim()
      if (fp) {
        const cachedVerified = verifyCoaxDir(path.join(cacheRoot, fp))
        if (cachedVerified) {
          return cachedVerified
        }
      }
    } catch {
      // fall through
    }
  }

  // 3. Check primary git worktree ONLY if its compiler matches this tree's provenance.
  try {
    const out = runExec("git", ["-C", repoRoot, "worktree", "list", "--porcelain"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    })
    const firstWorktree = out
      .split(/\r?\n/)
      .find((line) => line.startsWith("worktree "))
      ?.slice("worktree ".length)
      .trim()
    if (firstWorktree) {
      const mainVerified =
        verifyCoaxDir(path.join(firstWorktree, "coax", "bin")) ??
        verifyCoaxDir(path.join(firstWorktree, "vendor", "coax", "coax", "bin"))
      if (mainVerified) {
        return mainVerified
      }
    }
  } catch {
    // ignore if git metadata unavailable
  }

  // 4. When provenance enforcement is active, let coax/build.sh install/build the exact matching compiler.
  if (hasProvenance) {
    const buildSh = path.join(repoRoot, "coax", "build.sh")
    if (isExecutableFile(buildSh)) {
      try {
        runExec("bash", [buildSh], {
          cwd: repoRoot,
          env,
          stdio: "inherit"
        })
        const builtVerified = verifyCoaxDir(path.join(repoRoot, "coax", "bin"))
        if (builtVerified) {
          return builtVerified
        }
      } catch {
        // fall through and report missing compiler
      }
    }
    return null
  }

  // Fallback for synthetic test directories without coax/provenance.sh.
  if (fs.existsSync(cacheRoot)) {
    try {
      const entries = fs
        .readdirSync(cacheRoot, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => path.join(cacheRoot, e.name, "coax"))
        .filter((p) => isExecutableFile(p))
        .map((p) => ({ p, mtimeMs: fs.statSync(p).mtimeMs }))
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
      if (entries[0]) {
        return entries[0].p
      }
    } catch {
      // ignore cache scan errors
    }
  }

  return null
}

export function findNvccBinary(
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = os.homedir()
): string | null {
  const candidates: Array<string> = []
  const envNvcc = env["NVCC"]?.trim()
  if (envNvcc) candidates.push(envNvcc)
  const onPath = findExecutableOnPath("nvcc", env)
  if (onPath) candidates.push(onPath)
  const toolkit = env["CUDA_TOOLKIT_PATH"]?.trim()
  if (toolkit) candidates.push(path.join(toolkit, "bin", "nvcc"))
  const cudaHome = env["CUDA_HOME"]?.trim()
  if (cudaHome) candidates.push(path.join(cudaHome, "bin", "nvcc"))
  candidates.push("/usr/local/cuda/bin/nvcc")
  candidates.push(path.join(homeDir, "cuda-13.2", "bin", "nvcc"))

  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) {
      return candidate
    }
  }
  return null
}

export interface WindowsCrossToolchain {
  readonly cc: string
  readonly windres: string
  readonly cleanupDir: string | null
}

export function resolveWindowsCrossToolchain(
  env: NodeJS.ProcessEnv = process.env
): WindowsCrossToolchain | null {
  const explicitCc = env["CC"]?.trim()
  const explicitWindres = env["WINDRES"]?.trim()

  if (explicitCc) {
    const resolvedCc = isExecutableFile(explicitCc)
      ? explicitCc
      : findExecutableOnPath(explicitCc, env)
    if (resolvedCc) {
      const derivedWindres = explicitCc.endsWith("gcc")
        ? `${explicitCc.slice(0, -3)}windres`
        : "x86_64-w64-mingw32-windres"
      const windres =
        (explicitWindres &&
          (isExecutableFile(explicitWindres)
            ? explicitWindres
            : findExecutableOnPath(explicitWindres, env))) ||
        findExecutableOnPath(derivedWindres, env) ||
        findExecutableOnPath("x86_64-w64-mingw32-windres", env) ||
        findExecutableOnPath("llvm-windres", env)
      if (windres) {
        return { cc: resolvedCc, windres, cleanupDir: null }
      }
    }
  }

  const mingwGcc = findExecutableOnPath("x86_64-w64-mingw32-gcc", env)
  if (mingwGcc) {
    const windres =
      (explicitWindres &&
        (isExecutableFile(explicitWindres)
          ? explicitWindres
          : findExecutableOnPath(explicitWindres, env))) ||
      findExecutableOnPath("x86_64-w64-mingw32-windres", env) ||
      findExecutableOnPath("llvm-windres", env)
    if (windres) {
      return { cc: mingwGcc, windres, cleanupDir: null }
    }
  }

  const zigBin = findExecutableOnPath("zig", env)
  if (zigBin) {
    const windres =
      (explicitWindres &&
        (isExecutableFile(explicitWindres)
          ? explicitWindres
          : findExecutableOnPath(explicitWindres, env))) ||
      findExecutableOnPath("x86_64-w64-mingw32-windres", env) ||
      findExecutableOnPath("llvm-windres", env) ||
      findExecutableOnPath("windres", env)
    if (windres) {
      const wrapperDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-zig-win64-"))
      const ccWrapper = path.join(wrapperDir, "zig-cc-win64.sh")
      fs.writeFileSync(
        ccWrapper,
        `#!/usr/bin/env sh\nexec "${zigBin}" cc -target x86_64-windows-gnu "$@"\n`,
        { mode: 0o755 }
      )
      return { cc: ccWrapper, windres, cleanupDir: wrapperDir }
    }
  }

  return null
}

function sha256File(filePath: string): string {
  const hash = crypto.createHash("sha256")
  hash.update(fs.readFileSync(filePath))
  return hash.digest("hex")
}

function downloadPinnedPsionicRelease(opts: {
  readonly target: DesktopTarget
  readonly env: NodeJS.ProcessEnv
  readonly execFileSyncFn: typeof execFileSync
  readonly log: (message: string) => void
}): string | null {
  const { target, env, execFileSyncFn, log } = opts
  const asset = PINNED_PSIONIC_RELEASE.assets[target.target]
  if (!asset) {
    return null
  }
  const cacheRoot =
    env["OA_PSIONIC_RELEASE_CACHE"]?.trim() ||
    path.join(os.homedir(), ".cache", "openagents", "psionic-releases")
  const releaseDir = path.join(cacheRoot, PINNED_PSIONIC_RELEASE.tag, target.target)
  const unpackedDir = path.join(releaseDir, "unpacked")
  const stampFile = path.join(releaseDir, ".verified.sha256")

  if (
    fs.existsSync(stampFile) &&
    fs.readFileSync(stampFile, "utf8").trim() === asset.sha256 &&
    fs.existsSync(unpackedDir)
  ) {
    return unpackedDir
  }

  const baseUrl =
    env["OA_PSIONIC_RELEASE_BASE_URL"]?.trim() ||
    `https://github.com/${PINNED_PSIONIC_RELEASE.repo}/releases/download/${PINNED_PSIONIC_RELEASE.tag}`
  const url = `${baseUrl}/${asset.filename}`
  fs.mkdirSync(releaseDir, { recursive: true })
  const tmpTarball = path.join(releaseDir, `.${asset.filename}.${process.pid}.tmp`)
  const tmpUnpack = path.join(releaseDir, `.unpacked.${process.pid}.tmp`)

  try {
    log(`Downloading pinned Psionic release ${PINNED_PSIONIC_RELEASE.tag} (${target.target}) from ${url}`)
    execFileSyncFn("curl", ["-fsSL", "--retry", "2", "--max-time", "120", "-o", tmpTarball, url], {
      env,
      stdio: ["ignore", "pipe", "pipe"]
    })
    const actualSha = sha256File(tmpTarball)
    if (actualSha !== asset.sha256) {
      throw new Error(
        `SHA-256 mismatch for ${asset.filename}: expected ${asset.sha256}, got ${actualSha}`
      )
    }
    fs.rmSync(tmpUnpack, { recursive: true, force: true })
    fs.mkdirSync(tmpUnpack, { recursive: true })
    execFileSyncFn("tar", ["-C", tmpUnpack, "-xzf", tmpTarball], {
      env,
      stdio: ["ignore", "pipe", "pipe"]
    })
    fs.rmSync(unpackedDir, { recursive: true, force: true })
    fs.renameSync(tmpUnpack, unpackedDir)
    fs.writeFileSync(stampFile, `${asset.sha256}\n`, "utf8")
    return unpackedDir
  } finally {
    fs.rmSync(tmpTarball, { force: true })
    fs.rmSync(tmpUnpack, { recursive: true, force: true })
  }
}

function resolvePrebuiltSourceDir(prebuiltRoot: string, target: DesktopTarget): string {
  const perTarget = path.join(prebuiltRoot, target.target)
  if (fs.existsSync(perTarget) && fs.statSync(perTarget).isDirectory()) {
    return perTarget
  }
  return prebuiltRoot
}

function stageFromArtifactDir(opts: {
  readonly sourceDir: string
  readonly stagingDir: string
  readonly plan: PsionicStagePlan
  readonly channel: DesktopChannel
  readonly env: NodeJS.ProcessEnv
  readonly hostPlatform: NodeJS.Platform
  readonly execFileSyncFn: typeof execFileSync
  readonly warn: (message: string) => void
}): { readonly stagedFiles: ReadonlyArray<string>; readonly warning: string | null } {
  const { sourceDir, stagingDir, plan, channel, env, hostPlatform, execFileSyncFn, warn } = opts
  if (!plan.binaryName || !plan.binaryFormat || !plan.primaryKernel) {
    return { stagedFiles: [], warning: null }
  }

  const srcBin = path.join(sourceDir, plan.binaryName)
  if (!fs.existsSync(srcBin)) {
    throw new Error(`Expected Psionic sidecar binary at ${srcBin}`)
  }
  const destBin = path.join(stagingDir, plan.binaryName)
  fs.copyFileSync(srcBin, destBin)
  if (plan.target.os !== "win32") {
    fs.chmodSync(destBin, 0o755)
  }
  validateStagedBinaryFile(destBin, plan.binaryFormat, {
    hostPlatform,
    execFileSyncFn
  })

  const stagedFiles: Array<string> = [plan.binaryName]
  let warning: string | null = null

  if (plan.backend === "metal") {
    const srcKernel = path.join(sourceDir, plan.primaryKernel)
    if (!fs.existsSync(srcKernel)) {
      throw new Error(`Expected Psionic Metal kernel source at ${srcKernel}`)
    }
    const destKernel = path.join(stagingDir, plan.primaryKernel)
    fs.copyFileSync(srcKernel, destKernel)
    validateKernelFile(destKernel)
    stagedFiles.push(plan.primaryKernel)

    // Optionally stage darwin-arm64 Ergo Sub-MoE Metal 4 runtime (`psionic-ergo-metal` + `ergo-kernels.metal`, #14245) when built/present.
    const srcErgoBin = path.join(sourceDir, "psionic-ergo-metal")
    const srcErgoKernel = path.join(sourceDir, "ergo-kernels.metal")
    if (fs.existsSync(srcErgoBin) && fs.existsSync(srcErgoKernel)) {
      const destErgoBin = path.join(stagingDir, "psionic-ergo-metal")
      const destErgoKernel = path.join(stagingDir, "ergo-kernels.metal")
      fs.copyFileSync(srcErgoBin, destErgoBin)
      fs.chmodSync(destErgoBin, 0o755)
      validateStagedBinaryFile(destErgoBin, plan.binaryFormat, {
        hostPlatform,
        execFileSyncFn
      })
      fs.copyFileSync(srcErgoKernel, destErgoKernel)
      validateKernelFile(destErgoKernel)
      stagedFiles.push("psionic-ergo-metal", "ergo-kernels.metal")
    }

    // Optionally stage darwin-arm64 Qwen4-35B-A3B Metal runtime (`psionic-qwen4-serve` + `qwen4-kernels.metal`, #14337) when built/present.
    const qwen4Plan = resolveQwen4StagePlan(plan.target)
    if (qwen4Plan.supported && qwen4Plan.binaryName && qwen4Plan.binaryFormat && qwen4Plan.primaryKernel) {
      const srcQwen4Bin = path.join(sourceDir, qwen4Plan.binaryName)
      const srcQwen4Kernel = path.join(sourceDir, qwen4Plan.primaryKernel)
      if (fs.existsSync(srcQwen4Bin)) {
        if (fs.existsSync(srcQwen4Kernel)) {
          const destQwen4Bin = path.join(stagingDir, qwen4Plan.binaryName)
          const destQwen4Kernel = path.join(stagingDir, qwen4Plan.primaryKernel)
          fs.copyFileSync(srcQwen4Bin, destQwen4Bin)
          fs.chmodSync(destQwen4Bin, 0o755)
          validateStagedBinaryFile(destQwen4Bin, qwen4Plan.binaryFormat, {
            hostPlatform,
            execFileSyncFn
          })
          fs.copyFileSync(srcQwen4Kernel, destQwen4Kernel)
          validateKernelFile(destQwen4Kernel)
          stagedFiles.push(qwen4Plan.binaryName, qwen4Plan.primaryKernel)
        } else {
          const msg = `WARNING: found ${qwen4Plan.binaryName} in ${sourceDir} without ${qwen4Plan.primaryKernel}; skipping Qwen4 Metal sidecar staging.`
          warning = warning ?? msg
          warn(msg)
        }
      }
    }
    stageTranscribeMetalIfPresent({
      sourceDir, stagingDir, target: plan.target, hostPlatform, execFileSyncFn, stagedFiles,
      validateBinary: (fp, fmt) => validateStagedBinaryFile(fp, fmt, { hostPlatform, execFileSyncFn }),
      validateKernel: (kp) => validateKernelFile(kp)
    })
  } else if (plan.backend === "cuda") {
    const ptxbPath = path.join(sourceDir, plan.primaryKernel)
    const cuPath = plan.fallbackKernel ? path.join(sourceDir, plan.fallbackKernel) : ""
    const decision = resolveCudaKernelPolicy({
      channel,
      env,
      hasPtxb: fs.existsSync(ptxbPath),
      hasCu: cuPath.length > 0 && fs.existsSync(cuPath)
    })
    if (!decision.ok) {
      throw new Error(decision.error)
    }
    if (decision.warning) {
      warning = decision.warning
      warn(decision.warning)
    }
    const srcKernel = path.join(sourceDir, decision.kernelFile)
    const destKernel = path.join(stagingDir, decision.kernelFile)
    fs.copyFileSync(srcKernel, destKernel)
    validateKernelFile(destKernel)
    stagedFiles.push(decision.kernelFile)

    // Optionally stage Qwen4-35B-A3B CUDA runtime (`psionic-qwen4-serve[.exe]` + `qwen4-kernels-cuda.ptxb`, #14337) when built/present.
    const qwen4Plan = resolveQwen4StagePlan(plan.target)
    if (qwen4Plan.supported && qwen4Plan.binaryName && qwen4Plan.binaryFormat && qwen4Plan.primaryKernel) {
      const srcQwen4Bin = path.join(sourceDir, qwen4Plan.binaryName)
      if (fs.existsSync(srcQwen4Bin)) {
        const qwen4PtxbPath = path.join(sourceDir, qwen4Plan.primaryKernel)
        const qwen4CuPath = qwen4Plan.fallbackKernel ? path.join(sourceDir, qwen4Plan.fallbackKernel) : ""
        const hasQwen4Ptxb = fs.existsSync(qwen4PtxbPath)
        const hasQwen4Cu = qwen4CuPath.length > 0 && fs.existsSync(qwen4CuPath)
        const qwen4Decision = resolveQwen4CudaKernelPolicy({
          channel,
          env,
          hasPtxb: hasQwen4Ptxb,
          hasCu: hasQwen4Cu
        })
        if (qwen4Decision.ok) {
          const destQwen4Bin = path.join(stagingDir, qwen4Plan.binaryName)
          fs.copyFileSync(srcQwen4Bin, destQwen4Bin)
          if (qwen4Plan.target.os !== "win32") {
            fs.chmodSync(destQwen4Bin, 0o755)
          }
          validateStagedBinaryFile(destQwen4Bin, qwen4Plan.binaryFormat, {
            hostPlatform,
            execFileSyncFn
          })
          if (qwen4Decision.warning) {
            warning = warning ? `${warning}\n${qwen4Decision.warning}` : qwen4Decision.warning
            warn(qwen4Decision.warning)
          }
          const srcQwen4Kernel = path.join(sourceDir, qwen4Decision.kernelFile)
          const destQwen4Kernel = path.join(stagingDir, qwen4Decision.kernelFile)
          fs.copyFileSync(srcQwen4Kernel, destQwen4Kernel)
          validateKernelFile(destQwen4Kernel)
          stagedFiles.push(qwen4Plan.binaryName, qwen4Decision.kernelFile)
        } else if (hasQwen4Cu && channel === "prod" && env["OA_ALLOW_CUDA_CU_FALLBACK"] === "1") {
          throw new Error(qwen4Decision.error)
        } else {
          const msg = `WARNING: skipping optional Qwen4 CUDA sidecar staging (${qwen4Decision.error})`
          warning = warning ? `${warning}\n${msg}` : msg
          warn(msg)
        }
      }
    }
  }

  return { stagedFiles, warning }
}

export function resolvePsionicScriptAndRoot(opts: {
  readonly repoRoot: string
  readonly psionicDirOverride: string | undefined
  readonly scriptRelPath: string
  readonly env?: NodeJS.ProcessEnv | undefined
}): { readonly scriptPath: string; readonly sourceRepoRoot: string } | null {
  const effectiveOverride = opts.psionicDirOverride?.trim() || opts.env?.["PSIONIC_DIR"]?.trim()
  if (effectiveOverride) {
    const overrideRoot = path.resolve(effectiveOverride)
    const candidate = path.join(overrideRoot, opts.scriptRelPath)
    return fs.existsSync(candidate) ? { scriptPath: candidate, sourceRepoRoot: overrideRoot } : null
  }
  const vendorRoot = path.join(opts.repoRoot, "vendor", "psionic")
  const hasLocalOrVendorPlatform =
    fs.existsSync(path.join(opts.repoRoot, "psionic", "platform")) ||
    fs.existsSync(path.join(vendorRoot, "psionic", "platform"))
  const roots = [
    opts.repoRoot,
    vendorRoot,
    ...(hasLocalOrVendorPlatform ? [] : [path.resolve(opts.repoRoot, "..", "psionic")])
  ]
  for (const candidateRoot of roots) {
    const candidate = path.join(candidateRoot, opts.scriptRelPath)
    if (fs.existsSync(candidate)) {
      return { scriptPath: candidate, sourceRepoRoot: candidateRoot }
    }
  }
  return null
}

function resolveCoaxToolchain(opts: {
  readonly repoRoot: string
  readonly sourceRepoRoot: string
  readonly env: NodeJS.ProcessEnv
  readonly execFileSyncFn: typeof execFileSync
}): { readonly coaxBin: string; readonly coaxLibDir: string } | null {
  const { repoRoot, sourceRepoRoot, env, execFileSyncFn } = opts
  const vendorCoaxRoot = path.join(repoRoot, "vendor", "coax")
  const sourceVendorCoaxRoot = path.join(sourceRepoRoot, "vendor", "coax")
  const candidateRoots = [
    sourceRepoRoot,
    sourceVendorCoaxRoot,
    ...(sourceRepoRoot !== repoRoot ? [repoRoot] : []),
    vendorCoaxRoot
  ].filter((root, idx, arr) => arr.indexOf(root) === idx && fs.existsSync(path.join(root, "coax")))

  let coaxBin: string | null = null
  let matchedRoot: string | null = null
  for (const root of candidateRoots) {
    const found = findCoaxBinary(root, env, { execFileSyncFn })
    if (found) {
      coaxBin = found
      matchedRoot = root
      break
    }
  }
  if (!coaxBin) {
    coaxBin = findCoaxBinary(sourceRepoRoot, env, { execFileSyncFn })
  }
  if (!coaxBin) {
    return null
  }
  const coaxLibDir =
    matchedRoot && fs.existsSync(path.join(matchedRoot, "coax", "lib"))
      ? path.join(matchedRoot, "coax", "lib")
      : fs.existsSync(path.join(sourceRepoRoot, "coax", "lib"))
        ? path.join(sourceRepoRoot, "coax", "lib")
        : fs.existsSync(path.join(repoRoot, "coax", "lib"))
          ? path.join(repoRoot, "coax", "lib")
          : path.join(vendorCoaxRoot, "coax", "lib")
  return { coaxBin, coaxLibDir }
}

export function stagePsionic(options: StagePsionicOptions = {}): StagePsionicResult {
  const desktopDir = options.desktopDir ?? DEFAULT_DESKTOP_DIR
  const repoRoot = options.repoRoot ?? DEFAULT_REPO_ROOT
  const env = options.env ?? process.env
  const target = options.target ?? getCurrentTarget()
  const channel = options.channel ?? resolveChannel()
  const hostPlatform = options.hostPlatform ?? process.platform
  const hostArch = options.hostArch ?? process.arch
  const runExec = options.execFileSyncFn ?? execFileSync
  const log = options.log ?? ((msg: string) => console.log(msg))
  const warn = options.warn ?? ((msg: string) => console.warn(msg))

  const plan = resolveStagePlan(target)
  const stagingDir = path.join(desktopDir, plan.stagingRelDir)

  // Always wipe and recreate staging dir so stale binaries can never linger.
  fs.rmSync(stagingDir, { recursive: true, force: true })
  fs.mkdirSync(stagingDir, { recursive: true })

  const stageSwarm = (extra?: {
    readonly coaxBin?: string | undefined
    readonly prebuiltOnly?: boolean | undefined
    readonly allowRepoStageDir?: boolean | undefined
    readonly stagedFiles: string[]
  }) =>
    stageSwarmHelperIfPossible({
      repoRoot, stagingDir, target, binaryFormat: plan.binaryFormat, hostPlatform, hostArch, env,
      execFileSyncFn: runExec,
      validateBinary: (fp, fmt) => validateStagedBinaryFile(fp, fmt, { hostPlatform, execFileSyncFn: runExec }),
      stagedFiles: extra?.stagedFiles ?? [],
      coaxBin: extra?.coaxBin, prebuiltOnly: extra?.prebuiltOnly, allowRepoStageDir: extra?.allowRepoStageDir
    })

  const stageHostDaemon = (extra?: {
    readonly coaxBin?: string | undefined
    readonly prebuiltOnly?: boolean | undefined
    readonly allowRepoStageDir?: boolean | undefined
    readonly stagedFiles: string[]
  }) =>
    stageHostDaemonIfPossible({
      repoRoot, stagingDir, target, binaryFormat: plan.binaryFormat, hostPlatform, hostArch, env,
      execFileSyncFn: runExec,
      validateBinary: (fp, fmt) => validateStagedBinaryFile(fp, fmt, { hostPlatform, execFileSyncFn: runExec }),
      stagedFiles: extra?.stagedFiles ?? [],
      coaxBin: extra?.coaxBin, prebuiltOnly: extra?.prebuiltOnly, allowRepoStageDir: extra?.allowRepoStageDir
    })

  const shouldSkip = options.skip ?? env["OA_SKIP_PSIONIC"] === "1"
  if (shouldSkip) {
    const stagedFiles: string[] = []
    stageSwarm({ prebuiltOnly: true, allowRepoStageDir: false, stagedFiles })
    stageHostDaemon({ prebuiltOnly: true, allowRepoStageDir: false, stagedFiles })
    log(
      stagedFiles.length > 0
        ? `Skipped Psionic inference sidecars for ${target.target} (OA_SKIP_PSIONIC=1); staged helpers into ${stagingDir}: ${stagedFiles.join(", ")}`
        : `Skipped Psionic sidecar staging for ${target.target} (OA_SKIP_PSIONIC=1); created empty ${stagingDir}`
    )
    return { target, plan, stagingDir, skipped: true, supported: plan.supported, source: "skipped", stagedFiles, warning: null }
  }

  if (!plan.supported) {
    log(
      `Psionic sidecar not shipped for ${target.target}; created empty staging directory ${stagingDir}`
    )
    return {
      target,
      plan,
      stagingDir,
      skipped: false,
      supported: false,
      source: "unsupported",
      stagedFiles: [],
      warning: null
    }
  }

  const prebuiltRoot = env["OA_PSIONIC_PREBUILT_DIR"]?.trim()
  if (prebuiltRoot) {
    const sourceDir = resolvePrebuiltSourceDir(prebuiltRoot, target)
    const { stagedFiles: basePrebuiltStaged, warning } = stageFromArtifactDir({
      sourceDir,
      stagingDir,
      plan,
      channel,
      env,
      hostPlatform,
      execFileSyncFn: runExec,
      warn
    })
    const stagedFiles = [...basePrebuiltStaged]
    stageSwarm({ prebuiltOnly: true, allowRepoStageDir: false, stagedFiles })
    stageHostDaemon({ prebuiltOnly: true, allowRepoStageDir: false, stagedFiles })
    log(
      `Staged prebuilt Psionic sidecar for ${target.target} into ${stagingDir}: ${stagedFiles.join(", ")}`
    )
    return {
      target,
      plan,
      stagingDir,
      skipped: false,
      supported: true,
      source: "prebuilt",
      stagedFiles,
      warning
    }
  }

  const psionicDirOverride = env["PSIONIC_DIR"]?.trim()
  const forceSourceBuild = env["OA_PSIONIC_BUILD_FROM_SOURCE"] === "1" || Boolean(psionicDirOverride)

  if (!forceSourceBuild) {
    const releaseDir = downloadPinnedPsionicRelease({
      target,
      env,
      execFileSyncFn: runExec,
      log
    })
    if (releaseDir) {
      const { stagedFiles: baseStagedFiles, warning } = stageFromArtifactDir({
        sourceDir: releaseDir,
        stagingDir,
        plan,
        channel,
        env,
        hostPlatform,
        execFileSyncFn: runExec,
        warn
      })
      const stagedFiles = [...baseStagedFiles]
      const qwen4Plan = resolveQwen4StagePlan(target)
      if (
        plan.backend === "metal" &&
        hostPlatform === "darwin" &&
        qwen4Plan.supported &&
        qwen4Plan.binaryName &&
        qwen4Plan.binaryFormat &&
        qwen4Plan.primaryKernel &&
        qwen4Plan.buildScriptRelPath &&
        !stagedFiles.includes(qwen4Plan.binaryName)
      ) {
        const qwen4Resolved = resolvePsionicScriptAndRoot({
          repoRoot,
          psionicDirOverride,
          scriptRelPath: qwen4Plan.buildScriptRelPath,
          env
        })
        if (qwen4Resolved) {
          const toolchain = resolveCoaxToolchain({
            repoRoot,
            sourceRepoRoot: qwen4Resolved.sourceRepoRoot,
            env,
            execFileSyncFn: runExec
          })
          if (toolchain) {
            const qwen4BuildDir = path.join(
              qwen4Resolved.sourceRepoRoot,
              "psionic",
              "build",
              `stage-${target.target}`
            )
            fs.mkdirSync(qwen4BuildDir, { recursive: true })
            runExec("bash", [qwen4Resolved.scriptPath, qwen4BuildDir], {
              cwd: qwen4Resolved.sourceRepoRoot,
              env: {
                ...env,
                COAX: toolchain.coaxBin,
                COAX_LIB_DIR: toolchain.coaxLibDir
              },
              stdio: "inherit"
            })
            const srcQwen4Bin = path.join(qwen4BuildDir, qwen4Plan.binaryName)
            const srcQwen4Kernel = path.join(qwen4BuildDir, qwen4Plan.primaryKernel)
            if (fs.existsSync(srcQwen4Bin) && fs.existsSync(srcQwen4Kernel)) {
              const destQwen4Bin = path.join(stagingDir, qwen4Plan.binaryName)
              const destQwen4Kernel = path.join(stagingDir, qwen4Plan.primaryKernel)
              fs.copyFileSync(srcQwen4Bin, destQwen4Bin)
              fs.chmodSync(destQwen4Bin, 0o755)
              validateStagedBinaryFile(destQwen4Bin, qwen4Plan.binaryFormat, {
                hostPlatform,
                execFileSyncFn: runExec
              })
              fs.copyFileSync(srcQwen4Kernel, destQwen4Kernel)
              validateKernelFile(destQwen4Kernel)
              stagedFiles.push(qwen4Plan.binaryName, qwen4Plan.primaryKernel)
            }
          }
        }
      }
      if (plan.backend === "metal") {
        stageTranscribeFallbackIfMissing({
          target, stagingDir, hostPlatform, env, runExec, stagedFiles,
          resolveScript: (scriptRelPath) => resolvePsionicScriptAndRoot({ repoRoot, psionicDirOverride, scriptRelPath, env }),
          resolveToolchain: (sourceRepoRoot) => resolveCoaxToolchain({ repoRoot, sourceRepoRoot, env, execFileSyncFn: runExec }),
          validateBinary: (fp, fmt) => validateStagedBinaryFile(fp, fmt, { hostPlatform, execFileSyncFn: runExec }),
          validateKernel: (kp) => validateKernelFile(kp)
        })
      }
      stageSwarm({ stagedFiles })
      stageHostDaemon({ stagedFiles })
      log(
        `Staged pinned Psionic ${PINNED_PSIONIC_RELEASE.tag} release for ${target.target} into ${stagingDir}: ${stagedFiles.join(", ")}`
      )
      return {
        target,
        plan,
        stagingDir,
        skipped: false,
        supported: true,
        source: "release",
        stagedFiles,
        warning
      }
    }
  }

  // Build from source using PSIONIC_DIR override or local/submodule psionic/platform/ build scripts.
  const primaryScriptResolved = plan.buildScriptRelPath
    ? resolvePsionicScriptAndRoot({
        repoRoot,
        psionicDirOverride,
        scriptRelPath: plan.buildScriptRelPath,
        env
      })
    : null
  const siblingPsionicRoot = path.resolve(repoRoot, "..", "psionic")
  const defaultSourceRoot =
    !fs.existsSync(path.join(repoRoot, "psionic", "platform")) &&
    fs.existsSync(path.join(repoRoot, "vendor", "psionic", "psionic", "platform"))
      ? path.join(repoRoot, "vendor", "psionic")
      : !fs.existsSync(path.join(repoRoot, "psionic", "platform")) &&
          fs.existsSync(path.join(siblingPsionicRoot, "psionic", "platform"))
        ? siblingPsionicRoot
        : repoRoot
  const sourceRepoRoot =
    primaryScriptResolved?.sourceRepoRoot ??
    (psionicDirOverride ? path.resolve(psionicDirOverride) : defaultSourceRoot)
  const toolchain = resolveCoaxToolchain({
    repoRoot,
    sourceRepoRoot,
    env,
    execFileSyncFn: runExec
  })
  if (!toolchain) {
    throw new Error(
      `Coax compiler not found for Psionic staging (${target.target}). Run coax/build.sh, set COAX, or provide OA_PSIONIC_PREBUILT_DIR.`
    )
  }

  const { coaxBin, coaxLibDir } = toolchain
  const buildScript = primaryScriptResolved?.scriptPath ?? path.join(sourceRepoRoot, plan.buildScriptRelPath!)
  const workBuildDir = path.join(sourceRepoRoot, "psionic", "build", `stage-${target.target}`)
  fs.mkdirSync(workBuildDir, { recursive: true })

  if (plan.backend === "metal") {
    if (hostPlatform !== "darwin") {
      throw new Error(
        `Building darwin-arm64 Psionic Metal sidecar requires macOS (host=${hostPlatform}). Build on Apple Silicon macOS or set OA_PSIONIC_PREBUILT_DIR.`
      )
    }
    runExec("bash", [buildScript, workBuildDir], {
      cwd: sourceRepoRoot,
      env: { ...env, COAX: coaxBin, COAX_LIB_DIR: coaxLibDir },
      stdio: "inherit"
    })
    const ergoResolved = resolvePsionicScriptAndRoot({
      repoRoot,
      psionicDirOverride,
      scriptRelPath: "psionic/platform/ergo-metal-build.sh",
      env
    })
    if (ergoResolved) {
      runExec("bash", [ergoResolved.scriptPath, workBuildDir], {
        cwd: ergoResolved.sourceRepoRoot,
        env: { ...env, COAX: coaxBin, COAX_LIB_DIR: coaxLibDir },
        stdio: "inherit"
      })
    }
    const qwen4Plan = resolveQwen4StagePlan(target)
    let qwen4SkipWarning: string | null = null
    if (qwen4Plan.supported && qwen4Plan.buildScriptRelPath) {
      const qwen4Resolved = resolvePsionicScriptAndRoot({
        repoRoot,
        psionicDirOverride,
        scriptRelPath: qwen4Plan.buildScriptRelPath,
        env
      })
      if (qwen4Resolved) {
        runExec("bash", [qwen4Resolved.scriptPath, workBuildDir], {
          cwd: qwen4Resolved.sourceRepoRoot,
          env: { ...env, COAX: coaxBin, COAX_LIB_DIR: coaxLibDir },
          stdio: "inherit"
        })
      } else {
        qwen4SkipWarning = `Skipping optional Qwen4 Metal sidecar build (${qwen4Plan.buildScriptRelPath} not found in ${sourceRepoRoot}).`
        warn(qwen4SkipWarning)
      }
    }
    buildTranscribeIfPresent({
      target, workBuildDir, runExec, env: { ...env, COAX: coaxBin, COAX_LIB_DIR: coaxLibDir },
      resolveScript: (scriptRelPath) => resolvePsionicScriptAndRoot({ repoRoot, psionicDirOverride, scriptRelPath, env })
    })
    const { stagedFiles: baseMetalStaged, warning } = stageFromArtifactDir({
      sourceDir: workBuildDir,
      stagingDir,
      plan,
      channel,
      env,
      hostPlatform,
      execFileSyncFn: runExec,
      warn
    })
    const stagedFiles = [...baseMetalStaged]
    stageSwarm({ coaxBin, stagedFiles })
    stageHostDaemon({ coaxBin, stagedFiles })
    log(
      `Built and staged Psionic Metal sidecar for ${target.target} into ${stagingDir}: ${stagedFiles.join(", ")}`
    )
    return {
      target,
      plan,
      stagingDir,
      skipped: false,
      supported: true,
      source: "built",
      stagedFiles,
      warning: warning ?? qwen4SkipWarning
    }
  }

  // CUDA targets: win32-x64, linux-x64, linux-arm64
  const nvccBin = findNvccBinary(env)
  const allowCuFallback = env["OA_ALLOW_CUDA_CU_FALLBACK"] === "1"
  if (!nvccBin) {
    if (!allowCuFallback || channel === "prod") {
      const check = resolveCudaKernelPolicy({
        channel,
        env,
        hasPtxb: false,
        hasCu: true
      })
      throw new Error(
        check.ok
          ? "nvcc is required to build inkling-kernels-cuda.ptxb"
          : check.error
      )
    }
  }

  const buildEnv: NodeJS.ProcessEnv = {
    ...env,
    COAX: coaxBin,
    COAX_LIB_DIR: coaxLibDir,
    TARGET: plan.cudaTarget ?? "linux",
    PTX_BUNDLE: nvccBin ? "1" : "0"
  }
  if (nvccBin) {
    buildEnv["NVCC"] = nvccBin
  }

  let cleanupDir: string | null = null
  try {
    if (target.os === "win32") {
      const toolchain = resolveWindowsCrossToolchain(env)
      if (!toolchain) {
        throw new Error(
          `Cannot build win32-x64 Psionic CUDA sidecar: neither x86_64-w64-mingw32-gcc nor zig+windres was found on PATH. Install mingw-w64, set CC/WINDRES, or set OA_PSIONIC_PREBUILT_DIR.`
        )
      }
      buildEnv["CC"] = toolchain.cc
      buildEnv["WINDRES"] = toolchain.windres
      cleanupDir = toolchain.cleanupDir
    } else if (target.os === "linux") {
      const hostCpu = hostArch === "arm64" ? "arm64" : "x64"
      if ((hostPlatform !== "linux" || hostCpu !== target.cpu) && !env["CC"]?.trim()) {
        throw new Error(
          `Cannot natively build ${target.target} Psionic CUDA sidecar on ${hostPlatform}-${hostArch}. Build on a matching Linux host, set cross CC, or set OA_PSIONIC_PREBUILT_DIR.`
        )
      }
    }

    runExec("bash", [buildScript, workBuildDir], {
      cwd: sourceRepoRoot,
      env: buildEnv,
      stdio: "inherit"
    })
    const qwen4CudaPlan = resolveQwen4StagePlan(target)
    if (qwen4CudaPlan.supported && qwen4CudaPlan.buildScriptRelPath) {
      const qwen4CudaResolved = resolvePsionicScriptAndRoot({
        repoRoot,
        psionicDirOverride,
        scriptRelPath: qwen4CudaPlan.buildScriptRelPath,
        env
      })
      if (qwen4CudaResolved) {
        runExec("bash", [qwen4CudaResolved.scriptPath, workBuildDir], {
          cwd: qwen4CudaResolved.sourceRepoRoot,
          env: buildEnv,
          stdio: "inherit"
        })
      } else {
        warn(
          `Skipping optional Qwen4 CUDA sidecar build (${qwen4CudaPlan.buildScriptRelPath} not found in ${sourceRepoRoot}).`
        )
      }
    }
  } finally {
    if (cleanupDir) {
      fs.rmSync(cleanupDir, { recursive: true, force: true })
    }
  }

  const { stagedFiles: baseCudaStaged, warning } = stageFromArtifactDir({
    sourceDir: workBuildDir,
    stagingDir,
    plan,
    channel,
    env,
    hostPlatform,
    execFileSyncFn: runExec,
    warn
  })
  const stagedFiles = [...baseCudaStaged]
  stageSwarm({ coaxBin, stagedFiles })
  stageHostDaemon({ coaxBin, stagedFiles })
  log(
    `Built and staged Psionic CUDA sidecar for ${target.target} into ${stagingDir}: ${stagedFiles.join(", ")}`
  )
  return {
    target,
    plan,
    stagingDir,
    skipped: false,
    supported: true,
    source: "built",
    stagedFiles,
    warning
  }
}

const isMain =
  typeof process.argv[1] === "string" &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))

if (isMain) {
  stagePsionic()
}
