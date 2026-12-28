/**
 * Hardlink-first zero-copy local model cache reuse across `~/.ollama/models/blobs`,
 * `~/.cache/huggingface/hub`, `~/.lmstudio/models`, `~/.openagents/models`, and
 * configurable `extraRoots` (`#15121`).
 *
 * Links verified exact-size + SHA-256 matches via `fsp.link` first (`0` bytes downloaded,
 * immune to later external cache deletion), falling back to `fsp.symlink` on cross-volume
 * `EXDEV` filesystems.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export type LocalBlobSourceKind =
  | "ollama"
  | "huggingface"
  | "lmstudio"
  | "openagents"
  | "custom";

export interface ExtraModelCacheRoot {
  readonly path: string;
  readonly sourceKind?: LocalBlobSourceKind | undefined;
}

export type ExtraModelCacheRootInput = string | ExtraModelCacheRoot;

export interface LocalBlobReuseMatch {
  readonly sourcePath: string;
  readonly sourceKind: LocalBlobSourceKind;
  readonly bytes: number;
  readonly sha256: string;
  readonly linkMode?: "hardlink" | "symlink" | undefined;
}

export interface FindReusableLocalBlobOptions {
  readonly sha256: string;
  readonly expectedBytes: number;
  readonly homeDir?: string | undefined;
  readonly extraRoots?: ReadonlyArray<ExtraModelCacheRootInput> | undefined;
  readonly excludePath?: string | undefined;
  readonly maxWalkDepth?: number | undefined;
}

export interface TryReuseLocalModelBlobOptions extends FindReusableLocalBlobOptions {
  readonly destPath: string;
  readonly linkFn?: ((existingPath: string, newPath: string) => Promise<void>) | undefined;
  readonly symlinkFn?: ((target: string, linkPath: string) => Promise<void>) | undefined;
}

export interface ReusableArtifactSpec {
  readonly packId: string;
  readonly sha256: string;
  readonly expectedBytes: number;
  readonly destPath?: string | undefined;
}

export interface ReusableBlobSavingsSummary {
  readonly reusableBlobSavedBytes: number;
  readonly byPack: ReadonlyArray<{
    readonly packId: string;
    readonly savedBytes: number;
    readonly sourceKind: LocalBlobSourceKind;
  }>;
  readonly matches: ReadonlyArray<LocalBlobReuseMatch & { readonly packId: string }>;
}

const MAX_SHA_MEMO_ENTRIES = 512;
const sha256Memo = new Map<
  string,
  { readonly mtimeMs: number; readonly size: number; readonly sha256: string }
>();

async function sha256FileStream(filePath: string, st: fs.Stats): Promise<string> {
  const cached = sha256Memo.get(filePath);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
    return cached.sha256;
  }
  const digest = await new Promise<string>((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath, { highWaterMark: 4 * 1024 * 1024 });
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
  if (sha256Memo.size >= MAX_SHA_MEMO_ENTRIES) {
    const oldest = sha256Memo.keys().next().value;
    if (oldest !== undefined) {
      sha256Memo.delete(oldest);
    }
  }
  sha256Memo.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, sha256: digest });
  return digest;
}

function walkMatchingSizeFiles(
  rootDir: string,
  expectedBytes: number,
  sourceKind: LocalBlobSourceKind,
  maxDepth: number,
  out: Array<{ readonly filePath: string; readonly sourceKind: LocalBlobSourceKind }>,
  maxEntries = 1_024,
): void {
  const visit = (dir: string, depth: number): void => {
    if (depth > maxDepth || out.length >= maxEntries) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= maxEntries) return;
      if (entry.name.startsWith(".") || entry.name.endsWith(".part")) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(full, depth + 1);
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        try {
          const st = fs.statSync(full);
          if (st.isFile() && st.size === expectedBytes) {
            out.push({ filePath: full, sourceKind });
          }
        } catch {
          // ignore broken symlink or unreadable file
        }
      }
    }
  };
  visit(rootDir, 0);
}

function listCandidateBlobPaths(opts: {
  readonly homeDir: string;
  readonly sha256: string;
  readonly expectedBytes: number;
  readonly extraRoots?: ReadonlyArray<ExtraModelCacheRootInput> | undefined;
  readonly maxWalkDepth: number;
}): Array<{
  readonly filePath: string;
  readonly sourceKind: LocalBlobSourceKind;
}> {
  const { homeDir, sha256, expectedBytes, extraRoots, maxWalkDepth } = opts;
  const candidates: Array<{
    readonly filePath: string;
    readonly sourceKind: LocalBlobSourceKind;
  }> = [];

  // 1. Ollama content-addressed blob store (`~/.ollama/models/blobs/sha256-<hex>`)
  candidates.push({
    filePath: path.join(homeDir, ".ollama", "models", "blobs", `sha256-${sha256}`),
    sourceKind: "ollama",
  });

  // 2. Hugging Face hub content-addressed blob store (`~/.cache/huggingface/hub/models--*/blobs/<sha256>`)
  const hfHubRoot = path.join(homeDir, ".cache", "huggingface", "hub");
  try {
    for (const repoEntry of fs.readdirSync(hfHubRoot)) {
      if (!repoEntry.startsWith("models--")) continue;
      candidates.push({
        filePath: path.join(hfHubRoot, repoEntry, "blobs", sha256),
        sourceKind: "huggingface",
      });
    }
  } catch {
    // HF hub cache absent
  }

  // 3. LM Studio local GGUF / MLX cache (`~/.lmstudio/models`)
  const lmStudioRoot = path.join(homeDir, ".lmstudio", "models");
  walkMatchingSizeFiles(lmStudioRoot, expectedBytes, "lmstudio", maxWalkDepth, candidates);

  // 4. Existing OpenAgents models tree (`~/.openagents/models`)
  const openAgentsRoot = path.join(homeDir, ".openagents", "models");
  walkMatchingSizeFiles(openAgentsRoot, expectedBytes, "openagents", maxWalkDepth, candidates);

  // 5. Caller-supplied extra local model roots
  for (const extra of extraRoots ?? []) {
    const rootPath = typeof extra === "string" ? extra : extra.path;
    const sourceKind: LocalBlobSourceKind =
      typeof extra === "string" ? "custom" : (extra.sourceKind ?? "custom");
    const trimmed = rootPath.trim();
    if (!trimmed) continue;
    // Check content-addressed direct names first, then walk size-matched files.
    candidates.push(
      { filePath: path.join(trimmed, `sha256-${sha256}`), sourceKind },
      { filePath: path.join(trimmed, sha256), sourceKind },
    );
    walkMatchingSizeFiles(trimmed, expectedBytes, sourceKind, maxWalkDepth, candidates);
  }

  return candidates;
}

function safeResolveRealpath(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

/**
 * Search local Ollama, Hugging Face, LM Studio, OpenAgents, and custom model caches
 * for an exact size + SHA-256 match.
 */
export async function findReusableLocalBlob(
  opts: FindReusableLocalBlobOptions,
): Promise<LocalBlobReuseMatch | null> {
  const sha = opts.sha256.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sha) || opts.expectedBytes <= 0) return null;
  const homeDir = opts.homeDir ?? os.homedir();
  const maxWalkDepth = Math.max(1, Math.min(opts.maxWalkDepth ?? 4, 8));
  const excludedResolved = opts.excludePath ? safeResolveRealpath(opts.excludePath) : null;
  const seenResolved = new Set<string>();

  const candidates = listCandidateBlobPaths({
    homeDir,
    sha256: sha,
    expectedBytes: opts.expectedBytes,
    extraRoots: opts.extraRoots,
    maxWalkDepth,
  });

  for (const cand of candidates) {
    try {
      const st = fs.statSync(cand.filePath);
      if (!st.isFile() || st.size !== opts.expectedBytes) continue;
      const resolved = safeResolveRealpath(cand.filePath);
      if (excludedResolved !== null && resolved === excludedResolved) continue;
      if (seenResolved.has(resolved)) continue;
      seenResolved.add(resolved);

      const actualSha = await sha256FileStream(resolved, st);
      if (actualSha === sha) {
        return {
          sourcePath: resolved,
          sourceKind: cand.sourceKind,
          bytes: st.size,
          sha256: sha,
        };
      }
    } catch {
      // ignore missing/unreadable candidate
    }
  }
  return null;
}

function isCrossVolumeOrLinkFallbackError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return (
    code === "EXDEV" ||
    code === "EPERM" ||
    code === "ENOTSUP" ||
    code === "EOPNOTSUPP" ||
    code === "EMLINK" ||
    code === "ENOSYS"
  );
}

/**
 * Reuse a verified local blob into `destPath` using hardlink-first (`fsp.link`),
 * falling back cleanly to `fsp.symlink` on cross-volume `EXDEV` filesystems.
 * Returns the matched blob info (with `linkMode`) if reused, or `null` if already
 * installed at `destPath` or no verified local match exists.
 */
export async function tryReuseLocalModelBlob(
  opts: TryReuseLocalModelBlobOptions,
): Promise<LocalBlobReuseMatch | null> {
  try {
    const existing = fs.statSync(opts.destPath);
    if (existing.isFile() && existing.size === opts.expectedBytes) {
      return null;
    }
  } catch {
    // destination absent or dangling symlink; remove any stale dangling link below
    try {
      const lst = fs.lstatSync(opts.destPath);
      if (lst.isSymbolicLink()) {
        await fsp.unlink(opts.destPath);
      }
    } catch {
      // nothing at destPath
    }
  }

  const match = await findReusableLocalBlob({
    ...opts,
    excludePath: opts.destPath,
  });
  if (!match) return null;

  await fsp.mkdir(path.dirname(opts.destPath), { recursive: true });
  const doLink = opts.linkFn ?? fsp.link;
  const doSymlink = opts.symlinkFn ?? fsp.symlink;

  try {
    await doLink(match.sourcePath, opts.destPath);
    return {
      ...match,
      linkMode: "hardlink",
    };
  } catch (err) {
    if (!isCrossVolumeOrLinkFallbackError(err)) {
      throw err;
    }
    await doSymlink(match.sourcePath, opts.destPath);
    return {
      ...match,
      linkMode: "symlink",
    };
  }
}

/**
 * Computes `reusableBlobSavedBytes` across a list of planned artifacts without mutating disk,
 * deduplicating by SHA-256 within each pack so `/api/local-models/catalog` and
 * `/api/setup/status` report exact net bytes remaining before download.
 */
export async function estimateReusableBlobSavings(opts: {
  readonly artifacts: ReadonlyArray<ReusableArtifactSpec>;
  readonly homeDir?: string | undefined;
  readonly extraRoots?: ReadonlyArray<ExtraModelCacheRootInput> | undefined;
}): Promise<ReusableBlobSavingsSummary> {
  const matches: Array<LocalBlobReuseMatch & { readonly packId: string }> = [];
  const byPackMap = new Map<
    string,
    { savedBytes: number; sourceKind: LocalBlobSourceKind }
  >();
  const seenPackSha = new Set<string>();
  let totalSaved = 0;

  for (const art of opts.artifacts) {
    if (art.expectedBytes <= 0 || !art.sha256) continue;
    if (art.destPath) {
      try {
        const existing = fs.statSync(art.destPath);
        if (existing.isFile() && existing.size === art.expectedBytes) {
          continue;
        }
      } catch {
        // not yet installed at destPath
      }
    }
    const dedupeKey = `${art.packId}:${art.sha256.toLowerCase()}`;
    if (seenPackSha.has(dedupeKey)) continue;

    const found = await findReusableLocalBlob({
      sha256: art.sha256,
      expectedBytes: art.expectedBytes,
      homeDir: opts.homeDir,
      extraRoots: opts.extraRoots,
      excludePath: art.destPath,
    });
    if (!found) continue;

    seenPackSha.add(dedupeKey);
    totalSaved += found.bytes;
    matches.push({ ...found, packId: art.packId });
    const prev = byPackMap.get(art.packId);
    if (prev) {
      prev.savedBytes += found.bytes;
    } else {
      byPackMap.set(art.packId, {
        savedBytes: found.bytes,
        sourceKind: found.sourceKind,
      });
    }
  }

  const byPack = [...byPackMap.entries()].map(([packId, info]) => ({
    packId,
    savedBytes: info.savedBytes,
    sourceKind: info.sourceKind,
  }));

  return {
    reusableBlobSavedBytes: totalSaved,
    byPack,
    matches,
  };
}
