// Firm reason: 6 (Electron desktop main-process Psionic model store, multi-shard Range downloader, Qwen4 companions, and SHA-256 verifier in Node.js #14337)

import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { EffectPubSubEmitter } from "./effectEventBus.ts";
import { PubSub, Stream } from "effect";
import { agentEnvRuntime } from "../agentEnvConfig.ts";
import { makeDeferredPromise } from "../sovereign/asyncRuntime.ts";
import { preflightHuggingFaceGguf, type HfGgufPreflightOptions, type HfGgufPreflightResult } from "./ggufInspector.ts";
import { validateHFToken, writeAtomicFile } from "./storeHelpers.ts";
import {
  DSPARK_MTP_COMPANION, INKLING_2_MINI_CUSTOM, INKLING_DEFAULT_LOOPS,
  PSIONIC_COMPANION_CATALOG, PSIONIC_MODEL_CATALOG, QWEN4_35B_A3B_CUSTOM,
  QWEN4_MMPROJ_BF16_COMPANION, QWEN4_MTP_Q4KM_COMPANION,
  getBaseVariant, getCompanionById, getVariantById, isOverlayVariant, resolveVariantModelFamily,
  type PsionicCompanionFile, type PsionicModelShard, type PsionicModelVariant, type SwarmLocator,
} from "./catalog.ts";
import { getFreeDiskBytes } from "./hardware.ts";
import { runSwarmFetch } from "./swarmSeedManager.ts";
import {
  downloadUrlToPartFileWithSwarm, expectedArchitectureForVariant, findQwen4RepackCacheFilesOnDisk,
  inspectManifestGgufMetaOnDisk, readVerifiedCompanionManifestFromDisk, readVerifiedVariantManifestFromDisk,
  resolveCustomModelVariantTarget, validateGGUFHeader, verifyAndPromoteShardsOnDisk,
  verifyExistingShardsOnDisk, verifyFileSha256OnDisk,
  type DeleteVariantOptions, type ExpectedGgufArchitecture, type PsionicCompanionStatus,
  type PsionicDownloadProgress, type PsionicManifest, type PsionicManifestGgufMeta,
  type PsionicManifestShard, type PsionicSecretStorage, type PsionicStoreOptions,
  type PsionicVariantInstallState, type PsionicVariantStatus, type VerifyFileResult,
} from "./storeIo.ts";
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"

export {
  expectedArchitectureForVariant, validateGGUFHeader, validateHFToken,
  type DeleteVariantOptions, type ExpectedGgufArchitecture, type HfGgufPreflightOptions, type HfGgufPreflightResult,
  type PsionicCompanionStatus, type PsionicDownloadProgress, type PsionicManifest, type PsionicManifestGgufMeta,
  type PsionicManifestShard, type PsionicSecretStorage, type PsionicStoreOptions,
  type PsionicVariantInstallState, type PsionicVariantStatus, type VerifyFileResult,
};

const DEFAULT_PROGRESS_INTERVAL_MS = 250;
const DEFAULT_RETRY_DELAY_MS = 1000;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_VERIFY_CHUNK_BYTES = 4 * 1024 * 1024;

export class PsionicModelStore extends EffectPubSubEmitter {
  readonly rootDir: string;
  readonly catalog: readonly PsionicModelVariant[];
  readonly companion: PsionicCompanionFile;
  readonly companions: readonly PsionicCompanionFile[];
  private readonly homeDir: string;
  private readonly fetchFn: typeof fetch;
  private readonly hasCustomFetchFn: boolean;
  private readonly secretStorage: PsionicSecretStorage | undefined;
  private readonly env: NodeJS.ProcessEnv;
  private readonly progressIntervalMs: number;
  private readonly retryDelayMs: number;
  private readonly maxRetries: number;
  private readonly verifyChunkBytes: number;
  private readonly freeDiskBytesFn: (targetPath: string) => number;
  private readonly swarmBinaryPath: string | null;
  private readonly explicitSwarmBinary: boolean;
  private readonly getHfFirst: (() => boolean) | undefined;
  private readonly swarmExtraPeers: readonly string[] | undefined;
  private readonly swarmDisableLsd: boolean | undefined;
  private readonly swarmDisableDht: boolean | undefined;
  private readonly swarmGraceMs: number | undefined;
  private readonly onBeforeUnlinkPaths: ((paths: readonly string[]) => Promise<void>) | undefined;

  private activeDownload: {
    variantId: string;
    partPaths: readonly string[];
    isCompanion: boolean;
    companionSpec?: PsionicCompanionFile;
    controller: AbortController;
    mode: "running" | "pausing" | "canceling";
    promise: Promise<void>;
  } | null = null;

  private activeVerifyVariantId: string | null = null;
  private readonly pausedVariants = new Set<string>();
  private readonly variantErrors = new Map<string, string>();
  private readonly lastVerifyPct = new Map<string, number>();

  /** Effect v4 PubSub streams mirroring download progress and variant status changes (#14499). */
  readonly progressPubSub: PubSub.PubSub<PsionicDownloadProgress>;
  readonly statusPubSub: PubSub.PubSub<PsionicVariantStatus>;
  readonly progressStream: Stream.Stream<PsionicDownloadProgress>;
  readonly statusStream: Stream.Stream<PsionicVariantStatus>;

  constructor(opts: PsionicStoreOptions = {}) {
    super();
    this.progressPubSub = agentEnvRuntime.runSync(PubSub.sliding<PsionicDownloadProgress>(64));
    this.statusPubSub = agentEnvRuntime.runSync(PubSub.sliding<PsionicVariantStatus>(64));
    this.progressStream = Stream.fromPubSub(this.progressPubSub);
    this.statusStream = Stream.fromPubSub(this.statusPubSub);
    this.on("progress", (progress: PsionicDownloadProgress) => {
      PubSub.publishUnsafe(this.progressPubSub, progress);
    });
    this.on("status-change", (status: PsionicVariantStatus) => {
      PubSub.publishUnsafe(this.statusPubSub, status);
    });
    this.homeDir = opts.homeDir ?? os.homedir();
    this.rootDir = opts.rootDir ?? path.join(this.homeDir, ".openagents", "models");
    this.catalog = opts.catalog ?? PSIONIC_MODEL_CATALOG;
    this.companion = opts.companion ?? DSPARK_MTP_COMPANION;
    this.companions = opts.companions ?? PSIONIC_COMPANION_CATALOG;
    this.fetchFn = opts.fetchFn ?? fetch;
    this.hasCustomFetchFn = opts.fetchFn !== undefined;
    this.secretStorage = opts.secretStorage;
    this.env = opts.env ?? process.env;
    this.progressIntervalMs = opts.progressIntervalMs ?? DEFAULT_PROGRESS_INTERVAL_MS;
    this.retryDelayMs = opts.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
    this.maxRetries = opts.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.verifyChunkBytes = opts.verifyChunkBytes ?? DEFAULT_VERIFY_CHUNK_BYTES;
    this.freeDiskBytesFn = opts.freeDiskBytesFn ?? ((p) => getFreeDiskBytes(p));
    this.swarmBinaryPath = opts.swarmBinaryPath ?? null;
    this.explicitSwarmBinary = opts.swarmBinaryPath !== undefined && opts.swarmBinaryPath !== null;
    this.getHfFirst = opts.getHfFirst;
    this.swarmExtraPeers = opts.swarmExtraPeers;
    this.swarmDisableLsd = opts.swarmDisableLsd;
    this.swarmDisableDht = opts.swarmDisableDht;
    this.swarmGraceMs = opts.swarmGraceMs;
    this.onBeforeUnlinkPaths = opts.onBeforeUnlinkPaths;
  }

  getVariant(variantId: string): PsionicModelVariant {
    const found = getVariantById(variantId, this.catalog);
    if (!found) {
      throw new Error(`Unknown Psionic model variant: "${variantId}"`);
    }
    return found;
  }

  getCompanion(companionOrId?: PsionicCompanionFile | string): PsionicCompanionFile {
    if (!companionOrId) return this.companion;
    if (typeof companionOrId !== "string") return companionOrId;
    if (companionOrId === this.companion.id) return this.companion;
    const found = getCompanionById(companionOrId, this.companions);
    if (!found) {
      throw new Error(`Unknown Psionic companion file: "${companionOrId}"`);
    }
    return found;
  }

  variantDir(variant: PsionicModelVariant | string): string {
    const resolved = typeof variant === "string" ? getVariantById(variant, this.catalog) : variant;
    const dirName = resolved?.installDirName ?? (typeof variant === "string" ? variant : variant.id);
    return path.join(this.rootDir, dirName);
  }

  weightsPath(variant: PsionicModelVariant | string): string {
    const v = typeof variant === "string" ? this.getVariant(variant) : variant;
    return path.join(this.variantDir(v), v.fileName);
  }

  shardWeightsPath(variant: PsionicModelVariant | string, shard: PsionicModelShard): string {
    return path.join(this.variantDir(variant), shard.fileName);
  }

  shardPartPath(variant: PsionicModelVariant | string, shard: PsionicModelShard): string {
    return `${this.shardWeightsPath(variant, shard)}.part`;
  }

  allWeightsPaths(variant: PsionicModelVariant | string): string[] {
    const v = typeof variant === "string" ? this.getVariant(variant) : variant;
    if (v.shards && v.shards.length > 0) {
      return v.shards.map((s) => this.shardWeightsPath(v, s));
    }
    return [this.weightsPath(v)];
  }

  allPartPaths(variant: PsionicModelVariant | string): string[] {
    const v = typeof variant === "string" ? this.getVariant(variant) : variant;
    if (v.shards && v.shards.length > 0) {
      return v.shards.map((s) => this.shardPartPath(v, s));
    }
    return [this.partPath(v)];
  }

  partPath(variant: PsionicModelVariant | string): string {
    return `${this.weightsPath(variant)}.part`;
  }

  manifestPath(variant: PsionicModelVariant | string): string {
    const v = typeof variant === "string" ? getVariantById(variant, this.catalog) : variant;
    if (v?.installDirName) {
      return path.join(this.variantDir(v), `${v.id}.manifest.json`);
    }
    return path.join(this.variantDir(variant), "manifest.json");
  }

  psionicCacheDir(): string {
    const explicit =
      this.env["QWEN4_REPACK_CACHE_DIR"]?.trim() ||
      this.env["QWEN4_PREFIX_CACHE_DIR"]?.trim() ||
      this.env["QWEN4_CACHE_DIR"]?.trim();
    return explicit || path.join(this.homeDir, ".openagents", "cache", "psionic");
  }

  findQwen4RepackCacheFiles(variant: PsionicModelVariant | string): string[] {
    const v = typeof variant === "string" ? this.getVariant(variant) : variant;
    return findQwen4RepackCacheFilesOnDisk(
      v,
      this.psionicCacheDir(),
      this.readVerifiedManifest(v)?.sha256,
    );
  }

  hasQwen4RepackCache(variant: PsionicModelVariant | string): boolean {
    return this.findQwen4RepackCacheFiles(variant).length > 0;
  }

  private companionDir(companion: PsionicCompanionFile): string {
    if (companion.installDirName) {
      return path.join(this.rootDir, companion.installDirName);
    }
    return this.variantDir(companion.baseVariantId);
  }

  companionPath(companion: PsionicCompanionFile = this.companion): string {
    return path.join(this.companionDir(companion), companion.fileName);
  }

  companionPartPath(companion: PsionicCompanionFile = this.companion): string {
    return `${this.companionPath(companion)}.part`;
  }

  companionManifestPath(companion: PsionicCompanionFile = this.companion): string {
    return path.join(this.companionDir(companion), `${companion.id}.manifest.json`);
  }

  hasCompanionFile(companion: PsionicCompanionFile = this.companion): boolean {
    try {
      const st = fs.statSync(this.companionPath(companion));
      return st.isFile() && st.size > 0;
    } catch {
      return false;
    }
  }

  private isPreexistingCompanionRecognized(companion: PsionicCompanionFile): boolean {
    if (!companion.installDirName && companion.modelFamily !== "qwen4-35b-a3b") {
      return false;
    }
    if (companion.expectedBytes <= 0) {
      return false;
    }
    if (fs.existsSync(this.companionManifestPath(companion))) {
      return false;
    }
    try {
      const targetPath = this.companionPath(companion);
      const st = fs.statSync(targetPath);
      if (!st.isFile() || st.size !== companion.expectedBytes) {
        return false;
      }
      // Checkpoints like PQ4A v24_L11_24 and v35_L11_24 share identical byte size (90,470,232 B);
      // verify SHA-256 on small companions (<= 256 MiB) so outdated checkpoints are detected accurately.
      if (companion.sha256 && companion.expectedBytes <= 256 * 1024 * 1024) {
        const digest = crypto
          .createHash("sha256")
          .update(fs.readFileSync(targetPath))
          .digest("hex");
        return digest.toLowerCase() === companion.sha256.toLowerCase();
      }
      return true;
    } catch {
      return false;
    }
  }

  private isPreexistingVariantRecognized(variant: PsionicModelVariant): boolean {
    if (!variant.installDirName && resolveVariantModelFamily(variant) !== "qwen4-35b-a3b") {
      return false;
    }
    if (variant.isCustom || fs.existsSync(this.manifestPath(variant))) {
      return false;
    }
    try {
      if (variant.shards && variant.shards.length > 0) {
        return variant.shards.every((shard) => {
          if (shard.expectedBytes <= 0) return false;
          const st = fs.statSync(this.shardWeightsPath(variant, shard));
          return st.isFile() && st.size === shard.expectedBytes;
        });
      }
      if (variant.expectedBytes <= 0) return false;
      const st = fs.statSync(this.weightsPath(variant));
      return st.isFile() && st.size === variant.expectedBytes;
    } catch {
      return false;
    }
  }

  readVerifiedCompanionManifest(
    companion: PsionicCompanionFile = this.companion,
  ): PsionicManifest | null {
    return readVerifiedCompanionManifestFromDisk({
      companion,
      manifestPath: this.companionManifestPath(companion),
      companionPath: this.companionPath(companion),
      defaultLoops: INKLING_DEFAULT_LOOPS,
    });
  }

  private async writeVerifiedCompanionManifest(
    companion: PsionicCompanionFile,
    sha256: string,
  ): Promise<PsionicManifest> {
    const cPath = this.companionPath(companion);
    const stat = await fsp.stat(cPath);
    const loops = companion.modelFamily === "qwen4-35b-a3b" ? 1 : INKLING_DEFAULT_LOOPS;
    const manifest: PsionicManifest = {
      model_id: companion.id,
      weights: companion.fileName,
      bytes: stat.size,
      sha256: sha256.toLowerCase(),
      mtime: Math.floor(stat.mtimeMs / 1000),
      verified: true,
      loops,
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
    const preexistingRecognized = manifest === null && this.isPreexistingCompanionRecognized(companion);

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
      verified: manifest !== null || preexistingRecognized,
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

  getQwen4MtpStatus(): PsionicCompanionStatus {
    return this.getCompanionStatus(
      this.getCompanion(QWEN4_MTP_Q4KM_COMPANION.id),
    );
  }

  getQwen4MmprojStatus(): PsionicCompanionStatus {
    return this.getCompanionStatus(
      this.getCompanion(QWEN4_MMPROJ_BF16_COMPANION.id),
    );
  }

  /**
   * Validates an existing manifest against on-disk weights size(s) and mtime(s) (seconds precision).
   */
  readVerifiedManifest(variant: PsionicModelVariant | string): PsionicManifest | null {
    const v = typeof variant === "string" ? this.getVariant(variant) : variant;
    const candidateManifestPaths = [this.manifestPath(v)];
    if (v.installDirName) {
      candidateManifestPaths.push(path.join(this.variantDir(v), "manifest.json"));
    }
    const defaultLoops =
      resolveVariantModelFamily(v) === "qwen4-35b-a3b" ? 1 : INKLING_DEFAULT_LOOPS;
    return readVerifiedVariantManifestFromDisk({
      variant: v,
      candidateManifestPaths,
      weightsPath: this.weightsPath(v),
      shardWeightsPath: (shard) => this.shardWeightsPath(v, shard),
      defaultLoops,
    });
  }

  listVerifiedFilePaths(): string[] {
    const seen = new Set<string>();
    for (const v of this.catalog) {
      if (this.readVerifiedManifest(v) !== null || this.isPreexistingVariantRecognized(v)) {
        for (const p of this.allWeightsPaths(v)) {
          if (fs.existsSync(p)) seen.add(p);
        }
      }
    }
    for (const c of this.companions) {
      if (this.readVerifiedCompanionManifest(c) !== null || this.isPreexistingCompanionRecognized(c)) {
        const cp = this.companionPath(c);
        if (fs.existsSync(cp)) seen.add(cp);
      }
    }
    return [...seen];
  }

  isInstalled(variantId: string): boolean {
    const v = this.getVariant(variantId);
    const selfReady =
      this.readVerifiedManifest(v) !== null || this.isPreexistingVariantRecognized(v);
    if (!selfReady) return false;
    if (isOverlayVariant(v)) {
      const base = getBaseVariant(v, this.catalog);
      return (
        this.readVerifiedManifest(base) !== null || this.isPreexistingVariantRecognized(base)
      );
    }
    return true;
  }

  private computePartialDownloadedBytes(variant: PsionicModelVariant): number {
    if (variant.shards && variant.shards.length > 0) {
      let sum = 0;
      for (const shard of variant.shards) {
        try {
          const finalSt = fs.statSync(this.shardWeightsPath(variant, shard));
          if (finalSt.isFile() && finalSt.size === shard.expectedBytes) {
            sum += finalSt.size;
            continue;
          }
        } catch (err) { recordNonFatalError("sidecars/store", err) }
        try {
          sum += fs.statSync(this.shardPartPath(variant, shard)).size;
        } catch (err) { recordNonFatalError("sidecars/store", err) }
      }
      return sum;
    }
    try {
      return fs.statSync(this.partPath(variant)).size;
    } catch {
      return 0;
    }
  }

  getStatus(variantId: string): PsionicVariantStatus {
    const v = this.getVariant(variantId);
    const wPath = this.weightsPath(v);
    const pPath = this.partPath(v);
    const mPath = this.manifestPath(v);
    const manifest = this.readVerifiedManifest(v);
    const preexistingReady = manifest === null && this.isPreexistingVariantRecognized(v);
    const installed = this.isInstalled(v.id);

    let downloadedBytes = 0;
    if (manifest) {
      downloadedBytes = manifest.bytes;
    } else if (preexistingReady) {
      downloadedBytes = v.expectedBytes;
    } else {
      downloadedBytes = this.computePartialDownloadedBytes(v);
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
    } else if (installed) {
      state = "ready";
    } else if (error) {
      state = "error";
    } else {
      state = "not_installed";
    }

    return {
      variantId: v.id,
      state,
      installed,
      weightsPath: wPath,
      partPath: pPath,
      manifestPath: mPath,
      manifest,
      downloadedBytes,
      totalBytes,
      verifyPct: this.lastVerifyPct.get(v.id) ?? (installed ? 100 : 0),
      error,
    };
  }

  async preflightHuggingFaceUrl(
    url: string,
    opts?: Omit<HfGgufPreflightOptions, "hfToken" | "fetchFn" | "freeDiskBytes"> & {
      readonly freeDiskBytes?: number | undefined;
    },
  ): Promise<HfGgufPreflightResult> {
    const hfToken = await this.resolveHFToken();
    const freeDiskBytes = opts?.freeDiskBytes ?? this.freeDiskBytesFn(this.rootDir);
    return preflightHuggingFaceGguf(url, {
      ...opts,
      hfToken,
      fetchFn: this.fetchFn,
      freeDiskBytes,
    });
  }

  async writeVerifiedManifest(
    variant: PsionicModelVariant,
    sha256: string,
    shardDigests?: readonly { readonly fileName: string; readonly sha256: string }[],
  ): Promise<PsionicManifest> {
    const loops = resolveVariantModelFamily(variant) === "qwen4-35b-a3b" ? 1 : INKLING_DEFAULT_LOOPS;
    const verifiedAt = Math.floor(Date.now() / 1000);

    if (variant.shards && variant.shards.length > 0) {
      let totalBytes = 0;
      const manifestShards: PsionicManifestShard[] = [];
      for (let i = 0; i < variant.shards.length; i += 1) {
        const shard = variant.shards[i]!;
        const sStat = await fsp.stat(this.shardWeightsPath(variant, shard));
        totalBytes += sStat.size;
        const digestEntry = shardDigests?.find((d) => d.fileName === shard.fileName);
        manifestShards.push({
          fileName: shard.fileName,
          bytes: sStat.size,
          sha256: (digestEntry?.sha256 ?? shard.sha256).toLowerCase(),
          mtime: Math.floor(sStat.mtimeMs / 1000),
        });
      }
      const firstShardPath = this.shardWeightsPath(variant, variant.shards[0]!);
      const ggufMeta =
        expectedArchitectureForVariant(variant) === "nemotron_decision" ||
        expectedArchitectureForVariant(variant) === "nemochonk"
          ? undefined
          : await inspectManifestGgufMetaOnDisk(firstShardPath);
      const primaryMtime = manifestShards[0]?.mtime ?? verifiedAt;
      const primarySha = (manifestShards[0]?.sha256 ?? sha256).toLowerCase();
      const manifest: PsionicManifest = {
        model_id: variant.id,
        weights: variant.fileName,
        bytes: totalBytes,
        sha256: primarySha,
        mtime: primaryMtime,
        verified: true,
        loops,
        verified_at: verifiedAt,
        shards: manifestShards,
        ...(ggufMeta !== undefined ? { gguf_meta: ggufMeta } : {}),
      };
      const sortedJson = `${JSON.stringify({
        bytes: manifest.bytes,
        ...(manifest.gguf_meta !== undefined ? { gguf_meta: manifest.gguf_meta } : {}),
        loops: manifest.loops,
        model_id: manifest.model_id,
        mtime: manifest.mtime,
        sha256: manifest.sha256,
        shards: manifest.shards,
        verified: manifest.verified,
        verified_at: manifest.verified_at,
        weights: manifest.weights,
      })}\n`;
      await writeAtomicFile(this.manifestPath(variant), sortedJson);
      return manifest;
    }

    const wPath = this.weightsPath(variant);
    const stat = await fsp.stat(wPath);
    const ggufMeta = await inspectManifestGgufMetaOnDisk(wPath);
    const manifest: PsionicManifest = {
      model_id: variant.id,
      weights: variant.fileName,
      bytes: stat.size,
      sha256: sha256.toLowerCase(),
      mtime: Math.floor(stat.mtimeMs / 1000),
      verified: true,
      loops,
      verified_at: verifiedAt,
      ...(ggufMeta !== undefined ? { gguf_meta: ggufMeta } : {}),
    };
    const sortedJson = `${JSON.stringify({
      bytes: manifest.bytes,
      ...(manifest.gguf_meta !== undefined ? { gguf_meta: manifest.gguf_meta } : {}),
      loops: manifest.loops,
      model_id: manifest.model_id,
      mtime: manifest.mtime,
      sha256: manifest.sha256,
      verified: manifest.verified,
      verified_at: manifest.verified_at,
      weights: manifest.weights,
    })}\n`;
    await writeAtomicFile(this.manifestPath(variant), sortedJson);
    return manifest;
  }

  /**
   * Streams a file in chunks to compute SHA-256 and emit `verifyPct` 0..100.
   */
  async verifyFileSha256(
    filePath: string,
    expectedSha256: string,
    variantId: string,
    aggregate?: { readonly offsetBytes: number; readonly grandTotalBytes: number },
  ): Promise<VerifyFileResult> {
    return verifyFileSha256OnDisk({
      filePath,
      expectedSha256,
      variantId,
      verifyChunkBytes: this.verifyChunkBytes,
      progressIntervalMs: this.progressIntervalMs,
      ...(aggregate !== undefined ? { aggregate } : {}),
      onProgress: (pct, progress) => {
        this.lastVerifyPct.set(variantId, pct);
        this.emit("progress", progress);
      },
    });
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
      const stored = await this.secretStorage.load().catch((err) => { recordNonFatalError("sidecars/store", err); return null });
      if (stored) {
        try {
          return validateHFToken(stored);
        } catch (err) { recordNonFatalError("sidecars/store", err) }
      }
    }

    const envToken = this.env.HF_TOKEN;
    if (envToken) {
      try {
        return validateHFToken(envToken);
      } catch (err) { recordNonFatalError("sidecars/store", err) }
    }

    const fallbackPaths = [
      path.join(this.homeDir, ".openagents", "hf-token"),
      path.join(this.homeDir, ".cache", "huggingface", "token"),
    ];
    for (const tokenPath of fallbackPaths) {
      try {
        const content = await fsp.readFile(tokenPath, "utf8");
        return validateHFToken(content);
      } catch (err) { recordNonFatalError("sidecars/store", err) }
    }
    return null;
  }

  // ---- Download lifecycle (Range resume, multi-shard, retries, auto-chain base, pause/resume/cancel) ----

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
    const hasDownloadSource =
      Boolean(target.downloadURL) || Boolean(target.shards && target.shards.length > 0);
    if (target.isCustom || !hasDownloadSource) {
      throw new Error(`Variant "${variantId}" is not downloadable; import a local GGUF file instead.`);
    }
    if (this.activeDownload) {
      throw new Error(
        `A download is already in progress for "${this.activeDownload.variantId}".`,
      );
    }

    this.pausedVariants.delete(target.id);
    this.variantErrors.delete(target.id);

    if (isOverlayVariant(target)) {
      const base = getBaseVariant(target, this.catalog);
      if (!this.isInstalled(base.id)) {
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
    const { variantId, partPaths, isCompanion, companionSpec, controller, promise } =
      this.activeDownload;
    this.activeDownload.mode = "canceling";
    this.pausedVariants.delete(variantId);
    controller.abort();
    await promise.catch((err) => { recordNonFatalError("sidecars/store", err) });
    for (const pPath of partPaths) {
      await fsp.rm(pPath, { force: true }).catch((err) => { recordNonFatalError("sidecars/store", err) });
      await fsp.rm(`${pPath}.state.json`, { force: true }).catch((err) => { recordNonFatalError("sidecars/store", err) });
    }
    this.variantErrors.delete(variantId);
    if (isCompanion) {
      this.emit("companion-change", this.getCompanionStatus(companionSpec ?? this.companion));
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
    const { promise: donePromise, resolve: resolveDone } = makeDeferredPromise<void>();

    this.activeDownload = {
      variantId: variant.id,
      partPaths: this.allPartPaths(variant),
      isCompanion: false,
      controller,
      mode: "running",
      promise: donePromise,
    };
    this.emit("status-change", this.getStatus(variant.id));

    try {
      const manifest =
        variant.shards && variant.shards.length > 0
          ? await this.runMultiShardDownloadAndVerify(variant, variant.shards, controller.signal)
          : await this.runRangeDownloadAndVerify(variant, controller.signal);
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
   * Downloads and SHA-256-verifies a companion artifact (`mtp.safetensors`, `mtp-Qwen4-*.gguf`,
   * or `mmproj-Qwen4-*.gguf`) with resumable Range requests.
   */
  async downloadCompanion(
    companionOrId: PsionicCompanionFile | string = this.companion,
  ): Promise<PsionicManifest> {
    const companion = this.getCompanion(companionOrId);
    const existingManifest = this.readVerifiedCompanionManifest(companion);
    if (existingManifest) {
      return existingManifest;
    }
    if (this.activeDownload) {
      throw new Error(
        `A download is already in progress for "${this.activeDownload.variantId}".`,
      );
    }

    if (this.hasCompanionFile(companion)) {
      try {
        return await this.verifyCompanion(companion);
      } catch (err) { recordNonFatalError("sidecars/store", err) }
    }

    this.pausedVariants.delete(companion.id);
    this.variantErrors.delete(companion.id);

    const controller = new AbortController();
    const { promise: donePromise, resolve: resolveDone } = makeDeferredPromise<void>();

    const pPath = this.companionPartPath(companion);
    const cPath = this.companionPath(companion);

    this.activeDownload = {
      variantId: companion.id,
      partPaths: [pPath],
      isCompanion: true,
      companionSpec: companion,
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
        sha256: companion.sha256,
        swarm: companion.swarm,
        gateTarget: companion.fileName.toLowerCase().endsWith(".safetensors")
          ? "safetensors"
          : companion.id.includes("mmproj")
            ? "mmproj"
            : "raw",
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
        await fsp.rm(pPath, { force: true }).catch((err) => { recordNonFatalError("sidecars/store", err) });
        throw new Error(verified.error ?? `Verification failed for ${companion.fileName}.`);
      }
      if (companion.expectedBytes > 0 && verified.bytes !== companion.expectedBytes) {
        await fsp.rm(pPath, { force: true }).catch((err) => { recordNonFatalError("sidecars/store", err) });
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

  async verifyCompanion(
    companionOrId: PsionicCompanionFile | string = this.companion,
  ): Promise<PsionicManifest> {
    const companion = this.getCompanion(companionOrId);
    if (this.isBusy()) {
      throw new Error(
        `Cannot verify ${companion.name} while another download or verification is active.`,
      );
    }
    const cPath = this.companionPath(companion);
    try {
      const st = await fsp.stat(cPath);
      if (!st.isFile() || st.size <= 0) {
        throw new Error(`Companion file "${companion.fileName}" is missing or empty.`);
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        throw new Error(`Companion file "${companion.fileName}" is not downloaded yet.`);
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

  async deleteCompanion(
    companionOrId: PsionicCompanionFile | string = this.companion,
    opts: DeleteVariantOptions = {},
  ): Promise<void> {
    const companion = this.getCompanion(companionOrId);
    if (opts.isTurnActive?.()) {
      throw new Error(`Cannot remove ${companion.name} while an inference turn is active.`);
    }
    if (this.isBusy(companion.id)) {
      throw new Error(
        `Cannot remove "${companion.fileName}" while a download or verification is in progress.`,
      );
    }
    if (opts.stopServer) {
      await opts.stopServer();
    }
    const cPath = this.companionPath(companion);
    if (this.onBeforeUnlinkPaths) {
      await this.onBeforeUnlinkPaths([cPath]);
    }
    await fsp.rm(cPath, { force: true });
    await fsp.rm(this.companionPartPath(companion), { force: true });
    await fsp.rm(`${this.companionPartPath(companion)}.state.json`, { force: true });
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
    readonly sha256?: string | undefined;
    readonly swarm?: SwarmLocator | undefined;
    readonly gateTarget?: string | undefined;
    readonly diskHeadroomBytes: number;
    readonly requiresHFToken: boolean;
    readonly httpRangeEnd: number | null;
    readonly dir: string;
    readonly partPath: string;
    readonly signal: AbortSignal;
    readonly aggregateOffsetBytes?: number;
    readonly aggregateTotalBytes?: number;
  }): Promise<void> {
    const hfToken = await this.resolveHFToken();
    await downloadUrlToPartFileWithSwarm({
      ...target,
      hfToken,
      swarmBinaryPath: this.swarmBinaryPath,
      hasCustomFetchFn: this.hasCustomFetchFn,
      explicitSwarmBinary: this.explicitSwarmBinary,
      env: this.env,
      getHfFirst: this.getHfFirst,
      swarmExtraPeers: this.swarmExtraPeers,
      swarmDisableLsd: this.swarmDisableLsd,
      swarmDisableDht: this.swarmDisableDht,
      swarmGraceMs: this.swarmGraceMs,
      fetchFn: this.fetchFn,
      freeDiskBytesFn: this.freeDiskBytesFn,
      maxRetries: this.maxRetries,
      retryDelayMs: this.retryDelayMs,
      progressIntervalMs: this.progressIntervalMs,
      runSwarmFetchFn: runSwarmFetch,
      onProgress: (progress) => this.emit("progress", progress),
    });
  }

  private async runRangeDownloadAndVerify(
    variant: PsionicModelVariant,
    signal: AbortSignal,
  ): Promise<PsionicManifest> {
    const dir = this.variantDir(variant);
    const pPath = this.partPath(variant);
    const wPath = this.weightsPath(variant);

    const variantArch = expectedArchitectureForVariant(variant);
    const gateTarget =
      variant.overlayKind === "maple"
        ? "maple"
        : variant.overlayKind === "lora"
          ? "lora"
          : variantArch === "nemotron_decision" || variantArch === "nemochonk"
            ? "safetensors"
            : variantArch === "qwen4exp"
              ? "qwen4"
              : variantArch === "muse-glimmer"
                ? "raw"
                : "inkling2";

    await this.downloadUrlToPartFile({
      id: variant.id,
      name: variant.name,
      fileName: variant.fileName,
      downloadURL: variant.downloadURL,
      expectedBytes: variant.expectedBytes,
      sha256: variant.sha256,
      swarm: variant.swarm,
      gateTarget,
      diskHeadroomBytes: variant.diskHeadroomBytes,
      requiresHFToken: variant.requiresHFToken,
      httpRangeEnd: variant.httpRangeEnd,
      dir,
      partPath: pPath,
      signal,
    });

    this.activeVerifyVariantId = variant.id;
    this.emit("status-change", this.getStatus(variant.id));

    const expectedArch = expectedArchitectureForVariant(variant);
    if (!variant.sha256 || expectedArch === "qwen4exp") {
      const headerError = await validateGGUFHeader(
        pPath,
        isOverlayVariant(variant),
        expectedArch,
      );
      if (headerError) {
        await fsp.rm(pPath, { force: true }).catch((err) => { recordNonFatalError("sidecars/store", err) });
        throw new Error(headerError);
      }
    }

    const verified = await this.verifyFileSha256(pPath, variant.sha256, variant.id);
    if (!verified.ok) {
      await fsp.rm(pPath, { force: true }).catch((err) => { recordNonFatalError("sidecars/store", err) });
      throw new Error(verified.error ?? `Verification failed for ${variant.fileName}.`);
    }

    await fsp.rename(pPath, wPath);
    const manifest = await this.writeVerifiedManifest(variant, verified.sha256);
    this.activeVerifyVariantId = null;
    this.variantErrors.delete(variant.id);
    this.emit("status-change", this.getStatus(variant.id));
    return manifest;
  }

  private async runMultiShardDownloadAndVerify(
    variant: PsionicModelVariant,
    shards: readonly PsionicModelShard[],
    signal: AbortSignal,
  ): Promise<PsionicManifest> {
    const dir = this.variantDir(variant);
    await fsp.mkdir(dir, { recursive: true });

    const grandTotalBytes = shards.reduce((acc, s) => acc + s.expectedBytes, 0);

    // Pre-check total remaining disk space across all shards before downloading.
    let totalRemaining = 0;
    for (const shard of shards) {
      const finalPath = this.shardWeightsPath(variant, shard);
      const partPath = this.shardPartPath(variant, shard);
      let existingBytes = 0;
      try {
        const st = await fsp.stat(finalPath);
        if (st.isFile() && st.size === shard.expectedBytes) {
          existingBytes = st.size;
        }
      } catch (err) { recordNonFatalError("sidecars/store", err) }
      if (existingBytes === 0) {
        try {
          existingBytes = Math.min(shard.expectedBytes, (await fsp.stat(partPath)).size);
        } catch {
          existingBytes = 0;
        }
      }
      totalRemaining += Math.max(0, shard.expectedBytes - existingBytes);
    }

    const freeBytes = this.freeDiskBytesFn(dir);
    const requiredFree = totalRemaining + variant.diskHeadroomBytes;
    if (freeBytes > 0 && freeBytes < requiredFree) {
      throw new Error(
        `Insufficient free disk space for ${variant.name}: need ${requiredFree} bytes, only ${freeBytes} bytes available.`,
      );
    }

    let completedOffsetBytes = 0;
    for (const shard of shards) {
      const finalPath = this.shardWeightsPath(variant, shard);
      const partPath = this.shardPartPath(variant, shard);
      let finalMatchesSize = false;
      try {
        const st = await fsp.stat(finalPath);
        finalMatchesSize = st.isFile() && st.size === shard.expectedBytes;
      } catch {
        finalMatchesSize = false;
      }

      if (!finalMatchesSize) {
        await this.downloadUrlToPartFile({
          id: variant.id,
          name: `${variant.name} (${shard.fileName})`,
          fileName: shard.fileName,
          downloadURL: shard.downloadURL,
          expectedBytes: shard.expectedBytes,
          sha256: shard.sha256,
          swarm: shard.swarm,
          gateTarget: shard.fileName.toLowerCase().endsWith(".safetensors")
            ? "safetensors"
            : completedOffsetBytes === 0
              ? "qwen4"
              : "raw",
          diskHeadroomBytes: 0,
          requiresHFToken: variant.requiresHFToken,
          httpRangeEnd: null,
          dir,
          partPath,
          signal,
          aggregateOffsetBytes: completedOffsetBytes,
          aggregateTotalBytes: grandTotalBytes,
        });
      }
      completedOffsetBytes += shard.expectedBytes;
    }

    this.activeVerifyVariantId = variant.id;
    this.emit("status-change", this.getStatus(variant.id));

    const shardDigests = await verifyAndPromoteShardsOnDisk({
      variant,
      shards,
      grandTotalBytes,
      shardPartPath: (shard) => this.shardPartPath(variant, shard),
      shardWeightsPath: (shard) => this.shardWeightsPath(variant, shard),
      verifyFileSha256Fn: (fp, expected, vid, agg) =>
        this.verifyFileSha256(fp, expected, vid, agg),
    });

    const manifest = await this.writeVerifiedManifest(
      variant,
      shardDigests[0]?.sha256 ?? variant.sha256,
      shardDigests,
    );
    this.activeVerifyVariantId = null;
    this.variantErrors.delete(variant.id);
    this.emit("status-change", this.getStatus(variant.id));
    return manifest;
  }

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
    if (variant.shards && variant.shards.length > 0) {
      let grandTotal = 0;
      for (const shard of variant.shards) {
        const sPath = this.shardWeightsPath(variant, shard);
        try {
          const st = await fsp.stat(sPath);
          if (!st.isFile() || st.size <= 0) {
            throw new Error(`Model shard "${shard.fileName}" is missing or empty.`);
          }
          grandTotal += st.size;
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code;
          if (code === "ENOENT") {
            throw new Error(`Model shard "${shard.fileName}" is not downloaded yet.`);
          }
          throw err;
        }
      }

      this.activeVerifyVariantId = variant.id;
      this.variantErrors.delete(variant.id);
      this.emit("status-change", this.getStatus(variant.id));

      try {
        const shardDigests = await verifyExistingShardsOnDisk({
          variant,
          shards: variant.shards,
          grandTotalBytes: grandTotal,
          shardWeightsPath: (shard) => this.shardWeightsPath(variant, shard),
          verifyFileSha256Fn: (fp, expected, vid, agg) =>
            this.verifyFileSha256(fp, expected, vid, agg),
        });
        const manifest = await this.writeVerifiedManifest(
          variant,
          shardDigests[0]?.sha256 ?? variant.sha256,
          shardDigests,
        );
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
      const expectedArch = expectedArchitectureForVariant(variant);
      if (!variant.sha256 || expectedArch === "qwen4exp") {
        const headerErr = await validateGGUFHeader(
          wPath,
          isOverlayVariant(variant),
          expectedArch,
        );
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
   * version 3, and architecture metadata (`inkling2_loop` for `inkling-2-mini-custom`,
   * `qwen4exp` for `qwen4-35b-a3b-custom`).
   */
  async importCustomModel(
    sourcePath: string,
    customVariantId?: string,
  ): Promise<PsionicManifest> {
    if (this.isBusy()) {
      throw new Error("Cannot import a custom model while another download or verification is active.");
    }

    const targetCustom = await resolveCustomModelVariantTarget({
      sourcePath,
      customVariantId,
      catalog: this.catalog,
      fallbackQwen4Custom: QWEN4_35B_A3B_CUSTOM,
      fallbackInklingCustom: INKLING_2_MINI_CUSTOM,
      getVariantByIdFn: getVariantById,
    });

    const dir = this.variantDir(targetCustom);
    const pPath = this.partPath(targetCustom);
    const wPath = this.weightsPath(targetCustom);
    await fsp.mkdir(dir, { recursive: true });

    this.activeVerifyVariantId = targetCustom.id;
    this.variantErrors.delete(targetCustom.id);
    this.emit("status-change", this.getStatus(targetCustom.id));

    try {
      await fsp.copyFile(sourcePath, pPath);
      const verified = await this.verifyFileSha256(pPath, "", targetCustom.id);
      if (!verified.ok) {
        await fsp.rm(pPath, { force: true }).catch((err) => { recordNonFatalError("sidecars/store", err) });
        throw new Error(verified.error ?? "Custom model verification failed.");
      }
      await fsp.rename(pPath, wPath);
      const manifest = await this.writeVerifiedManifest(targetCustom, verified.sha256);
      this.activeVerifyVariantId = null;
      this.emit("status-change", this.getStatus(targetCustom.id));
      return manifest;
    } catch (err) {
      this.activeVerifyVariantId = null;
      const msg = err instanceof Error ? err.message : String(err);
      this.variantErrors.set(targetCustom.id, msg);
      this.emit("status-change", this.getStatus(targetCustom.id));
      throw err;
    }
  }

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

    const weightsPaths = this.allWeightsPaths(v);
    if (this.onBeforeUnlinkPaths) {
      await this.onBeforeUnlinkPaths(weightsPaths);
    }

    const repackCacheFiles = this.findQwen4RepackCacheFiles(v);
    for (const targetPath of [
      ...weightsPaths,
      ...this.allPartPaths(v),
      ...this.allPartPaths(v).map((p) => `${p}.state.json`),
      ...repackCacheFiles,
      this.manifestPath(v),
    ]) {
      await fsp.rm(targetPath, { force: true }).catch((err) => { recordNonFatalError("sidecars/store", err) });
    }
    await fsp.rmdir(this.variantDir(v)).catch((err) => { recordNonFatalError("sidecars/store", err) });

    this.pausedVariants.delete(v.id);
    this.variantErrors.delete(v.id);
    this.lastVerifyPct.delete(v.id);
    this.emit("status-change", this.getStatus(v.id));
  }
}
