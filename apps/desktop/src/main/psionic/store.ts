// Firm reason: 6 (Electron desktop main-process Psionic model store, Range downloader, and SHA-256 verifier in Node.js)

import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  DSPARK_MTP_COMPANION,
  INKLING_2_MINI_CUSTOM,
  INKLING_DEFAULT_LOOPS,
  PSIONIC_MODEL_CATALOG,
  getBaseVariant,
  getVariantById,
  isOverlayVariant,
  type PsionicCompanionFile,
  type PsionicModelVariant,
} from "./catalog.ts";
import { getFreeDiskBytes } from "./hardware.ts";

/** Exact legacy manifest.json schema shared with Swift/Coax stores. */
export interface PsionicManifest {
  model_id: string;
  weights: string;
  bytes: number;
  sha256: string;
  mtime: number;
  verified: boolean;
  loops: number;
  verified_at: number;
}

export type PsionicVariantInstallState =
  | "not_installed"
  | "downloading"
  | "paused"
  | "verifying"
  | "ready"
  | "error";

export interface PsionicDownloadProgress {
  variantId: string;
  phase: "downloading" | "verifying";
  downloadedBytes: number;
  totalBytes: number;
  bytesPerSec: number;
  etaSeconds: number | null;
  verifyPct: number;
}

export interface PsionicVariantStatus {
  variantId: string;
  state: PsionicVariantInstallState;
  installed: boolean;
  weightsPath: string;
  partPath: string;
  manifestPath: string;
  manifest: PsionicManifest | null;
  downloadedBytes: number;
  totalBytes: number;
  verifyPct: number;
  error: string | null;
}

export interface PsionicCompanionStatus {
  id: string;
  fileName: string;
  state: PsionicVariantInstallState;
  installed: boolean;
  verified: boolean;
  path: string;
  partPath: string;
  bytes: number;
  expectedBytes: number;
  downloadedBytes: number;
  verifyPct: number;
  sha256: string;
  description: string;
  error: string | null;
}

/**
 * Pluggable encrypted token storage callback (e.g., backed by Electron safeStorage).
 */
export interface PsionicSecretStorage {
  save(token: string): Promise<void>;
  load(): Promise<string | null>;
  clear(): Promise<void>;
}

export interface PsionicStoreOptions {
  rootDir?: string;
  homeDir?: string;
  catalog?: readonly PsionicModelVariant[];
  companion?: PsionicCompanionFile;
  fetchFn?: typeof fetch;
  secretStorage?: PsionicSecretStorage;
  env?: NodeJS.ProcessEnv;
  progressIntervalMs?: number;
  retryDelayMs?: number;
  maxRetries?: number;
  verifyChunkBytes?: number;
  freeDiskBytesFn?: (targetPath: string) => number;
}

export interface DeleteVariantOptions {
  isTurnActive?: () => boolean;
  stopServer?: () => Promise<void>;
}

export interface VerifyFileResult {
  ok: boolean;
  bytes: number;
  sha256: string;
  error: string | null;
}

const DEFAULT_PROGRESS_INTERVAL_MS = 250;
const DEFAULT_RETRY_DELAY_MS = 1000;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_VERIFY_CHUNK_BYTES = 4 * 1024 * 1024;
const EMA_ALPHA = 0.25;

/**
 * Validates a Hugging Face access token: rejects empty strings, control characters,
 * whitespace, and single/double quotes. Never logs the token value.
 */
export function validateHFToken(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Hugging Face token cannot be empty.");
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f || trimmed[i] === '"' || trimmed[i] === "'") {
      throw new Error(
        "Hugging Face token contains invalid whitespace, quotes, or control characters.",
      );
    }
  }
  return trimmed;
}

/**
 * Validates a GGUF v3 checkpoint (magic "GGUF", version 3, architecture "inkling2_loop")
 * or overlay file (GGUF LoRA adapter or Maple safetensors attention overlay).
 * Returns `null` when valid, or an error string otherwise.
 */
export async function validateGGUFHeader(
  filePath: string,
  expectOverlay: boolean,
): Promise<string | null> {
  const baseName = path.basename(filePath);
  let fh: fsp.FileHandle | null = null;
  try {
    fh = await fsp.open(filePath, "r");
    const buf = Buffer.alloc(131_072);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    const head = buf.subarray(0, bytesRead);

    if (head.length < 24) {
      return `${baseName} is too small to be a valid GGUF file.`;
    }

    if (expectOverlay && filePath.toLowerCase().endsWith(".safetensors")) {
      const headerLen = head.readBigUInt64LE(0);
      if (headerLen < 2n || headerLen > 67_108_864n || head[8] !== 0x7b) {
        return `${baseName} is not a valid safetensors attention overlay.`;
      }
      if (!head.includes(Buffer.from("model.llm.layers.0.attn.wq_du.weight", "utf8"))) {
        return `${baseName} is missing Inkling 2 Mini attention overlay tensors.`;
      }
      return null;
    }

    // Magic "GGUF"
    if (
      head[0] !== 0x47 ||
      head[1] !== 0x47 ||
      head[2] !== 0x55 ||
      head[3] !== 0x46
    ) {
      return `${baseName} is not a valid GGUF file (bad magic header).`;
    }

    const version = head.readUInt32LE(4);
    if (version !== 3) {
      return `${baseName} has unsupported GGUF version v${version} (expected v3).`;
    }

    if (expectOverlay) {
      const hasLora =
        head.includes(Buffer.from("lora", "utf8")) ||
        head.includes(Buffer.from("adapter", "utf8"));
      if (!hasLora) {
        return `${baseName} does not appear to be a GGUF LoRA adapter.`;
      }
      return null;
    }

    if (!head.includes(Buffer.from("inkling2_loop", "utf8"))) {
      return `${baseName} is not an Inkling 2 Mini checkpoint (expected GGUF v3 architecture 'inkling2_loop').`;
    }
    return null;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return `Could not open ${baseName} to validate GGUF header: ${message}`;
  } finally {
    if (fh) {
      await fh.close().catch(() => {});
    }
  }
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function writeAtomicFile(filePath: string, content: string): Promise<void> {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(6).toString("hex")}`;
  try {
    await fsp.writeFile(tmpPath, content, "utf8");
    await fsp.rename(tmpPath, filePath);
  } catch (err) {
    await fsp.rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

export class PsionicModelStore extends EventEmitter {
  readonly rootDir: string;
  readonly catalog: readonly PsionicModelVariant[];
  readonly companion: PsionicCompanionFile;
  private readonly homeDir: string;
  private readonly fetchFn: typeof fetch;
  private readonly secretStorage: PsionicSecretStorage | undefined;
  private readonly env: NodeJS.ProcessEnv;
  private readonly progressIntervalMs: number;
  private readonly retryDelayMs: number;
  private readonly maxRetries: number;
  private readonly verifyChunkBytes: number;
  private readonly freeDiskBytesFn: (targetPath: string) => number;

  private activeDownload: {
    variantId: string;
    partPath: string;
    isCompanion: boolean;
    controller: AbortController;
    mode: "running" | "pausing" | "canceling";
    promise: Promise<void>;
  } | null = null;

  private activeVerifyVariantId: string | null = null;
  private readonly pausedVariants = new Set<string>();
  private readonly variantErrors = new Map<string, string>();
  private readonly lastVerifyPct = new Map<string, number>();

  constructor(opts: PsionicStoreOptions = {}) {
    super();
    this.homeDir = opts.homeDir ?? os.homedir();
    this.rootDir = opts.rootDir ?? path.join(this.homeDir, ".openagents", "models");
    this.catalog = opts.catalog ?? PSIONIC_MODEL_CATALOG;
    this.companion = opts.companion ?? DSPARK_MTP_COMPANION;
    this.fetchFn = opts.fetchFn ?? fetch;
    this.secretStorage = opts.secretStorage;
    this.env = opts.env ?? process.env;
    this.progressIntervalMs = opts.progressIntervalMs ?? DEFAULT_PROGRESS_INTERVAL_MS;
    this.retryDelayMs = opts.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
    this.maxRetries = opts.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.verifyChunkBytes = opts.verifyChunkBytes ?? DEFAULT_VERIFY_CHUNK_BYTES;
    this.freeDiskBytesFn = opts.freeDiskBytesFn ?? ((p) => getFreeDiskBytes(p));
  }

  getVariant(variantId: string): PsionicModelVariant {
    const found = getVariantById(variantId, this.catalog);
    if (!found) {
      throw new Error(`Unknown Psionic model variant: "${variantId}"`);
    }
    return found;
  }

  variantDir(variant: PsionicModelVariant | string): string {
    const id = typeof variant === "string" ? variant : variant.id;
    return path.join(this.rootDir, id);
  }

  weightsPath(variant: PsionicModelVariant | string): string {
    const v = typeof variant === "string" ? this.getVariant(variant) : variant;
    return path.join(this.variantDir(v), v.fileName);
  }

  partPath(variant: PsionicModelVariant | string): string {
    return `${this.weightsPath(variant)}.part`;
  }

  manifestPath(variant: PsionicModelVariant | string): string {
    return path.join(this.variantDir(variant), "manifest.json");
  }

  companionPath(companion: PsionicCompanionFile = this.companion): string {
    return path.join(this.variantDir(companion.baseVariantId), companion.fileName);
  }

  companionPartPath(companion: PsionicCompanionFile = this.companion): string {
    return `${this.companionPath(companion)}.part`;
  }

  companionManifestPath(companion: PsionicCompanionFile = this.companion): string {
    return path.join(this.variantDir(companion.baseVariantId), `${companion.id}.manifest.json`);
  }

  hasCompanionFile(companion: PsionicCompanionFile = this.companion): boolean {
    try {
      const st = fs.statSync(this.companionPath(companion));
      return st.isFile() && st.size > 0;
    } catch {
      return false;
    }
  }

  readVerifiedCompanionManifest(
    companion: PsionicCompanionFile = this.companion,
  ): PsionicManifest | null {
    const mPath = this.companionManifestPath(companion);
    const cPath = this.companionPath(companion);
    let raw: string;
    let stat: fs.Stats;
    try {
      raw = fs.readFileSync(mPath, "utf8");
      stat = fs.statSync(cPath);
    } catch {
      return null;
    }

    let parsed: Partial<PsionicManifest>;
    try {
      parsed = JSON.parse(raw) as Partial<PsionicManifest>;
    } catch {
      return null;
    }

    if (
      parsed.verified !== true ||
      parsed.model_id !== companion.id ||
      parsed.weights !== companion.fileName ||
      typeof parsed.bytes !== "number" ||
      typeof parsed.mtime !== "number" ||
      typeof parsed.sha256 !== "string" ||
      parsed.sha256.length === 0
    ) {
      return null;
    }

    if (companion.sha256 && parsed.sha256.toLowerCase() !== companion.sha256.toLowerCase()) {
      return null;
    }

    const diskMtimeSec = Math.floor(stat.mtimeMs / 1000);
    if (stat.size !== parsed.bytes || diskMtimeSec !== parsed.mtime) {
      return null;
    }

    return {
      model_id: parsed.model_id,
      weights: parsed.weights,
      bytes: parsed.bytes,
      sha256: parsed.sha256.toLowerCase(),
      mtime: parsed.mtime,
      verified: true,
      loops: typeof parsed.loops === "number" ? parsed.loops : INKLING_DEFAULT_LOOPS,
      verified_at: typeof parsed.verified_at === "number" ? parsed.verified_at : diskMtimeSec,
    };
  }

  private async writeVerifiedCompanionManifest(
    companion: PsionicCompanionFile,
    sha256: string,
  ): Promise<PsionicManifest> {
    const cPath = this.companionPath(companion);
    const stat = await fsp.stat(cPath);
    const manifest: PsionicManifest = {
      model_id: companion.id,
      weights: companion.fileName,
      bytes: stat.size,
      sha256: sha256.toLowerCase(),
      mtime: Math.floor(stat.mtimeMs / 1000),
      verified: true,
      loops: INKLING_DEFAULT_LOOPS,
      verified_at: Math.floor(Date.now() / 1000),
    };
    const sortedJson = `${JSON.stringify({
      bytes: manifest.bytes,
      loops: manifest.loops,
      model_id: manifest.model_id,
      mtime: manifest.mtime,
      sha256: manifest.sha256,
      verified: manifest.verified,
      verified_at: manifest.verified_at,
      weights: manifest.weights,
    })}\n`;
    await writeAtomicFile(this.companionManifestPath(companion), sortedJson);
    return manifest;
  }

  getCompanionStatus(companion: PsionicCompanionFile = this.companion): PsionicCompanionStatus {
    const cPath = this.companionPath(companion);
    const pPath = this.companionPartPath(companion);
    const manifest = this.readVerifiedCompanionManifest(companion);

    let diskBytes = 0;
    let installed = false;
    try {
      const st = fs.statSync(cPath);
      if (st.isFile() && st.size > 0) {
        installed = true;
        diskBytes = st.size;
      }
    } catch {
      installed = false;
    }

    let downloadedBytes = diskBytes;
    if (!installed) {
      try {
        downloadedBytes = fs.statSync(pPath).size;
      } catch {
        downloadedBytes = 0;
      }
    }

    const error = this.variantErrors.get(companion.id) ?? null;
    let state: PsionicVariantInstallState;
    if (this.activeVerifyVariantId === companion.id) {
      state = "verifying";
    } else if (this.activeDownload?.variantId === companion.id) {
      state = "downloading";
    } else if (this.pausedVariants.has(companion.id)) {
      state = "paused";
    } else if (installed) {
      state = "ready";
    } else if (error) {
      state = "error";
    } else {
      state = "not_installed";
    }

    return {
      id: companion.id,
      fileName: companion.fileName,
      state,
      installed,
      verified: manifest !== null,
      path: cPath,
      partPath: pPath,
      bytes: diskBytes,
      expectedBytes: companion.expectedBytes,
      downloadedBytes,
      verifyPct: this.lastVerifyPct.get(companion.id) ?? (installed ? 100 : 0),
      sha256: companion.sha256,
      description: companion.description,
      error,
    };
  }

  /**
   * Validates an existing `manifest.json` against on-disk weights size and mtime (seconds precision).
   */
  readVerifiedManifest(variant: PsionicModelVariant | string): PsionicManifest | null {
    const v = typeof variant === "string" ? this.getVariant(variant) : variant;
    const mPath = this.manifestPath(v);
    const wPath = this.weightsPath(v);

    let raw: string;
    let weightsStat: fs.Stats;
    try {
      raw = fs.readFileSync(mPath, "utf8");
      weightsStat = fs.statSync(wPath);
    } catch {
      return null;
    }

    let parsed: Partial<PsionicManifest>;
    try {
      parsed = JSON.parse(raw) as Partial<PsionicManifest>;
    } catch {
      return null;
    }

    if (
      parsed.verified !== true ||
      parsed.model_id !== v.id ||
      parsed.weights !== v.fileName ||
      typeof parsed.bytes !== "number" ||
      typeof parsed.mtime !== "number" ||
      typeof parsed.sha256 !== "string" ||
      parsed.sha256.length === 0
    ) {
      return null;
    }

    if (v.sha256 && parsed.sha256.toLowerCase() !== v.sha256.toLowerCase()) {
      return null;
    }

    const diskMtimeSec = Math.floor(weightsStat.mtimeMs / 1000);
    if (weightsStat.size !== parsed.bytes || diskMtimeSec !== parsed.mtime) {
      return null;
    }

    return {
      model_id: parsed.model_id,
      weights: parsed.weights,
      bytes: parsed.bytes,
      sha256: parsed.sha256.toLowerCase(),
      mtime: parsed.mtime,
      verified: true,
      loops: typeof parsed.loops === "number" ? parsed.loops : INKLING_DEFAULT_LOOPS,
      verified_at: typeof parsed.verified_at === "number" ? parsed.verified_at : diskMtimeSec,
    };
  }

  isInstalled(variantId: string): boolean {
    const v = this.getVariant(variantId);
    const selfReady = this.readVerifiedManifest(v) !== null;
    if (!selfReady) return false;
    if (isOverlayVariant(v)) {
      const base = getBaseVariant(v, this.catalog);
      return this.readVerifiedManifest(base) !== null;
    }
    return true;
  }

  getStatus(variantId: string): PsionicVariantStatus {
    const v = this.getVariant(variantId);
    const wPath = this.weightsPath(v);
    const pPath = this.partPath(v);
    const mPath = this.manifestPath(v);
    const manifest = this.readVerifiedManifest(v);

    let downloadedBytes = 0;
    if (manifest) {
      downloadedBytes = manifest.bytes;
    } else {
      try {
        downloadedBytes = fs.statSync(pPath).size;
      } catch {
        downloadedBytes = 0;
      }
    }

    const totalBytes = manifest?.bytes ?? v.expectedBytes;
    const error = this.variantErrors.get(v.id) ?? null;

    let state: PsionicVariantInstallState;
    if (this.activeVerifyVariantId === v.id) {
      state = "verifying";
    } else if (this.activeDownload?.variantId === v.id) {
      state = "downloading";
    } else if (this.pausedVariants.has(v.id)) {
      state = "paused";
    } else if (this.isInstalled(v.id)) {
      state = "ready";
    } else if (error) {
      state = "error";
    } else {
      state = "not_installed";
    }

    return {
      variantId: v.id,
      state,
      installed: this.isInstalled(v.id),
      weightsPath: wPath,
      partPath: pPath,
      manifestPath: mPath,
      manifest,
      downloadedBytes,
      totalBytes,
      verifyPct: this.lastVerifyPct.get(v.id) ?? (manifest ? 100 : 0),
      error,
    };
  }

  async writeVerifiedManifest(
    variant: PsionicModelVariant,
    sha256: string,
  ): Promise<PsionicManifest> {
    const wPath = this.weightsPath(variant);
    const stat = await fsp.stat(wPath);
    const manifest: PsionicManifest = {
      model_id: variant.id,
      weights: variant.fileName,
      bytes: stat.size,
      sha256: sha256.toLowerCase(),
      mtime: Math.floor(stat.mtimeMs / 1000),
      verified: true,
      loops: INKLING_DEFAULT_LOOPS,
      verified_at: Math.floor(Date.now() / 1000),
    };
    const sortedJson = `${JSON.stringify(
      {
        bytes: manifest.bytes,
        loops: manifest.loops,
        model_id: manifest.model_id,
        mtime: manifest.mtime,
        sha256: manifest.sha256,
        verified: manifest.verified,
        verified_at: manifest.verified_at,
        weights: manifest.weights,
      },
    )}\n`;
    await writeAtomicFile(this.manifestPath(variant), sortedJson);
    return manifest;
  }

  /**
   * Streams a file in 4 MiB chunks to compute SHA-256 and emit `verifyPct` 0..100.
   */
  async verifyFileSha256(
    filePath: string,
    expectedSha256: string,
    variantId: string,
  ): Promise<VerifyFileResult> {
    const stat = await fsp.stat(filePath);
    const total = stat.size;
    const hash = crypto.createHash("sha256");
    let processed = 0;
    let lastEmitAt = 0;

    const emitVerify = (force: boolean) => {
      const now = Date.now();
      if (!force && now - lastEmitAt < this.progressIntervalMs) {
        return;
      }
      lastEmitAt = now;
      const pct = total > 0 ? Math.min(100, Math.round((processed / total) * 100)) : 100;
      this.lastVerifyPct.set(variantId, pct);
      this.emit("progress", {
        variantId,
        phase: "verifying",
        downloadedBytes: processed,
        totalBytes: total,
        bytesPerSec: 0,
        etaSeconds: null,
        verifyPct: pct,
      } satisfies PsionicDownloadProgress);
    };

    emitVerify(true);

    let fh: fsp.FileHandle | null = null;
    try {
      fh = await fsp.open(filePath, "r");
      const buf = Buffer.allocUnsafe(this.verifyChunkBytes);
      while (processed < total) {
        const { bytesRead } = await fh.read(buf, 0, buf.length, processed);
        if (bytesRead <= 0) break;
        hash.update(buf.subarray(0, bytesRead));
        processed += bytesRead;
        emitVerify(false);
      }
    } finally {
      if (fh) {
        await fh.close().catch(() => {});
      }
    }

    const digest = hash.digest("hex").toLowerCase();
    emitVerify(true);

    if (expectedSha256 && digest !== expectedSha256.toLowerCase()) {
      return {
        ok: false,
        bytes: processed,
        sha256: digest,
        error: `SHA-256 mismatch for ${path.basename(filePath)} (expected ${expectedSha256.toLowerCase()}, got ${digest}).`,
      };
    }

    return { ok: true, bytes: processed, sha256: digest, error: null };
  }

  // ---- Hugging Face token management ----

  async setHFToken(rawToken: string): Promise<void> {
    const valid = validateHFToken(rawToken);
    if (!this.secretStorage) {
      throw new Error("No secretStorage configured to persist Hugging Face token.");
    }
    await this.secretStorage.save(valid);
  }

  async clearHFToken(): Promise<void> {
    if (this.secretStorage) {
      await this.secretStorage.clear();
    }
  }

  async resolveHFToken(): Promise<string | null> {
    if (this.secretStorage) {
      const stored = await this.secretStorage.load().catch(() => null);
      if (stored) {
        try {
          return validateHFToken(stored);
        } catch {
          // Ignore malformed stored secret and fall through.
        }
      }
    }

    const envToken = this.env.HF_TOKEN;
    if (envToken) {
      try {
        return validateHFToken(envToken);
      } catch {
        // Ignore malformed env token.
      }
    }

    const fallbackPaths = [
      path.join(this.homeDir, ".openagents", "hf-token"),
      path.join(this.homeDir, ".cache", "huggingface", "token"),
    ];
    for (const tokenPath of fallbackPaths) {
      try {
        const content = await fsp.readFile(tokenPath, "utf8");
        return validateHFToken(content);
      } catch {
        // Continue to next fallback path.
      }
    }
    return null;
  }

  // ---- Download lifecycle (Range resume, retries, auto-chain base, pause/resume/cancel) ----

  isBusy(variantId?: string): boolean {
    if (!variantId) {
      return this.activeDownload !== null || this.activeVerifyVariantId !== null;
    }
    if (
      this.activeDownload?.variantId === variantId ||
      this.activeVerifyVariantId === variantId
    ) {
      return true;
    }
    // Also treat base variant as busy if an overlay depending on it is downloading.
    if (this.activeDownload) {
      const active = getVariantById(this.activeDownload.variantId, this.catalog);
      if (active?.baseVariantId === variantId) {
        return true;
      }
    }
    return false;
  }

  async download(variantId: string): Promise<PsionicManifest> {
    const target = this.getVariant(variantId);
    if (target.isCustom || !target.downloadURL) {
      throw new Error(`Variant "${variantId}" is not downloadable; import a local GGUF file instead.`);
    }
    if (this.activeDownload) {
      throw new Error(
        `A download is already in progress for "${this.activeDownload.variantId}".`,
      );
    }

    this.pausedVariants.delete(target.id);
    this.variantErrors.delete(target.id);

    // Auto-chain base checkpoint download for LoRA / Maple overlays.
    if (isOverlayVariant(target)) {
      const base = getBaseVariant(target, this.catalog);
      if (this.readVerifiedManifest(base) === null) {
        await this.downloadSingleVariant(base);
      }
    }

    return await this.downloadSingleVariant(target);
  }

  pause(): void {
    if (!this.activeDownload) return;
    this.activeDownload.mode = "pausing";
    this.pausedVariants.add(this.activeDownload.variantId);
    this.activeDownload.controller.abort();
  }

  async resume(variantId: string): Promise<PsionicManifest> {
    this.pausedVariants.delete(variantId);
    return await this.download(variantId);
  }

  async cancel(): Promise<void> {
    if (!this.activeDownload) return;
    const { variantId, partPath, isCompanion, controller, promise } = this.activeDownload;
    this.activeDownload.mode = "canceling";
    this.pausedVariants.delete(variantId);
    controller.abort();
    await promise.catch(() => {});
    await fsp.rm(partPath, { force: true }).catch(() => {});
    this.variantErrors.delete(variantId);
    if (isCompanion) {
      this.emit("companion-change", this.getCompanionStatus());
    } else {
      this.emit("status-change", this.getStatus(variantId));
    }
  }

  private async downloadSingleVariant(variant: PsionicModelVariant): Promise<PsionicManifest> {
    const existing = this.readVerifiedManifest(variant);
    if (existing) {
      return existing;
    }

    const controller = new AbortController();
    let resolveDone!: () => void;
    const donePromise = new Promise<void>((res) => {
      resolveDone = res;
    });

    this.activeDownload = {
      variantId: variant.id,
      partPath: this.partPath(variant),
      isCompanion: false,
      controller,
      mode: "running",
      promise: donePromise,
    };
    this.emit("status-change", this.getStatus(variant.id));

    try {
      const manifest = await this.runRangeDownloadAndVerify(variant, controller.signal);
      return manifest;
    } catch (err) {
      const mode = this.activeDownload?.mode;
      if (mode === "pausing") {
        this.pausedVariants.add(variant.id);
        this.emit("status-change", this.getStatus(variant.id));
        throw new Error(`Download paused for "${variant.id}".`);
      }
      if (mode === "canceling") {
        this.emit("status-change", this.getStatus(variant.id));
        throw new Error(`Download canceled for "${variant.id}".`);
      }
      const message = err instanceof Error ? err.message : String(err);
      this.variantErrors.set(variant.id, message);
      this.emit("status-change", this.getStatus(variant.id));
      throw err;
    } finally {
      if (this.activeDownload?.variantId === variant.id) {
        this.activeDownload = null;
      }
      this.activeVerifyVariantId = null;
      resolveDone();
    }
  }

  /**
   * Downloads and SHA-256-verifies the optional DSpark companion (`mtp.safetensors`)
   * into `~/.openagents/models/inkling-2-mini/mtp.safetensors` with resumable Range requests.
   */
  async downloadCompanion(
    companion: PsionicCompanionFile = this.companion,
  ): Promise<PsionicManifest> {
    const existingManifest = this.readVerifiedCompanionManifest(companion);
    if (existingManifest) {
      return existingManifest;
    }
    if (this.activeDownload) {
      throw new Error(
        `A download is already in progress for "${this.activeDownload.variantId}".`,
      );
    }

    // If mtp.safetensors already exists on disk without a manifest, verify it in place first.
    if (this.hasCompanionFile(companion)) {
      try {
        return await this.verifyCompanion(companion);
      } catch {
        // Corrupt or mismatched file on disk: proceed to re-download cleanly.
      }
    }

    this.pausedVariants.delete(companion.id);
    this.variantErrors.delete(companion.id);

    const controller = new AbortController();
    let resolveDone!: () => void;
    const donePromise = new Promise<void>((res) => {
      resolveDone = res;
    });

    const pPath = this.companionPartPath(companion);
    const cPath = this.companionPath(companion);

    this.activeDownload = {
      variantId: companion.id,
      partPath: pPath,
      isCompanion: true,
      controller,
      mode: "running",
      promise: donePromise,
    };
    this.emit("companion-change", this.getCompanionStatus(companion));

    try {
      await this.downloadUrlToPartFile({
        id: companion.id,
        name: companion.name,
        fileName: companion.fileName,
        downloadURL: companion.downloadURL,
        expectedBytes: companion.expectedBytes,
        diskHeadroomBytes: companion.diskHeadroomBytes,
        requiresHFToken: false,
        httpRangeEnd: null,
        dir: path.dirname(cPath),
        partPath: pPath,
        signal: controller.signal,
      });

      this.activeVerifyVariantId = companion.id;
      this.emit("companion-change", this.getCompanionStatus(companion));

      const verified = await this.verifyFileSha256(pPath, companion.sha256, companion.id);
      if (!verified.ok) {
        await fsp.rm(pPath, { force: true }).catch(() => {});
        throw new Error(verified.error ?? `Verification failed for ${companion.fileName}.`);
      }
      if (companion.expectedBytes > 0 && verified.bytes !== companion.expectedBytes) {
        await fsp.rm(pPath, { force: true }).catch(() => {});
        throw new Error(
          `Size mismatch for ${companion.fileName} (expected ${companion.expectedBytes} bytes, got ${verified.bytes} bytes).`,
        );
      }

      await fsp.rename(pPath, cPath);
      const manifest = await this.writeVerifiedCompanionManifest(companion, verified.sha256);
      this.activeVerifyVariantId = null;
      this.variantErrors.delete(companion.id);
      this.emit("companion-change", this.getCompanionStatus(companion));
      return manifest;
    } catch (err) {
      const mode = this.activeDownload?.mode;
      if (mode === "pausing") {
        this.pausedVariants.add(companion.id);
        this.emit("companion-change", this.getCompanionStatus(companion));
        throw new Error(`Download paused for "${companion.id}".`);
      }
      if (mode === "canceling") {
        this.emit("companion-change", this.getCompanionStatus(companion));
        throw new Error(`Download canceled for "${companion.id}".`);
      }
      const message = err instanceof Error ? err.message : String(err);
      this.variantErrors.set(companion.id, message);
      this.emit("companion-change", this.getCompanionStatus(companion));
      throw err;
    } finally {
      if (this.activeDownload?.variantId === companion.id) {
        this.activeDownload = null;
      }
      this.activeVerifyVariantId = null;
      resolveDone();
    }
  }

  /**
   * Verifies an existing DSpark companion file (`mtp.safetensors`) on disk against its pinned SHA-256.
   */
  async verifyCompanion(
    companion: PsionicCompanionFile = this.companion,
  ): Promise<PsionicManifest> {
    if (this.isBusy()) {
      throw new Error("Cannot verify DSpark while another download or verification is active.");
    }
    const cPath = this.companionPath(companion);
    try {
      const st = await fsp.stat(cPath);
      if (!st.isFile() || st.size <= 0) {
        throw new Error(`DSpark companion file "${companion.fileName}" is missing or empty.`);
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        throw new Error(`DSpark companion file "${companion.fileName}" is not downloaded yet.`);
      }
      throw err;
    }

    this.activeVerifyVariantId = companion.id;
    this.variantErrors.delete(companion.id);
    this.emit("companion-change", this.getCompanionStatus(companion));

    try {
      const verified = await this.verifyFileSha256(cPath, companion.sha256, companion.id);
      if (!verified.ok) {
        throw new Error(verified.error ?? `Verification failed for ${companion.fileName}.`);
      }
      if (companion.expectedBytes > 0 && verified.bytes !== companion.expectedBytes) {
        throw new Error(
          `Size mismatch for ${companion.fileName} (expected ${companion.expectedBytes} bytes, got ${verified.bytes} bytes).`,
        );
      }
      const manifest = await this.writeVerifiedCompanionManifest(companion, verified.sha256);
      this.activeVerifyVariantId = null;
      this.variantErrors.delete(companion.id);
      this.emit("companion-change", this.getCompanionStatus(companion));
      return manifest;
    } catch (err) {
      this.activeVerifyVariantId = null;
      const msg = err instanceof Error ? err.message : String(err);
      this.variantErrors.set(companion.id, msg);
      this.emit("companion-change", this.getCompanionStatus(companion));
      throw err;
    }
  }

  /**
   * Deletes `mtp.safetensors` (+ partial/manifest) without removing base model weights.
   */
  async deleteCompanion(
    companion: PsionicCompanionFile = this.companion,
    opts: DeleteVariantOptions = {},
  ): Promise<void> {
    if (opts.isTurnActive?.()) {
      throw new Error("Cannot remove DSpark while an inference turn is active.");
    }
    if (this.isBusy(companion.id)) {
      throw new Error(
        `Cannot remove "${companion.fileName}" while a download or verification is in progress.`,
      );
    }
    if (opts.stopServer) {
      await opts.stopServer();
    }
    await fsp.rm(this.companionPath(companion), { force: true });
    await fsp.rm(this.companionPartPath(companion), { force: true });
    await fsp.rm(this.companionManifestPath(companion), { force: true });

    this.pausedVariants.delete(companion.id);
    this.variantErrors.delete(companion.id);
    this.lastVerifyPct.delete(companion.id);
    this.emit("companion-change", this.getCompanionStatus(companion));
  }

  private async downloadUrlToPartFile(target: {
    readonly id: string;
    readonly name: string;
    readonly fileName: string;
    readonly downloadURL: string;
    readonly expectedBytes: number;
    readonly diskHeadroomBytes: number;
    readonly requiresHFToken: boolean;
    readonly httpRangeEnd: number | null;
    readonly dir: string;
    readonly partPath: string;
    readonly signal: AbortSignal;
  }): Promise<void> {
    const { dir, partPath: pPath, signal } = target;
    await fsp.mkdir(dir, { recursive: true });

    let curBytes = 0;
    try {
      curBytes = (await fsp.stat(pPath)).size;
    } catch {
      curBytes = 0;
    }

    if (target.expectedBytes > 0 && curBytes > target.expectedBytes) {
      await fsp.rm(pPath, { force: true });
      curBytes = 0;
    }

    const remainingBytes = Math.max(0, target.expectedBytes - curBytes);
    const requiredFree = remainingBytes + target.diskHeadroomBytes;
    const freeBytes = this.freeDiskBytesFn(dir);
    if (freeBytes > 0 && freeBytes < requiredFree) {
      throw new Error(
        `Insufficient free disk space for ${target.name}: need ${requiredFree} bytes, only ${freeBytes} bytes available.`,
      );
    }

    const headers: Record<string, string> = {};
    const hfToken = await this.resolveHFToken();
    if (hfToken) {
      headers.Authorization = `Bearer ${hfToken}`;
    } else if (target.requiresHFToken) {
      throw new Error(
        `${target.name} requires a Hugging Face token. Configure a token before downloading.`,
      );
    }

    // Download loop with up to maxRetries transient/5xx retries.
    let attempt = 0;
    let emaBytesPerSec = 0;

    while (target.expectedBytes === 0 || curBytes < target.expectedBytes) {
      if (signal.aborted) {
        throw new Error("Aborted");
      }

      const reqHeaders: Record<string, string> = { ...headers };
      if (curBytes > 0 || target.httpRangeEnd !== null) {
        const rangeEnd = target.httpRangeEnd !== null ? String(target.httpRangeEnd) : "";
        reqHeaders.Range = `bytes=${curBytes}-${rangeEnd}`;
      }

      let response: Response;
      try {
        response = await this.fetchFn(target.downloadURL, {
          method: "GET",
          headers: reqHeaders,
          redirect: "follow",
          signal,
        });
      } catch (err) {
        if (signal.aborted) throw err;
        attempt += 1;
        if (attempt > this.maxRetries) {
          const msg = err instanceof Error ? err.message : String(err);
          throw new Error(`Network error downloading ${target.fileName}: ${msg}`);
        }
        await sleep(this.retryDelayMs * attempt, signal);
        continue;
      }

      if (response.status === 401 || response.status === 403) {
        throw new Error(
          `Access denied (HTTP ${response.status}) for ${target.fileName}. Check your Hugging Face token.`,
        );
      }

      if (response.status === 416) {
        if (target.expectedBytes > 0 && curBytes === target.expectedBytes) {
          break;
        }
        // Offset invalid on server: restart cleanly from byte 0.
        await fsp.rm(pPath, { force: true });
        curBytes = 0;
        attempt += 1;
        if (attempt > this.maxRetries) {
          throw new Error(`HTTP 416 Range Not Satisfiable for ${target.fileName}.`);
        }
        continue;
      }

      if (isRetryableStatus(response.status)) {
        attempt += 1;
        if (attempt > this.maxRetries) {
          throw new Error(
            `Download failed for ${target.fileName} after ${this.maxRetries} retries (HTTP ${response.status}).`,
          );
        }
        await sleep(this.retryDelayMs * attempt, signal);
        continue;
      }

      if (response.status !== 200 && response.status !== 206) {
        throw new Error(
          `Unexpected HTTP ${response.status} while downloading ${target.fileName}.`,
        );
      }

      // Enforce 206 when resuming from curBytes > 0; if server sent 200, restart cleanly from 0.
      let append = curBytes > 0 && response.status === 206;
      if (curBytes > 0 && response.status === 200) {
        curBytes = 0;
        append = false;
      }

      const contentLengthHeader = response.headers.get("content-length");
      const contentLength = contentLengthHeader ? Number(contentLengthHeader) : 0;
      const totalBytes =
        target.expectedBytes > 0
          ? target.expectedBytes
          : contentLength > 0
            ? curBytes + contentLength
            : 0;

      if (!response.body) {
        throw new Error(`Empty response body while downloading ${target.fileName}.`);
      }

      const writer = fs.createWriteStream(pPath, { flags: append ? "a" : "w" });
      const reader = response.body.getReader();

      let lastTickAt = Date.now();
      let lastTickBytes = curBytes;
      let streamFailed = false;

      const emitDownloadProgress = (force: boolean) => {
        const now = Date.now();
        const elapsedMs = now - lastTickAt;
        if (!force && elapsedMs < this.progressIntervalMs) {
          return;
        }
        if (elapsedMs > 0) {
          const instRate = ((curBytes - lastTickBytes) * 1000) / elapsedMs;
          emaBytesPerSec =
            emaBytesPerSec === 0
              ? instRate
              : EMA_ALPHA * instRate + (1 - EMA_ALPHA) * emaBytesPerSec;
          lastTickAt = now;
          lastTickBytes = curBytes;
        }
        const rem = totalBytes > 0 ? Math.max(0, totalBytes - curBytes) : 0;
        const etaSeconds =
          totalBytes > 0 && emaBytesPerSec > 0 ? Math.ceil(rem / emaBytesPerSec) : null;
        this.emit("progress", {
          variantId: target.id,
          phase: "downloading",
          downloadedBytes: curBytes,
          totalBytes,
          bytesPerSec: Math.round(emaBytesPerSec),
          etaSeconds,
          verifyPct: 0,
        } satisfies PsionicDownloadProgress);
      };

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            if (!writer.write(value)) {
              await new Promise<void>((resolve, reject) => {
                const onDrain = () => {
                  writer.off("error", onError);
                  resolve();
                };
                const onError = (err: Error) => {
                  writer.off("drain", onDrain);
                  reject(err);
                };
                writer.once("drain", onDrain);
                writer.once("error", onError);
              });
            }
            curBytes += value.byteLength;
            emitDownloadProgress(false);
          }
        }
        await new Promise<void>((resolve, reject) => {
          const onFinish = () => {
            writer.off("error", onError);
            resolve();
          };
          const onError = (err: Error) => {
            writer.off("finish", onFinish);
            reject(err);
          };
          writer.once("finish", onFinish);
          writer.once("error", onError);
          writer.end();
        });
        emitDownloadProgress(true);
      } catch (err) {
        writer.destroy();
        await reader.cancel().catch(() => {});
        if (signal.aborted) {
          throw err;
        }
        streamFailed = true;
        attempt += 1;
        if (attempt > this.maxRetries) {
          const msg = err instanceof Error ? err.message : String(err);
          throw new Error(`Stream interrupted downloading ${target.fileName}: ${msg}`);
        }
        await sleep(this.retryDelayMs * attempt, signal);
      }

      if (!streamFailed) {
        if (target.expectedBytes === 0) {
          break;
        }
        if (curBytes >= target.expectedBytes) {
          break;
        }
        // Premature EOF before expectedBytes: retry Range from new curBytes.
        attempt += 1;
        if (attempt > this.maxRetries) {
          throw new Error(
            `Download truncated for ${target.fileName}: received ${curBytes} of ${target.expectedBytes} bytes.`,
          );
        }
        await sleep(this.retryDelayMs * attempt, signal);
      }
    }
  }

  private async runRangeDownloadAndVerify(
    variant: PsionicModelVariant,
    signal: AbortSignal,
  ): Promise<PsionicManifest> {
    const dir = this.variantDir(variant);
    const pPath = this.partPath(variant);
    const wPath = this.weightsPath(variant);

    await this.downloadUrlToPartFile({
      id: variant.id,
      name: variant.name,
      fileName: variant.fileName,
      downloadURL: variant.downloadURL,
      expectedBytes: variant.expectedBytes,
      diskHeadroomBytes: variant.diskHeadroomBytes,
      requiresHFToken: variant.requiresHFToken,
      httpRangeEnd: variant.httpRangeEnd,
      dir,
      partPath: pPath,
      signal,
    });

    // Verification phase (streaming SHA-256 + GGUF/overlay header check when unpinned).
    this.activeVerifyVariantId = variant.id;
    this.emit("status-change", this.getStatus(variant.id));

    if (!variant.sha256) {
      const headerError = await validateGGUFHeader(pPath, isOverlayVariant(variant));
      if (headerError) {
        await fsp.rm(pPath, { force: true }).catch(() => {});
        throw new Error(headerError);
      }
    }

    const verified = await this.verifyFileSha256(pPath, variant.sha256, variant.id);
    if (!verified.ok) {
      await fsp.rm(pPath, { force: true }).catch(() => {});
      throw new Error(verified.error ?? `Verification failed for ${variant.fileName}.`);
    }

    // Atomic promotion: .part -> final weights path, then atomic manifest.json.
    await fsp.rename(pPath, wPath);
    const manifest = await this.writeVerifiedManifest(variant, verified.sha256);
    this.activeVerifyVariantId = null;
    this.variantErrors.delete(variant.id);
    this.emit("status-change", this.getStatus(variant.id));
    return manifest;
  }

  /**
   * Verifies an existing downloaded weights file on disk via streaming SHA-256
   * (and GGUF/overlay header validation when SHA-256 is unpinned) and refreshes `manifest.json`.
   */
  async verifyVariant(variantId: string): Promise<PsionicManifest> {
    if (this.isBusy()) {
      throw new Error("Cannot verify local model while another download or verification is active.");
    }
    const target = this.getVariant(variantId);

    if (isOverlayVariant(target)) {
      const base = getBaseVariant(target, this.catalog);
      if (this.readVerifiedManifest(base) === null) {
        const basePath = this.weightsPath(base);
        if (!fs.existsSync(basePath)) {
          throw new Error(`Base checkpoint "${base.id}" is not downloaded yet.`);
        }
        await this.verifySingleVariantOnDisk(base);
      }
    }

    return await this.verifySingleVariantOnDisk(target);
  }

  private async verifySingleVariantOnDisk(variant: PsionicModelVariant): Promise<PsionicManifest> {
    const wPath = this.weightsPath(variant);
    try {
      const st = await fsp.stat(wPath);
      if (!st.isFile() || st.size <= 0) {
        throw new Error(`Model weights file "${variant.fileName}" is missing or empty.`);
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        throw new Error(`Model weights file "${variant.fileName}" is not downloaded yet.`);
      }
      throw err;
    }

    this.activeVerifyVariantId = variant.id;
    this.variantErrors.delete(variant.id);
    this.emit("status-change", this.getStatus(variant.id));

    try {
      if (!variant.sha256) {
        const headerErr = await validateGGUFHeader(wPath, isOverlayVariant(variant));
        if (headerErr) {
          throw new Error(headerErr);
        }
      }
      const verified = await this.verifyFileSha256(wPath, variant.sha256, variant.id);
      if (!verified.ok) {
        throw new Error(verified.error ?? `Verification failed for ${variant.fileName}.`);
      }
      const manifest = await this.writeVerifiedManifest(variant, verified.sha256);
      this.activeVerifyVariantId = null;
      this.variantErrors.delete(variant.id);
      this.emit("status-change", this.getStatus(variant.id));
      return manifest;
    } catch (err) {
      this.activeVerifyVariantId = null;
      const msg = err instanceof Error ? err.message : String(err);
      this.variantErrors.set(variant.id, msg);
      this.emit("status-change", this.getStatus(variant.id));
      throw err;
    }
  }

  /**
   * Imports a user-supplied custom `.gguf` checkpoint after validating GGUF v3 magic,
   * version 3, and `inkling2_loop` architecture metadata.
   */
  async importCustomModel(sourcePath: string): Promise<PsionicManifest> {
    if (this.isBusy()) {
      throw new Error("Cannot import a custom model while another download or verification is active.");
    }
    const headerErr = await validateGGUFHeader(sourcePath, false);
    if (headerErr) {
      throw new Error(headerErr);
    }

    const variant = getVariantById(INKLING_2_MINI_CUSTOM.id, this.catalog) ?? INKLING_2_MINI_CUSTOM;
    const dir = this.variantDir(variant);
    const pPath = this.partPath(variant);
    const wPath = this.weightsPath(variant);
    await fsp.mkdir(dir, { recursive: true });

    this.activeVerifyVariantId = variant.id;
    this.variantErrors.delete(variant.id);
    this.emit("status-change", this.getStatus(variant.id));

    try {
      await fsp.copyFile(sourcePath, pPath);
      const verified = await this.verifyFileSha256(pPath, "", variant.id);
      if (!verified.ok) {
        await fsp.rm(pPath, { force: true }).catch(() => {});
        throw new Error(verified.error ?? "Custom model verification failed.");
      }
      await fsp.rename(pPath, wPath);
      const manifest = await this.writeVerifiedManifest(variant, verified.sha256);
      this.activeVerifyVariantId = null;
      this.emit("status-change", this.getStatus(variant.id));
      return manifest;
    } catch (err) {
      this.activeVerifyVariantId = null;
      const msg = err instanceof Error ? err.message : String(err);
      this.variantErrors.set(variant.id, msg);
      this.emit("status-change", this.getStatus(variant.id));
      throw err;
    }
  }

  /**
   * Safely deletes a model variant. Refuses while a turn, download, or verification is active,
   * and stops the local inference server before removing files on disk.
   */
  async deleteVariant(
    variantId: string,
    opts: DeleteVariantOptions = {},
  ): Promise<void> {
    const v = this.getVariant(variantId);
    if (opts.isTurnActive?.()) {
      throw new Error("Cannot delete local model while an inference turn is active.");
    }
    if (this.isBusy(v.id)) {
      throw new Error(
        `Cannot delete "${v.id}" while a download or verification is in progress.`,
      );
    }

    if (opts.stopServer) {
      await opts.stopServer();
    }

    await fsp.rm(this.weightsPath(v), { force: true });
    await fsp.rm(this.partPath(v), { force: true });
    await fsp.rm(this.manifestPath(v), { force: true });
    await fsp.rmdir(this.variantDir(v)).catch(() => {});

    this.pausedVariants.delete(v.id);
    this.variantErrors.delete(v.id);
    this.lastVerifyPct.delete(v.id);
    this.emit("status-change", this.getStatus(v.id));
  }
}
