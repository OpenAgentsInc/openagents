// Firm reason: 5 (thin Electron packaging staging binary/kernel validator and toolchain locator; holds no product logic)
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export type PsionicBinaryFormat = "macho-arm64" | "pe-x64" | "elf-x64" | "elf-arm64"

export interface BinaryValidationResult {
  readonly ok: boolean
  readonly detail: string
}

export interface WindowsCrossToolchain {
  readonly cc: string
  readonly windres: string
  readonly cleanupDir: string | null
}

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

export function isExecutableFile(filePath: string): boolean {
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

  const localVerified = verifyCoaxDir(path.join(repoRoot, "coax", "bin"))
  if (localVerified) {
    return localVerified
  }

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
