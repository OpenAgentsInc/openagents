/**
 * Unified native binary resolver for Psionic inference sidecars & `openagents-swarm`.
 *
 * Resolution order:
 * 1. Explicit env overrides (`OA_PSIONIC_BUNDLED_BIN_DIR`, `OA_PSIONIC_QWEN4_BIN`, `OPENAGENTS_SWARM_BIN`)
 * 2. Bundled npm platform `optionalDependencies` (`@openagentsinc/psionic-code-<os>-<arch>/bin/`)
 *    or sibling `bin/` next to a compiled `psionic-code` standalone executable
 * 3. Shared user install directory (`~/.openagents/bin/`)
 * 4. Optional SHA-256 verified fallback download from pinned `OpenAgentsInc/psionic` GitHub Releases
 */
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";

const execFileAsync = promisify(execFile);

export interface PinnedReleaseBinaryAsset {
  readonly filename: string;
  readonly sha256: string;
}

export type PsionicCudaKernelKind = "pq4a" | "glimmer" | "nemochonk";

export interface PinnedStandaloneKernelAsset {
  readonly filename: string;
  readonly sha256: string;
  readonly gzip?: boolean | undefined;
}

export interface PinnedCudaKernelAsset {
  readonly kind: PsionicCudaKernelKind;
  readonly label: string;
  readonly kernelFile: string;
  readonly fallbackSourceFile: string;
  readonly envOverrideKeys: readonly string[];
  readonly sha256ByPlatform: Readonly<Record<string, string>>;
  readonly uncompressedBytesByPlatform: Readonly<Record<string, number>>;
  readonly standaloneAssetByPlatform?: Readonly<Record<string, PinnedStandaloneKernelAsset>> | undefined;
}

export const PSIONIC_SIDECAR_RELEASE: {
  readonly repo: string
  readonly tag: string
  readonly assets: Readonly<Record<string, PinnedReleaseBinaryAsset>>
} = {
  repo: "OpenAgentsInc/psionic",
  tag: "v0.4.10",
  assets: {
    "darwin-arm64": {
      filename: "psionic-sidecar-v0.4.10-darwin-arm64.tar.gz",
      sha256: "6890214c5d90ec5f125eea6a32c789acb7c851fccc0f570d4579300ed2b513cd",
    },
    "linux-x64": {
      filename: "psionic-sidecar-v0.4.10-linux-x64.tar.gz",
      sha256: "89cab876ea0b9b9ff3b0e1833cfe330ebe88e91b43015273d11e7df8372ecec4",
    },
  },
};

/**
 * Pinned precompiled CUDA PTX/CUBIN kernel blobs (`*.ptxb`) excluded from base npm
 * platform packages (~331 MiB saved on Cloud-only / headless installs) and fetched
 * lazily on demand with SHA-256 verification during local `setup`, `models install`,
 * or first local CUDA sidecar boot (#14990).
 */
export const PSIONIC_CUDA_KERNEL_ASSETS: Readonly<
  Record<PsionicCudaKernelKind, PinnedCudaKernelAsset>
> = {
  pq4a: {
    kind: "pq4a",
    label: "PQ4A (Qwen4)",
    kernelFile: "qwen4-kernels-cuda.ptxb",
    fallbackSourceFile: "qwen4-kernels-cuda.cu",
    envOverrideKeys: ["OA_PSIONIC_QWEN4_KERNELS", "QWEN4_KERNELS_PATH"],
    sha256ByPlatform: {
      "linux-x64": "cfdf94f4e69b8fdabc5cfb6a67007b057f0b4b08eee787b0e07526caad06883c",
    },
    uncompressedBytesByPlatform: {
      "linux-x64": 274_891_400,
    },
  },
  glimmer: {
    kind: "glimmer",
    label: "Muse Glimmer 1.5",
    kernelFile: "glimmer-kernels-cuda.ptxb",
    fallbackSourceFile: "glimmer-kernels-cuda.cu",
    envOverrideKeys: ["OA_PSIONIC_GLIMMER_KERNELS", "GLIMMER_KERNELS_PATH"],
    sha256ByPlatform: {
      "linux-x64": "0d6150d826dbf06e7037531bf7aafd14d519aaa3a72d973ed6bbe4315b26a93c",
    },
    uncompressedBytesByPlatform: {
      "linux-x64": 48_159_267,
    },
  },
  nemochonk: {
    kind: "nemochonk",
    label: "Mistral 5 Nano (NemoChonk)",
    kernelFile: "nemochonk-kernels-cuda.ptxb",
    fallbackSourceFile: "nemochonk-kernels-cuda.cu",
    envOverrideKeys: ["OA_PSIONIC_NEMOCHONK_KERNELS", "NEMOCHONK_KERNELS_PATH"],
    sha256ByPlatform: {
      "linux-x64": "951493adef0c64c484b56b884c2b0acdf2a625863233f031fc5ce5ddf6dc9f6c",
    },
    uncompressedBytesByPlatform: {
      "linux-x64": 20_921_026,
    },
  },
};

export function kernelKindForEngineBinary(
  engineBinary: string,
): PsionicCudaKernelKind | undefined {
  const base = path.basename(engineBinary).replace(/\.exe$/i, "").toLowerCase();
  if (base === "psionic-qwen4-serve") return "pq4a";
  if (base === "psionic-glimmer-serve") return "glimmer";
  if (base === "psionic-nemochonk-serve") return "nemochonk";
  return undefined;
}

export function kernelKindForKernelFile(fileName: string): PsionicCudaKernelKind | undefined {
  const base = path.basename(fileName).toLowerCase();
  for (const asset of Object.values(PSIONIC_CUDA_KERNEL_ASSETS)) {
    if (base === asset.kernelFile || base === asset.fallbackSourceFile) {
      return asset.kind;
    }
  }
  return undefined;
}

export function platformTargetSlug(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string {
  return `${platform}-${arch}`;
}

export function platformNpmPackageName(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string {
  return `@openagentsinc/psionic-code-${platformTargetSlug(platform, arch)}`;
}

/**
 * Locate candidate directories containing bundled native Psionic & swarm binaries
 * (e.g. from npm platform `optionalDependencies` or a compiled standalone CLI bundle).
 */
export function resolveBundledPsionicBinDirs(opts: {
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly execPath?: string | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly arch?: string | undefined;
} = {}): readonly string[] {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const slug = platformTargetSlug(platform, arch);
  const dirs: string[] = [];

  const envDir = env["OA_PSIONIC_BUNDLED_BIN_DIR"]?.trim();
  if (envDir) dirs.push(envDir);

  const execPath = opts.execPath ?? process.execPath;
  if (execPath) {
    const execDir = path.dirname(execPath);
    dirs.push(execDir, path.join(execDir, "psionic"), path.join(execDir, "..", "bin"));
  }

  // Probe standard node_modules layout for `@openagentsinc/psionic-code-<os>-<arch>/bin`
  const pkgName = platformNpmPackageName(platform, arch);
  const probeRoots = [
    process.cwd(),
    path.dirname(execPath),
    path.resolve(path.dirname(execPath), ".."),
    path.resolve(path.dirname(execPath), "..", "lib", "node_modules"),
  ];
  for (const root of probeRoots) {
    dirs.push(
      path.join(root, "node_modules", pkgName, "bin"),
      path.join(root, pkgName, "bin"),
      path.join(root, "resources", "psionic", slug),
    );
  }

  const seen = new Set<string>();
  const existing: string[] = [];
  for (const dir of dirs) {
    const resolved = path.resolve(dir);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    try {
      if (fs.statSync(resolved).isDirectory()) {
        existing.push(resolved);
      }
    } catch {
      // ignore absent dir
    }
  }
  return existing;
}

export const PSIONIC_RELEASE_SERVE_BINARIES = [
  "psionic-qwen4-serve",
  "psionic-zealot-gate-serve",
  "psionic-nemochonk-serve",
  "psionic-glimmer-serve",
  "psionic-inkling-serve",
] as const;

export function resolveZealotGateServeBinaryPath(opts: {
  readonly homeDir?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly arch?: string | undefined;
  readonly bundledBinDirs?: readonly string[] | undefined;
} = {}): string | null {
  const env = opts.env ?? process.env;
  const homeDir = opts.homeDir ?? os.homedir();
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const slug = platformTargetSlug(platform, arch);
  const exeName =
    platform === "win32" ? "psionic-zealot-gate-serve.exe" : "psionic-zealot-gate-serve";

  const explicit =
    env["OA_PSIONIC_ZEALOT_BIN"]?.trim() || env["PSIONIC_ZEALOT_BIN"]?.trim();
  if (explicit) {
    try {
      const st = fs.statSync(explicit);
      if (st.isFile() && st.size > 0) return explicit;
    } catch {
      // ignore missing override
    }
  }

  const candidateDirs: string[] = [];
  const psionicDir = env["PSIONIC_DIR"]?.trim();
  if (psionicDir) {
    candidateDirs.push(
      psionicDir,
      path.join(psionicDir, slug),
      path.join(psionicDir, "psionic", "build"),
      path.join(psionicDir, "psionic", "build", `stage-${slug}`),
      path.join(psionicDir, "build"),
    );
  }
  const prebuiltDir = env["OA_PSIONIC_PREBUILT_DIR"]?.trim();
  if (prebuiltDir) {
    candidateDirs.push(prebuiltDir, path.join(prebuiltDir, slug));
  }
  const bundled = opts.bundledBinDirs ?? resolveBundledPsionicBinDirs({ env, platform, arch });
  candidateDirs.push(...bundled, path.join(homeDir, ".openagents", "bin"));

  return resolveExecutableInDirs(exeName, candidateDirs);
}

export function resolveDragoonServeBinaryPath(opts: {
  readonly homeDir?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly arch?: string | undefined;
  readonly bundledBinDirs?: readonly string[] | undefined;
} = {}): string | null {
  const env = opts.env ?? process.env;
  const homeDir = opts.homeDir ?? os.homedir();
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const slug = platformTargetSlug(platform, arch);
  const exeName =
    platform === "win32" ? "psionic-dragoon-serve.exe" : "psionic-dragoon-serve";

  const explicit =
    env["OA_PSIONIC_DRAGOON_BIN"]?.trim() || env["PSIONIC_DRAGOON_BIN"]?.trim();
  if (explicit) {
    try {
      const st = fs.statSync(explicit);
      if (st.isFile() && st.size > 0) return explicit;
    } catch {
      // ignore missing override
    }
  }

  const candidateDirs: string[] = [];
  const psionicDir = env["PSIONIC_DIR"]?.trim();
  if (psionicDir) {
    candidateDirs.push(
      psionicDir,
      path.join(psionicDir, slug),
      path.join(psionicDir, "psionic", "build"),
      path.join(psionicDir, "psionic", "build", `stage-${slug}`),
      path.join(psionicDir, "build", "dragoon-serve"),
      path.join(psionicDir, "build"),
    );
  }
  const prebuiltDir = env["OA_PSIONIC_PREBUILT_DIR"]?.trim();
  if (prebuiltDir) {
    candidateDirs.push(prebuiltDir, path.join(prebuiltDir, slug));
  }
  const bundled = opts.bundledBinDirs ?? resolveBundledPsionicBinDirs({ env, platform, arch });
  candidateDirs.push(...bundled, path.join(homeDir, ".openagents", "bin"));

  return resolveExecutableInDirs(exeName, candidateDirs);
}

export function resolveExecutableInDirs(
  binaryName: string,
  dirs: readonly string[],
): string | null {
  for (const dir of dirs) {
    const full = path.join(dir, binaryName);
    try {
      const st = fs.statSync(full);
      if (st.isFile() && st.size > 0) {
        return full;
      }
    } catch {
      // ignore missing
    }
  }
  return null;
}

export interface EnsurePsionicBinariesOptions {
  readonly homeDir?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly arch?: string | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly onProgress?: ((msg: string) => void) | undefined;
  /**
   * When specified, only install CUDA `.ptxb`/`.cu` kernels for these model families
   * (while still installing all lightweight serve binaries) so single-pack installs
   * avoid unpacking unused 20–265 MiB CUDA kernel blobs.
   */
  readonly onlyKernelKinds?: readonly PsionicCudaKernelKind[] | undefined;
}

export interface ResolveLocalCudaKernelOptions {
  readonly homeDir?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly arch?: string | undefined;
  readonly binaryPath?: string | undefined;
  readonly bundledBinDirs?: readonly string[] | undefined;
  readonly releaseTag?: string | undefined;
  readonly allowCuFallback?: boolean | undefined;
}

export interface EnsurePsionicCudaKernelOptions {
  readonly homeDir?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly arch?: string | undefined;
  readonly binaryPath?: string | undefined;
  readonly bundledBinDirs?: readonly string[] | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly onProgress?: ((msg: string) => void) | undefined;
  readonly releaseOverride?: {
    readonly tag?: string | undefined;
    readonly bundleAsset?: PinnedReleaseBinaryAsset | undefined;
    readonly kernelSha256?: string | undefined;
    readonly standaloneAsset?: PinnedStandaloneKernelAsset | undefined;
  } | undefined;
}

export interface EnsurePsionicCudaKernelResult {
  readonly installed: boolean;
  readonly downloaded: boolean;
  readonly kernelsPath: string | null;
  readonly source: "not-needed" | "local-cache" | "standalone-asset" | "release-bundle" | "unavailable";
  readonly reason?: string | undefined;
}

/**
 * In-place ELF64 sanitizer that rewrites Nix-store dynamic linker paths
 * (`/nix/store/...-glibc-.../lib/ld-linux-x86-64.so.2`) to the standard FHS
 * interpreter (`/lib64/ld-linux-x86-64.so.2` on x86_64, `/lib/ld-linux-aarch64.so.1`
 * on aarch64) and clears `/nix/store/` `DT_RPATH`/`DT_RUNPATH` entries so
 * prebuilt Linux sidecars execute cleanly on non-Nix distros (Arch/Omarchy, Ubuntu, Debian, Fedora).
 */
export function sanitizeLinuxElfNixInterpreter(buf: Buffer): {
  readonly patched: boolean;
  readonly previousInterpreter?: string | undefined;
  readonly newInterpreter?: string | undefined;
} {
  if (
    buf.length < 64 ||
    buf[0] !== 0x7f ||
    buf[1] !== 0x45 ||
    buf[2] !== 0x4c ||
    buf[3] !== 0x46 ||
    buf[4] !== 2 || // ELFCLASS64
    buf[5] !== 1 // ELFDATA2LSB
  ) {
    return { patched: false };
  }

  const eMachine = buf.readUInt16LE(18);
  const fhsInterp =
    eMachine === 62
      ? "/lib64/ld-linux-x86-64.so.2"
      : eMachine === 183
        ? "/lib/ld-linux-aarch64.so.1"
        : undefined;
  if (!fhsInterp) {
    return { patched: false };
  }

  const ePhoff = Number(buf.readBigUInt64LE(32));
  const eShoff = Number(buf.readBigUInt64LE(40));
  const ePhentsize = buf.readUInt16LE(54);
  const ePhnum = buf.readUInt16LE(56);
  const eShentsize = buf.readUInt16LE(58);
  const eShnum = buf.readUInt16LE(60);

  let patched = false;
  let previousInterpreter: string | undefined;
  let patchedInterpOffset = -1;
  const fhsBytes = Buffer.from(`${fhsInterp}\0`, "utf8");

  if (ePhoff > 0 && ePhentsize >= 56 && ePhoff + ePhnum * ePhentsize <= buf.length) {
    for (let i = 0; i < ePhnum; i += 1) {
      const off = ePhoff + i * ePhentsize;
      const pType = buf.readUInt32LE(off);
      if (pType !== 3) continue; // PT_INTERP
      const pOffset = Number(buf.readBigUInt64LE(off + 8));
      const pFilesz = Number(buf.readBigUInt64LE(off + 32));
      if (pOffset <= 0 || pFilesz <= 0 || pOffset + pFilesz > buf.length) continue;
      const rawInterp = buf
        .subarray(pOffset, pOffset + pFilesz)
        .toString("utf8")
        .replace(/\0+$/, "");
      if (rawInterp.startsWith("/nix/store/") && pFilesz >= fhsBytes.length) {
        previousInterpreter = rawInterp;
        buf.fill(0, pOffset, pOffset + pFilesz);
        fhsBytes.copy(buf, pOffset);
        buf.writeBigUInt64LE(BigInt(fhsBytes.length), off + 32); // p_filesz
        buf.writeBigUInt64LE(BigInt(fhsBytes.length), off + 40); // p_memsz
        patchedInterpOffset = pOffset;
        patched = true;
      }
    }
  }

  if (eShoff > 0 && eShentsize >= 64 && eShoff + eShnum * eShentsize <= buf.length) {
    const sections: Array<{
      readonly shOff: number;
      readonly shType: number;
      readonly dataOffset: number;
      readonly dataSize: number;
      readonly shLink: number;
    }> = [];
    for (let i = 0; i < eShnum; i += 1) {
      const shOff = eShoff + i * eShentsize;
      const shType = buf.readUInt32LE(shOff + 4);
      const dataOffset = Number(buf.readBigUInt64LE(shOff + 24));
      const dataSize = Number(buf.readBigUInt64LE(shOff + 32));
      const shLink = buf.readUInt32LE(shOff + 40);
      sections.push({ shOff, shType, dataOffset, dataSize, shLink });
      if (patchedInterpOffset > 0 && shType === 1 && dataOffset === patchedInterpOffset) {
        buf.writeBigUInt64LE(BigInt(fhsBytes.length), shOff + 32);
      }
    }

    for (const sec of sections) {
      if (sec.shType !== 6) continue; // SHT_DYNAMIC
      const strSec = sections[sec.shLink];
      if (!strSec || strSec.dataOffset <= 0 || strSec.dataOffset + strSec.dataSize > buf.length) {
        continue;
      }
      const end = Math.min(buf.length, sec.dataOffset + sec.dataSize);
      for (let pos = sec.dataOffset; pos + 16 <= end; pos += 16) {
        const dTag = buf.readBigInt64LE(pos);
        if (dTag === 0n) break;
        if (dTag === 15n || dTag === 29n) {
          // DT_RPATH (15) or DT_RUNPATH (29)
          const strIdx = Number(buf.readBigUInt64LE(pos + 8));
          const absPos = strSec.dataOffset + strIdx;
          if (absPos >= strSec.dataOffset && absPos < strSec.dataOffset + strSec.dataSize) {
            let nulPos = absPos;
            while (nulPos < strSec.dataOffset + strSec.dataSize && buf[nulPos] !== 0) {
              nulPos += 1;
            }
            const rpath = buf.subarray(absPos, nulPos).toString("utf8");
            if (rpath.includes("/nix/store/")) {
              buf.fill(0, absPos, nulPos);
              buf.copy(buf, pos, pos + 16, end);
              buf.fill(0, end - 16, end);
              pos -= 16;
              patched = true;
            }
          }
        }
      }
    }
  }

  return patched
    ? { patched: true, previousInterpreter, newInterpreter: fhsInterp }
    : { patched: false };
}

export function sanitizeLinuxElfFileInPlace(filePath: string): boolean {
  try {
    const fd = fs.openSync(filePath, "r");
    const magic = Buffer.alloc(6);
    const readBytes = fs.readSync(fd, magic, 0, 6, 0);
    fs.closeSync(fd);
    if (
      readBytes < 6 ||
      magic[0] !== 0x7f ||
      magic[1] !== 0x45 ||
      magic[2] !== 0x4c ||
      magic[3] !== 0x46
    ) {
      return false;
    }
    const full = fs.readFileSync(filePath);
    const res = sanitizeLinuxElfNixInterpreter(full);
    if (!res.patched) return false;
    const st = fs.statSync(filePath);
    const tmp = `${filePath}.${process.pid}.elfpatch`;
    fs.writeFileSync(tmp, full, { mode: st.mode });
    fs.renameSync(tmp, filePath);
    return true;
  } catch {
    return false;
  }
}

export interface LinuxElfSymbolVersionReport {
  readonly isElf64: boolean;
  readonly endianness?: "little" | "big" | undefined;
  readonly machine?: "x86_64" | "aarch64" | "other" | undefined;
  readonly machineCode?: number | undefined;
  readonly interpreter?: string | undefined;
  readonly neededLibraries: readonly string[];
  readonly hasDynamicLibstdcxx: boolean;
  readonly versionsByLibrary: Readonly<Record<string, readonly string[]>>;
  readonly symbolVersions: readonly string[];
  readonly glibcVersions: readonly string[];
  readonly maxGlibcVersion: string | null;
  readonly glibcxxVersions: readonly string[];
  readonly maxGlibcxxVersion: string | null;
  readonly cxxabiVersions: readonly string[];
  readonly maxCxxabiVersion: string | null;
  readonly undefinedIsoc23Symbols: readonly string[];
}

export interface AssertLinuxSidecarGlibcOptions {
  readonly maxGlibc?: string | undefined;
  readonly allowLibstdcxxDynamic?: boolean | undefined;
  readonly label?: string | undefined;
}

export function compareDotVersions(a: string, b: string): number {
  const aParts = a.split(".").map((s) => Number.parseInt(s, 10));
  const bParts = b.split(".").map((s) => Number.parseInt(s, 10));
  const len = Math.max(aParts.length, bParts.length);
  for (let i = 0; i < len; i += 1) {
    const av = aParts[i] ?? 0;
    const bv = bParts[i] ?? 0;
    if (Number.isNaN(av) || Number.isNaN(bv)) {
      return a.localeCompare(b);
    }
    if (av !== bv) {
      return av < bv ? -1 : 1;
    }
  }
  return 0;
}

function readElfCString(
  buf: Buffer,
  tableOffset: number,
  tableSize: number,
  strOffset: number,
): string {
  if (
    tableOffset < 0 ||
    tableSize <= 0 ||
    tableOffset + tableSize > buf.length ||
    strOffset < 0 ||
    strOffset >= tableSize
  ) {
    return "";
  }
  const start = tableOffset + strOffset;
  const endLimit = tableOffset + tableSize;
  let end = start;
  while (end < endLimit && buf[end] !== 0) {
    end += 1;
  }
  return buf.subarray(start, end).toString("utf8");
}

const LIBSTDCXX_SONAME_RE = /^(?:.*\/)?libstdc\+\+\.so(?:\..+)?$/;
const NUMERIC_DOT_VER_RE = /^\d+(?:\.\d+)*$/;

/**
 * Pure-TypeScript ELF64 `.gnu.version_r` (`SHT_GNU_verneed` / `DT_VERNEED`),
 * `.dynamic` (`DT_NEEDED`), and `.dynsym` inspector (supports both little-endian
 * and big-endian ELF64 on `x86_64` and `aarch64` with zero `readelf`/`objdump` dependency).
 */
export function inspectLinuxElfSymbolVersions(buf: Buffer): LinuxElfSymbolVersionReport {
  const emptyReport: LinuxElfSymbolVersionReport = {
    isElf64: false,
    neededLibraries: [],
    hasDynamicLibstdcxx: false,
    versionsByLibrary: {},
    symbolVersions: [],
    glibcVersions: [],
    maxGlibcVersion: null,
    glibcxxVersions: [],
    maxGlibcxxVersion: null,
    cxxabiVersions: [],
    maxCxxabiVersion: null,
    undefinedIsoc23Symbols: [],
  };

  if (
    buf.length < 64 ||
    buf[0] !== 0x7f ||
    buf[1] !== 0x45 ||
    buf[2] !== 0x4c ||
    buf[3] !== 0x46 ||
    buf[4] !== 2 // ELFCLASS64
  ) {
    return emptyReport;
  }

  const eiData = buf[5];
  if (eiData !== 1 && eiData !== 2) {
    return emptyReport;
  }
  const le = eiData === 1;
  const endianness = le ? "little" : "big";

  const u16 = (off: number): number => (le ? buf.readUInt16LE(off) : buf.readUInt16BE(off));
  const u32 = (off: number): number => (le ? buf.readUInt32LE(off) : buf.readUInt32BE(off));
  const u64 = (off: number): number =>
    Number(le ? buf.readBigUInt64LE(off) : buf.readBigUInt64BE(off));
  const i64 = (off: number): bigint => (le ? buf.readBigInt64LE(off) : buf.readBigInt64BE(off));

  const machineCode = u16(18);
  const machine =
    machineCode === 62 ? "x86_64" : machineCode === 183 ? "aarch64" : ("other" as const);

  const ePhoff = u64(32);
  const eShoff = u64(40);
  const ePhentsize = u16(54);
  const ePhnum = u16(56);
  const eShentsize = u16(58);
  const eShnum = u16(60);

  let interpreter: string | undefined;
  const loadSegments: Array<{
    readonly vaddr: number;
    readonly offset: number;
    readonly filesz: number;
  }> = [];
  let ptDynamic: { readonly offset: number; readonly filesz: number } | undefined;

  if (ePhoff > 0 && ePhentsize >= 56 && ePhoff + ePhnum * ePhentsize <= buf.length) {
    for (let i = 0; i < ePhnum; i += 1) {
      const phOff = ePhoff + i * ePhentsize;
      const pType = u32(phOff);
      const pOffset = u64(phOff + 8);
      const pVaddr = u64(phOff + 16);
      const pFilesz = u64(phOff + 32);
      if (pOffset < 0 || pFilesz < 0 || pOffset + pFilesz > buf.length) continue;
      if (pType === 1 && pFilesz > 0) {
        loadSegments.push({ vaddr: pVaddr, offset: pOffset, filesz: pFilesz });
      } else if (pType === 2 && pFilesz >= 16) {
        ptDynamic = { offset: pOffset, filesz: pFilesz };
      } else if (pType === 3 && pFilesz > 0) {
        interpreter = buf
          .subarray(pOffset, pOffset + pFilesz)
          .toString("utf8")
          .replace(/\0+$/, "");
      }
    }
  }

  const neededSet = new Set<string>();
  const versionsByLibMap = new Map<string, Set<string>>();
  const allVersionsSet = new Set<string>();
  const undefinedIsoc23Set = new Set<string>();

  const recordVersion = (libName: string, verName: string): void => {
    allVersionsSet.add(verName);
    let set = versionsByLibMap.get(libName);
    if (!set) {
      set = new Set<string>();
      versionsByLibMap.set(libName, set);
    }
    set.add(verName);
  };

  const parseVerneedTable = (
    vnOffset: number,
    vnSize: number,
    maxEntries: number,
    strOffset: number,
    strSize: number,
  ): void => {
    if (vnOffset <= 0 || vnSize < 16 || vnOffset + vnSize > buf.length) return;
    let vnRel = 0;
    const seenVn = new Set<number>();
    const entryCap = maxEntries > 0 ? Math.min(maxEntries, 4096) : 4096;
    for (let idx = 0; idx < entryCap; idx += 1) {
      if (seenVn.has(vnRel) || vnRel < 0 || vnRel + 16 > vnSize) break;
      seenVn.add(vnRel);
      const vnAbs = vnOffset + vnRel;
      const vnCnt = u16(vnAbs + 2);
      const vnFile = u32(vnAbs + 4);
      const vnAux = u32(vnAbs + 8);
      const vnNext = u32(vnAbs + 12);

      const libFile = readElfCString(buf, strOffset, strSize, vnFile);
      if (libFile) {
        neededSet.add(libFile);
      }
      const libKey = libFile || "<unknown>";

      let auxRel = vnRel + vnAux;
      const seenAux = new Set<number>();
      for (let a = 0; a < vnCnt && a < 4096; a += 1) {
        if (seenAux.has(auxRel) || auxRel < 0 || auxRel + 16 > vnSize) break;
        seenAux.add(auxRel);
        const auxAbs = vnOffset + auxRel;
        const vnaName = u32(auxAbs + 8);
        const vnaNext = u32(auxAbs + 12);
        const verName = readElfCString(buf, strOffset, strSize, vnaName);
        if (verName) {
          recordVersion(libKey, verName);
        }
        if (vnaNext === 0) break;
        auxRel += vnaNext;
      }

      if (vnNext === 0) break;
      vnRel += vnNext;
    }
  };

  let parsedSectionVerneed = false;

  if (eShoff > 0 && eShentsize >= 64 && eShoff + eShnum * eShentsize <= buf.length) {
    const sections: Array<{
      readonly shType: number;
      readonly dataOffset: number;
      readonly dataSize: number;
      readonly shLink: number;
      readonly shInfo: number;
      readonly shEntsize: number;
    }> = [];
    for (let i = 0; i < eShnum; i += 1) {
      const shOff = eShoff + i * eShentsize;
      sections.push({
        shType: u32(shOff + 4),
        dataOffset: u64(shOff + 24),
        dataSize: u64(shOff + 32),
        shLink: u32(shOff + 40),
        shInfo: u32(shOff + 44),
        shEntsize: u64(shOff + 56),
      });
    }

    for (const sec of sections) {
      if (sec.dataOffset <= 0 || sec.dataSize <= 0 || sec.dataOffset + sec.dataSize > buf.length) {
        continue;
      }
      const strSec = sections[sec.shLink];
      if (!strSec || strSec.dataOffset <= 0 || strSec.dataOffset + strSec.dataSize > buf.length) {
        continue;
      }

      if (sec.shType === 6) {
        // SHT_DYNAMIC: collect DT_NEEDED (d_tag == 1)
        const end = sec.dataOffset + sec.dataSize;
        for (let pos = sec.dataOffset; pos + 16 <= end; pos += 16) {
          const dTag = i64(pos);
          if (dTag === 0n) break;
          if (dTag === 1n) {
            const needed = readElfCString(buf, strSec.dataOffset, strSec.dataSize, u64(pos + 8));
            if (needed) neededSet.add(needed);
          }
        }
      } else if (sec.shType === 0x6ffffffe) {
        // SHT_GNU_verneed (.gnu.version_r)
        parseVerneedTable(
          sec.dataOffset,
          sec.dataSize,
          sec.shInfo,
          strSec.dataOffset,
          strSec.dataSize,
        );
        parsedSectionVerneed = true;
      } else if (sec.shType === 11) {
        // SHT_DYNSYM: inspect SHN_UNDEF symbols for unshimmed __isoc23_* imports
        const entSize = sec.shEntsize >= 24 ? sec.shEntsize : 24;
        const end = sec.dataOffset + sec.dataSize;
        for (let pos = sec.dataOffset; pos + 24 <= end; pos += entSize) {
          const stName = u32(pos);
          const stShndx = u16(pos + 6);
          if (stShndx === 0 && stName > 0) {
            const rawSym = readElfCString(buf, strSec.dataOffset, strSec.dataSize, stName);
            const sym = rawSym.split("@")[0] ?? rawSym;
            if (sym.startsWith("__isoc23_")) {
              undefinedIsoc23Set.add(sym);
            }
          }
        }
      }
    }
  }

  // Fallback for section-stripped ELF64 binaries via PT_DYNAMIC + PT_LOAD vaddr mapping
  if (!parsedSectionVerneed && ptDynamic && loadSegments.length > 0) {
    const vaddrToOffset = (vaddr: number): number | undefined => {
      for (const seg of loadSegments) {
        if (vaddr >= seg.vaddr && vaddr < seg.vaddr + seg.filesz) {
          return seg.offset + (vaddr - seg.vaddr);
        }
      }
      return undefined;
    };

    let dtStrtabVaddr = 0;
    let dtStrsz = 0;
    let dtVerneedVaddr = 0;
    let dtVerneedNum = 0;
    const neededStrOffsets: number[] = [];
    const dynEnd = ptDynamic.offset + ptDynamic.filesz;

    for (let pos = ptDynamic.offset; pos + 16 <= dynEnd; pos += 16) {
      const dTag = BigInt.asUintN(64, i64(pos));
      if (dTag === 0n) break;
      const dVal = u64(pos + 8);
      if (dTag === 1n) neededStrOffsets.push(dVal);
      else if (dTag === 5n) dtStrtabVaddr = dVal;
      else if (dTag === 10n) dtStrsz = dVal;
      else if (dTag === 0x6ffffffen) dtVerneedVaddr = dVal;
      else if (dTag === 0x6fffffffn) dtVerneedNum = dVal;
    }

    const strFileOffset = dtStrtabVaddr > 0 ? vaddrToOffset(dtStrtabVaddr) : undefined;
    if (strFileOffset !== undefined && dtStrsz > 0 && strFileOffset + dtStrsz <= buf.length) {
      for (const off of neededStrOffsets) {
        const needed = readElfCString(buf, strFileOffset, dtStrsz, off);
        if (needed) neededSet.add(needed);
      }
      const vnFileOffset = dtVerneedVaddr > 0 ? vaddrToOffset(dtVerneedVaddr) : undefined;
      if (vnFileOffset !== undefined && vnFileOffset < buf.length) {
        parseVerneedTable(
          vnFileOffset,
          buf.length - vnFileOffset,
          dtVerneedNum,
          strFileOffset,
          dtStrsz,
        );
      }
    }
  }

  const neededLibraries = [...neededSet];
  const hasDynamicLibstdcxx = neededLibraries.some((lib) => LIBSTDCXX_SONAME_RE.test(lib));

  const versionsByLibrary: Record<string, readonly string[]> = {};
  for (const [lib, set] of versionsByLibMap.entries()) {
    versionsByLibrary[lib] = [...set].sort();
  }

  const symbolVersions = [...allVersionsSet].sort();
  const glibcSet = new Set<string>();
  const glibcxxSet = new Set<string>();
  const cxxabiSet = new Set<string>();

  for (const ver of symbolVersions) {
    if (ver.startsWith("GLIBC_")) {
      const v = ver.slice("GLIBC_".length);
      if (NUMERIC_DOT_VER_RE.test(v)) glibcSet.add(v);
    } else if (ver.startsWith("GLIBCXX_")) {
      const v = ver.slice("GLIBCXX_".length);
      if (NUMERIC_DOT_VER_RE.test(v)) glibcxxSet.add(v);
    } else if (ver.startsWith("CXXABI_")) {
      const v = ver.slice("CXXABI_".length);
      if (NUMERIC_DOT_VER_RE.test(v)) cxxabiSet.add(v);
    }
  }

  const glibcVersions = [...glibcSet].sort(compareDotVersions);
  const glibcxxVersions = [...glibcxxSet].sort(compareDotVersions);
  const cxxabiVersions = [...cxxabiSet].sort(compareDotVersions);

  return {
    isElf64: true,
    endianness,
    machine,
    machineCode,
    interpreter,
    neededLibraries,
    hasDynamicLibstdcxx,
    versionsByLibrary,
    symbolVersions,
    glibcVersions,
    maxGlibcVersion: glibcVersions.length > 0 ? glibcVersions[glibcVersions.length - 1]! : null,
    glibcxxVersions,
    maxGlibcxxVersion:
      glibcxxVersions.length > 0 ? glibcxxVersions[glibcxxVersions.length - 1]! : null,
    cxxabiVersions,
    maxCxxabiVersion: cxxabiVersions.length > 0 ? cxxabiVersions[cxxabiVersions.length - 1]! : null,
    undefinedIsoc23Symbols: [...undefinedIsoc23Set].sort(),
  };
}

/**
 * Release & bundle gate asserting that an ELF64 Linux sidecar binary requires
 * no `GLIBC_` version newer than `maxGlibc` (default `"2.34"`), zero `GLIBC_PRIVATE`
 * or undefined `__isoc23_*` symbols, and zero dynamic `libstdc++.so` dependencies
 * unless explicitly permitted.
 */
export function assertLinuxSidecarGlibcCompatibility(
  buf: Buffer,
  opts: AssertLinuxSidecarGlibcOptions = {},
): LinuxElfSymbolVersionReport {
  const maxGlibc = opts.maxGlibc ?? "2.34";
  const allowLibstdcxxDynamic = opts.allowLibstdcxxDynamic ?? false;
  const prefix = opts.label ? `[${opts.label}] ` : "";

  const report = inspectLinuxElfSymbolVersions(buf);
  if (!report.isElf64) {
    throw new Error(`${prefix}Expected an ELF64 Linux binary.`);
  }

  if (report.symbolVersions.includes("GLIBC_PRIVATE")) {
    throw new Error(`${prefix}Forbidden GLIBC_PRIVATE symbol version dependency.`);
  }

  const tooNewGlibc = report.glibcVersions.filter((v) => compareDotVersions(v, maxGlibc) > 0);
  if (tooNewGlibc.length > 0) {
    throw new Error(
      `${prefix}Linux sidecar requires GLIBC_${tooNewGlibc.join(", GLIBC_")} > max allowed GLIBC_${maxGlibc} (link linux-glibc-compat.c with -Wl,--wrap=fmod -Wl,--wrap=fmodf).`,
    );
  }

  if (report.undefinedIsoc23Symbols.length > 0) {
    throw new Error(
      `${prefix}Linux sidecar contains unshimmed C23 glibc 2.38+ symbols: ${report.undefinedIsoc23Symbols.join(", ")}.`,
    );
  }

  if (!allowLibstdcxxDynamic && report.hasDynamicLibstdcxx) {
    throw new Error(
      `${prefix}Linux sidecar dynamically links libstdc++.so (${report.neededLibraries.join(", ")}); link with -static-libstdc++ -static-libgcc.`,
    );
  }

  return report;
}

function isNonEmptyFileSync(filePath: string): boolean {
  try {
    const st = fs.statSync(filePath);
    return st.isFile() && st.size > 0;
  } catch {
    return false;
  }
}

function kernelReleaseTagStampPath(binDir: string, kernelFile: string): string {
  return path.join(binDir, `.${kernelFile}.release-tag`);
}

function isManagedKernelStaleForTag(filePath: string, expectedTag: string): boolean {
  const stampPath = kernelReleaseTagStampPath(path.dirname(filePath), path.basename(filePath));
  try {
    const recorded = fs.readFileSync(stampPath, "utf8").trim();
    return recorded.length > 0 && recorded !== expectedTag;
  } catch {
    // No release-tag stamp -> user-placed or dev-built kernel; never clobber/treat as stale.
    return false;
  }
}

/**
 * Resolve an already-present local CUDA kernel file (`.ptxb`, or optional `.cu` fallback)
 * across explicit env overrides, `PSIONIC_DIR`, `OA_PSIONIC_PREBUILT_DIR`, sibling binary dir,
 * bundled npm bin dirs, and `~/.openagents/bin/` without performing any network I/O.
 */
export function resolveLocalCudaKernelPath(
  kind: PsionicCudaKernelKind,
  opts: ResolveLocalCudaKernelOptions = {},
): string | null {
  const platform = opts.platform ?? process.platform;
  if (platform === "darwin") return null;
  const arch = opts.arch ?? process.arch;
  const env = opts.env ?? process.env;
  const homeDir = opts.homeDir ?? os.homedir();
  const slug = platformTargetSlug(platform, arch);
  const spec = PSIONIC_CUDA_KERNEL_ASSETS[kind];
  const expectedTag = opts.releaseTag ?? PSIONIC_SIDECAR_RELEASE.tag;

  for (const key of spec.envOverrideKeys) {
    const explicit = env[key]?.trim();
    if (explicit && isNonEmptyFileSync(explicit)) {
      return explicit;
    }
  }

  const candidateDirs: string[] = [];
  const psionicDir = env["PSIONIC_DIR"]?.trim();
  if (psionicDir) {
    candidateDirs.push(
      psionicDir,
      path.join(psionicDir, slug),
      path.join(psionicDir, "psionic", "build"),
      path.join(psionicDir, "psionic", "build", `stage-${slug}`),
      path.join(psionicDir, "build"),
    );
  }
  const prebuiltDir = env["OA_PSIONIC_PREBUILT_DIR"]?.trim();
  if (prebuiltDir) {
    candidateDirs.push(prebuiltDir, path.join(prebuiltDir, slug));
  }
  if (opts.binaryPath) {
    const binDir = path.dirname(opts.binaryPath);
    candidateDirs.push(binDir, path.resolve(binDir, "..", "cuda"));
  }
  for (const dir of opts.bundledBinDirs ?? []) {
    if (dir) {
      candidateDirs.push(dir, path.join(dir, slug));
    }
  }
  const userBinDir = path.join(homeDir, ".openagents", "bin");
  candidateDirs.push(userBinDir);

  const seenDirs = new Set<string>();
  const normalizedDirs: string[] = [];
  for (const dir of candidateDirs) {
    const resolved = path.resolve(dir);
    if (seenDirs.has(resolved)) continue;
    seenDirs.add(resolved);
    normalizedDirs.push(resolved);
  }

  const fileNames = opts.allowCuFallback
    ? [spec.kernelFile, spec.fallbackSourceFile]
    : [spec.kernelFile];

  for (const fileName of fileNames) {
    for (const dir of normalizedDirs) {
      const candidate = path.join(dir, fileName);
      if (!isNonEmptyFileSync(candidate)) continue;
      if (dir === path.resolve(userBinDir) && isManagedKernelStaleForTag(candidate, expectedTag)) {
        continue;
      }
      return candidate;
    }
  }

  return null;
}

/**
 * Lazily ensure the exact precompiled CUDA `.ptxb` kernel blob for `kind` (`pq4a`,
 * `glimmer`, or `nemochonk`) is installed on disk with SHA-256 verification.
 *
 * - Returns immediately with zero network I/O on non-CUDA platforms (`darwin`) or on
 *   local cache / `PSIONIC_DIR` / `OA_PSIONIC_*_KERNELS` / bundled hits.
 * - On CUDA platforms when absent, fetches either a pinned per-model standalone kernel
 *   asset (when published) or extracts strictly the single requested `.ptxb` member from
 *   the SHA-256-verified pinned `OpenAgentsInc/psionic` release archive into
 *   `~/.openagents/bin/` atomically.
 */
export async function ensurePsionicCudaKernel(
  kind: PsionicCudaKernelKind,
  opts: EnsurePsionicCudaKernelOptions = {},
): Promise<EnsurePsionicCudaKernelResult> {
  const platform = opts.platform ?? process.platform;
  if (platform === "darwin") {
    return {
      installed: true,
      downloaded: false,
      kernelsPath: null,
      source: "not-needed",
    };
  }

  const arch = opts.arch ?? process.arch;
  const env = opts.env ?? process.env;
  const homeDir = opts.homeDir ?? os.homedir();
  const fetchImpl = opts.fetchImpl ?? fetch;
  const slug = platformTargetSlug(platform, arch);
  const spec = PSIONIC_CUDA_KERNEL_ASSETS[kind];
  const tag = opts.releaseOverride?.tag ?? PSIONIC_SIDECAR_RELEASE.tag;

  const existing = resolveLocalCudaKernelPath(kind, {
    homeDir,
    env,
    platform,
    arch,
    binaryPath: opts.binaryPath,
    bundledBinDirs: opts.bundledBinDirs,
    releaseTag: tag,
    allowCuFallback: false,
  });
  if (existing) {
    return {
      installed: true,
      downloaded: false,
      kernelsPath: existing,
      source: "local-cache",
    };
  }

  const baseUrl = (
    env["OA_PSIONIC_RELEASE_BASE_URL"]?.trim() ||
    `https://github.com/${PSIONIC_SIDECAR_RELEASE.repo}/releases/download/${tag}`
  ).replace(/\/+$/, "");

  const expectedKernelSha =
    opts.releaseOverride?.kernelSha256 ?? spec.sha256ByPlatform[slug];
  const binDir = path.join(homeDir, ".openagents", "bin");
  const destPath = path.join(binDir, spec.kernelFile);
  const sizeBytes = spec.uncompressedBytesByPlatform[slug];
  const sizeLabel =
    typeof sizeBytes === "number" && sizeBytes > 0
      ? ` (~${Math.max(1, Math.round(sizeBytes / (1024 * 1024)))} MB)`
      : "";

  const standaloneAsset =
    opts.releaseOverride?.standaloneAsset ?? spec.standaloneAssetByPlatform?.[slug];

  if (standaloneAsset) {
    await fsp.mkdir(binDir, { recursive: true, mode: 0o755 });
    const url = `${baseUrl}/${standaloneAsset.filename}`;
    opts.onProgress?.(
      `Downloading ${spec.label} CUDA kernels (${spec.kernelFile}${sizeLabel})…`,
    );
    const res = await fetchImpl(url);
    if (!res.ok) {
      return {
        installed: false,
        downloaded: false,
        kernelsPath: null,
        source: "unavailable",
        reason: `Failed to download ${standaloneAsset.filename} (HTTP ${res.status}).`,
      };
    }
    const rawBuf = Buffer.from(await res.arrayBuffer());
    const rawSha = crypto.createHash("sha256").update(rawBuf).digest("hex");
    if (rawSha !== standaloneAsset.sha256) {
      return {
        installed: false,
        downloaded: false,
        kernelsPath: null,
        source: "unavailable",
        reason: `SHA-256 mismatch for ${standaloneAsset.filename} (expected ${standaloneAsset.sha256.slice(0, 12)}, got ${rawSha.slice(0, 12)}).`,
      };
    }
    const kernelBuf = standaloneAsset.gzip ? zlib.gunzipSync(rawBuf) : rawBuf;
    if (expectedKernelSha) {
      const kernelSha = crypto.createHash("sha256").update(kernelBuf).digest("hex");
      if (kernelSha !== expectedKernelSha) {
        return {
          installed: false,
          downloaded: false,
          kernelsPath: null,
          source: "unavailable",
          reason: `SHA-256 mismatch for extracted ${spec.kernelFile} (expected ${expectedKernelSha.slice(0, 12)}, got ${kernelSha.slice(0, 12)}).`,
        };
      }
    }
    const tmpDest = `${destPath}.${process.pid}.tmp`;
    await fsp.writeFile(tmpDest, kernelBuf, { mode: 0o644 });
    await fsp.rename(tmpDest, destPath);
    await fsp.writeFile(kernelReleaseTagStampPath(binDir, spec.kernelFile), `${tag}\n`, "utf8");
    return {
      installed: true,
      downloaded: true,
      kernelsPath: destPath,
      source: "standalone-asset",
    };
  }

  const bundleAsset = opts.releaseOverride?.bundleAsset ?? PSIONIC_SIDECAR_RELEASE.assets[slug];
  if (!bundleAsset) {
    return {
      installed: false,
      downloaded: false,
      kernelsPath: null,
      source: "unavailable",
      reason: `No prebuilt CUDA kernels pinned for ${slug} yet.`,
    };
  }

  await fsp.mkdir(binDir, { recursive: true, mode: 0o755 });
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "oa-psionic-kernel-"));
  const tarballPath = path.join(tmpDir, bundleAsset.filename);
  const unpackDir = path.join(tmpDir, "unpacked");

  try {
    const url = `${baseUrl}/${bundleAsset.filename}`;
    opts.onProgress?.(
      `Downloading ${spec.label} CUDA kernels (${spec.kernelFile}${sizeLabel})…`,
    );
    const res = await fetchImpl(url);
    if (!res.ok) {
      return {
        installed: false,
        downloaded: false,
        kernelsPath: null,
        source: "unavailable",
        reason: `Failed to download ${bundleAsset.filename} (HTTP ${res.status}).`,
      };
    }
    const archiveBuf = Buffer.from(await res.arrayBuffer());
    const archiveSha = crypto.createHash("sha256").update(archiveBuf).digest("hex");
    if (archiveSha !== bundleAsset.sha256) {
      return {
        installed: false,
        downloaded: false,
        kernelsPath: null,
        source: "unavailable",
        reason: `SHA-256 mismatch for ${bundleAsset.filename} (expected ${bundleAsset.sha256.slice(0, 12)}, got ${archiveSha.slice(0, 12)}).`,
      };
    }

    await fsp.writeFile(tarballPath, archiveBuf);
    const listed = await execFileAsync("tar", ["-tzf", tarballPath], {
      timeout: 30_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    const tarMembers = listed.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const targetMember = tarMembers.find((member) => {
      if (member.startsWith("/") || member.includes("..")) return false;
      return path.posix.basename(member) === spec.kernelFile;
    });
    if (!targetMember) {
      return {
        installed: false,
        downloaded: false,
        kernelsPath: null,
        source: "unavailable",
        reason: `Kernel '${spec.kernelFile}' was not found inside ${bundleAsset.filename}.`,
      };
    }

    await fsp.mkdir(unpackDir, { recursive: true });
    await execFileAsync("tar", ["-C", unpackDir, "-xzf", tarballPath, targetMember], {
      timeout: 60_000,
    });
    const extractedPath = path.join(unpackDir, targetMember);
    if (!isNonEmptyFileSync(extractedPath)) {
      return {
        installed: false,
        downloaded: false,
        kernelsPath: null,
        source: "unavailable",
        reason: `Extracted kernel '${spec.kernelFile}' is missing or empty.`,
      };
    }

    if (expectedKernelSha) {
      const extractedSha = await new Promise<string>((resolve, reject) => {
        const hash = crypto.createHash("sha256");
        const stream = fs.createReadStream(extractedPath);
        stream.on("data", (chunk) => hash.update(chunk));
        stream.on("end", () => resolve(hash.digest("hex")));
        stream.on("error", reject);
      });
      if (extractedSha !== expectedKernelSha) {
        return {
          installed: false,
          downloaded: false,
          kernelsPath: null,
          source: "unavailable",
          reason: `SHA-256 mismatch for ${spec.kernelFile} (expected ${expectedKernelSha.slice(0, 12)}, got ${extractedSha.slice(0, 12)}).`,
        };
      }
    }

    const tmpDest = `${destPath}.${process.pid}.tmp`;
    await fsp.copyFile(extractedPath, tmpDest);
    await fsp.chmod(tmpDest, 0o644).catch(() => {});
    await fsp.rename(tmpDest, destPath);
    await fsp.writeFile(kernelReleaseTagStampPath(binDir, spec.kernelFile), `${tag}\n`, "utf8");

    return {
      installed: true,
      downloaded: true,
      kernelsPath: destPath,
      source: "release-bundle",
    };
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Fallback downloader for `--no-optional` installs: fetches the SHA-256-verified pinned
 * `OpenAgentsInc/psionic` GitHub Release tarball and installs binaries + kernels into
 * `~/.openagents/bin/` atomically.
 */
export async function ensurePsionicReleaseBinaries(
  opts: EnsurePsionicBinariesOptions = {},
): Promise<{ readonly installed: boolean; readonly binDir: string; readonly reason?: string }> {
  const homeDir = opts.homeDir ?? os.homedir();
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const slug = platformTargetSlug(platform, arch);
  const binDir = path.join(homeDir, ".openagents", "bin");
  const allowedKernelKinds = opts.onlyKernelKinds ? new Set(opts.onlyKernelKinds) : undefined;

  const asset = PSIONIC_SIDECAR_RELEASE.assets[slug];
  if (!asset) {
    return {
      installed: false,
      binDir,
      reason: `No prebuilt Psionic release tarball pinned for ${slug} yet.`,
    };
  }

  const baseUrl = (
    env["OA_PSIONIC_RELEASE_BASE_URL"]?.trim() ||
    `https://github.com/${PSIONIC_SIDECAR_RELEASE.repo}/releases/download/${PSIONIC_SIDECAR_RELEASE.tag}`
  ).replace(/\/+$/, "");
  const url = `${baseUrl}/${asset.filename}`;

  await fsp.mkdir(binDir, { recursive: true, mode: 0o755 });
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "oa-psionic-bin-"));
  const tarballPath = path.join(tmpDir, asset.filename);
  const unpackDir = path.join(tmpDir, "unpacked");

  try {
    opts.onProgress?.(`Downloading Psionic ${PSIONIC_SIDECAR_RELEASE.tag} binaries (${slug})…`);
    const res = await fetchImpl(url);
    if (!res.ok) {
      return {
        installed: false,
        binDir,
        reason: `Failed to download ${asset.filename} (HTTP ${res.status}).`,
      };
    }
    const buf = Buffer.from(await res.arrayBuffer());
    const actualSha = crypto.createHash("sha256").update(buf).digest("hex");
    if (actualSha !== asset.sha256) {
      return {
        installed: false,
        binDir,
        reason: `SHA-256 mismatch for ${asset.filename} (expected ${asset.sha256.slice(0, 12)}, got ${actualSha.slice(0, 12)}).`,
      };
    }

    await fsp.writeFile(tarballPath, buf);
    await fsp.mkdir(unpackDir, { recursive: true });
    await execFileAsync("tar", ["-C", unpackDir, "-xzf", tarballPath], { timeout: 60_000 });

    const entries = await fsp.readdir(unpackDir);
    for (const entry of entries) {
      if (allowedKernelKinds && (entry.endsWith(".ptxb") || entry.endsWith(".cu"))) {
        const entryKind = kernelKindForKernelFile(entry);
        if (!entryKind || !allowedKernelKinds.has(entryKind)) {
          continue;
        }
      }
      const src = path.join(unpackDir, entry);
      const st = await fsp.stat(src);
      if (!st.isFile()) continue;
      const dest = path.join(binDir, entry);
      const tmpDest = `${dest}.${process.pid}.tmp`;
      await fsp.copyFile(src, tmpDest);
      if (platform === "linux" && !entry.endsWith(".ptxb") && !entry.endsWith(".cu")) {
        sanitizeLinuxElfFileInPlace(tmpDest);
      }
      if (platform !== "win32" && !entry.endsWith(".metal") && !entry.endsWith(".ptxb") && !entry.endsWith(".cu")) {
        await fsp.chmod(tmpDest, 0o755);
      }
      await fsp.rename(tmpDest, dest);
      if (entry.endsWith(".ptxb")) {
        await fsp.writeFile(
          kernelReleaseTagStampPath(binDir, entry),
          `${PSIONIC_SIDECAR_RELEASE.tag}\n`,
          "utf8",
        );
      }
    }

    return { installed: true, binDir };
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
