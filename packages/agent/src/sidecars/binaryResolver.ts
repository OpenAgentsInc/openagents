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

const execFileAsync = promisify(execFile);

export interface PinnedReleaseBinaryAsset {
  readonly filename: string;
  readonly sha256: string;
}

export const PSIONIC_SIDECAR_RELEASE: {
  readonly repo: string
  readonly tag: string
  readonly assets: Readonly<Record<string, PinnedReleaseBinaryAsset>>
} = {
  repo: "OpenAgentsInc/psionic",
  tag: "v0.4.5",
  assets: {
    "darwin-arm64": {
      filename: "psionic-sidecar-v0.4.5-darwin-arm64.tar.gz",
      sha256: "716d5b95b0a0069d61de8bcf7a2963dc6c6fe02c2cf44115abcab16871ece175",
    },
    "linux-x64": {
      filename: "psionic-sidecar-v0.4.5-linux-x64.tar.gz",
      sha256: "b1b01b4a1001d6d554372e6f3786c360329eecfabb931f7c7c21456f95ea03b6",
    },
  },
};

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

  const asset = PSIONIC_SIDECAR_RELEASE.assets[slug];
  if (!asset) {
    return {
      installed: false,
      binDir,
      reason: `No prebuilt Psionic release tarball pinned for ${slug} yet.`,
    };
  }

  const baseUrl =
    env["OA_PSIONIC_RELEASE_BASE_URL"]?.trim() ||
    `https://github.com/${PSIONIC_SIDECAR_RELEASE.repo}/releases/download/${PSIONIC_SIDECAR_RELEASE.tag}`;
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
    }

    return { installed: true, binDir };
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
