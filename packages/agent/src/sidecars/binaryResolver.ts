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
  tag: "v0.4.3",
  assets: {
    "darwin-arm64": {
      filename: "psionic-sidecar-v0.4.3-darwin-arm64.tar.gz",
      sha256: "e379feefdc31e2761c6d796315de1b5c61782e54d27f4766d9e2f9a22d0e484c",
    },
    "linux-x64": {
      filename: "psionic-sidecar-v0.4.3-linux-x64.tar.gz",
      sha256: "671757ec2b89f78adf9896891701d6c5f7b3639721ad6d297a281284badcf3a5",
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
