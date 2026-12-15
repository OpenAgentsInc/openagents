/**
 * Zero-copy local model cache reuse across `~/.openagents/models`, `~/.ollama/models/blobs`,
 * and `~/.cache/huggingface/hub` (matching `openagents-swarm cross-seed --auto`).
 *
 * Before downloading multi-GB weights on first run, checks whether a verified identical
 * file already exists on the same machine and links it with 0 extra bytes downloaded.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export interface LocalBlobReuseMatch {
  readonly sourcePath: string;
  readonly sourceKind: "ollama" | "huggingface" | "openagents";
  readonly bytes: number;
  readonly sha256: string;
}

async function sha256FileStream(filePath: string): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath, { highWaterMark: 4 * 1024 * 1024 });
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

function listCandidateBlobPaths(homeDir: string, sha256: string): Array<{
  readonly filePath: string;
  readonly sourceKind: "ollama" | "huggingface" | "openagents";
}> {
  const candidates: Array<{
    readonly filePath: string;
    readonly sourceKind: "ollama" | "huggingface" | "openagents";
  }> = [];

  // 1. Ollama content-addressed blob store (`~/.ollama/models/blobs/sha256-<hex>`)
  const ollamaBlob = path.join(homeDir, ".ollama", "models", "blobs", `sha256-${sha256}`);
  candidates.push({ filePath: ollamaBlob, sourceKind: "ollama" });

  // 2. Hugging Face hub content-addressed blob store (`~/.cache/huggingface/hub/models--*/blobs/<sha256>`)
  const hfHubRoot = path.join(homeDir, ".cache", "huggingface", "hub");
  try {
    for (const repoEntry of fs.readdirSync(hfHubRoot)) {
      if (!repoEntry.startsWith("models--")) continue;
      const blobCandidate = path.join(hfHubRoot, repoEntry, "blobs", sha256);
      candidates.push({ filePath: blobCandidate, sourceKind: "huggingface" });
    }
  } catch {
    // HF hub cache absent
  }

  return candidates;
}

/**
 * Search local Ollama and Hugging Face blob caches for an exact size + SHA-256 match.
 */
export async function findReusableLocalBlob(opts: {
  readonly sha256: string;
  readonly expectedBytes: number;
  readonly homeDir?: string | undefined;
}): Promise<LocalBlobReuseMatch | null> {
  const sha = opts.sha256.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sha) || opts.expectedBytes <= 0) return null;
  const homeDir = opts.homeDir ?? os.homedir();

  for (const cand of listCandidateBlobPaths(homeDir, sha)) {
    try {
      const st = fs.statSync(cand.filePath);
      if (!st.isFile() || st.size !== opts.expectedBytes) continue;
      const actualSha = await sha256FileStream(cand.filePath);
      if (actualSha === sha) {
        return {
          sourcePath: cand.filePath,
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

/**
 * Reuse a verified local blob into `destPath` using a zero-copy symlink (falling back to
 * hardlink when possible). Returns the matched blob info if reused, or `null` if not found.
 */
export async function tryReuseLocalModelBlob(opts: {
  readonly destPath: string;
  readonly sha256: string;
  readonly expectedBytes: number;
  readonly homeDir?: string | undefined;
}): Promise<LocalBlobReuseMatch | null> {
  try {
    const existing = fs.statSync(opts.destPath);
    if (existing.isFile() && existing.size === opts.expectedBytes) {
      return null; // already present
    }
  } catch {
    // destination absent
  }

  const match = await findReusableLocalBlob(opts);
  if (!match) return null;

  await fsp.mkdir(path.dirname(opts.destPath), { recursive: true });
  try {
    await fsp.symlink(match.sourcePath, opts.destPath);
  } catch {
    await fsp.link(match.sourcePath, opts.destPath);
  }
  return match;
}
