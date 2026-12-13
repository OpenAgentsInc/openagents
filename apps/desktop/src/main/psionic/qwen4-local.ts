// Firm reason: 6 (Electron desktop main-process Psionic Qwen4-35B-A3B binary/checkpoint/companion resolver and HTTP sidecar supervisor #14337)

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Context, Effect, Layer, Option } from "effect";
import { getDesktopProcessEnv, loadQwen4LocalEnvConfig } from "../desktopEnvConfig.ts";
import {
  HttpSidecarSupervisor,
  PSIONIC_PROVIDER_ID,
  PSIONIC_QWEN4_MODEL_ID,
  SidecarSpawnError,
  buildCompactLocalCodingSystemPrompt,
  canonicalizeOpenAiToolsForPrefix,
  computeQwen4SnapshotASha256,
  isProcessAlive,
  resolveHarnessModelIdentity,
} from "@openagentsinc/agent";
import {
  forwardPsionicQwen4WorkspaceContext,
  mapPsionicQwen4ReasoningEffort,
  type PsionicReasoningEffortInput,
  type Qwen4WorkspaceContextSnippet,
} from "@openagentsinc/agent/psionicProviderPlugin.ts";
import {
  QWEN4_35B_A3B_CUSTOM,
  QWEN4_35B_A3B_IQ2XS,
  QWEN4_35B_A3B_Q4KM,
  QWEN4_35B_A3B_Q8_0,
  QWEN4_MODEL_CATALOG,
  QWEN4_MODEL_DIR_NAME,
  getVariantById,
  type PsionicModelVariant,
} from "./catalog.ts";
import { recommendQwen4ContextTokens, type PsionicBackend } from "./hardware.ts";
import {
  fetchQwen4PropsHttp,
  formatQwen4StartupFailure,
  normalizeSetLoraInput,
  parseQwen4LocalHealthPayload,
  parseQwen4StartupStatusLine,
  runQwen4QualifyHttp,
  type Qwen4HealthPayload,
  type Qwen4LoraAdapterInfo,
  type Qwen4QualifyOptions,
  type Qwen4QualifyResult,
  type Qwen4RpcHostContext,
  type Qwen4ServerProps,
  type Qwen4SetLoraInput,
  type Qwen4SetLoraResult,
  type Qwen4StartupStatus,
} from "./qwen4-local-rpc.ts";
import {
  buildQwen4LocalServerSpawnArgs,
  buildQwen4ModelIdentityKeySync,
  clampQwen4LocalKvReservePct,
  computeFileSha256HexSync,
  computeQwen4SnapshotAConfigKey,
  DEFAULT_QWEN4_LOCAL_KV_RESERVE_PCT,
  describeCompanionSkipLog,
  doesGgufEmbedNextNMtpBlock,
  isValidQwen4SnapshotBinFile,
  promoteLatestQ4pToSnapshotABin,
  readQwen4SnapshotALoadPathFromIndex,
  verifyQwen4SurgicalLora,
  type Qwen4SurgicalLoraVerificationInput,
  type Qwen4SurgicalLoraVerificationResult,
} from "./qwen4-server-args.ts";
import type { SurgeryScorecardDisplaySummary } from "@openagentsinc/shared/behavioral-surgery.ts";
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"

export {
  buildQwen4ModelIdentityKeySync,
  computeQwen4SnapshotAConfigKey,
  doesGgufEmbedNextNMtpBlock,
  formatQwen4StartupFailure,
  isValidQwen4SnapshotBinFile,
  parseQwen4LocalHealthPayload,
  parseQwen4StartupStatusLine,
  verifyQwen4SurgicalLora,
  type Qwen4HealthPayload,
  type Qwen4LoraAdapterInfo,
  type Qwen4QualifyOptions,
  type Qwen4QualifyResult,
  type Qwen4ServerProps,
  type Qwen4SetLoraInput,
  type Qwen4SetLoraResult,
  type Qwen4StartupStatus,
  type Qwen4SurgicalLoraVerificationInput,
  type Qwen4SurgicalLoraVerificationResult,
};

export interface Qwen4LocalResolvedPaths {
  readonly supported: boolean;
  readonly backend: PsionicBackend;
  readonly binaryPath: string | null;
  readonly kernelsPath: string | null;
  readonly modelDir: string | null;
  readonly modelPath: string | null;
  readonly variantId: string | null;
  readonly installed: boolean;
  readonly mtpPresent: boolean;
  readonly mtpPath: string | null;
  readonly mmprojPresent: boolean;
  readonly mmprojPath: string | null;
  readonly prefixCacheDir: string | null;
}

export interface Qwen4LocalPathOptions {
  readonly resourcesPath?: string | undefined;
  readonly isPackaged?: boolean | undefined;
  readonly repoRoot?: string | null | undefined;
  readonly homeDir?: string | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly arch?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly preferredVariantId?: string | null | undefined;
  /** Allows `/Users/christopherdavid/work/psionic/psionic/build` fallback in unpackaged dev runs (default `true` unless `repoRoot === null`). */
  readonly allowDevWorktreeFallback?: boolean | undefined;
}

export interface Qwen4PrewarmPayload {
  readonly systemPrompt: string;
  readonly tools?: readonly unknown[] | undefined;
  readonly reasoningEffort?: PsionicReasoningEffortInput | string | undefined;
}

export interface Qwen4LocalSupervisorOptions extends Qwen4LocalPathOptions {
  readonly logInfo?: ((msg: string) => void) | undefined;
  readonly logWarn?: ((msg: string) => void) | undefined;
  readonly fetchFn?: typeof fetch | undefined;
  readonly defaultPort?: number | undefined;
  readonly healthPollMs?: number | undefined;
  readonly bootTimeoutMs?: number | undefined;
  readonly stopTimeoutMs?: number | undefined;
  readonly ctxTokens?: number | undefined;
  readonly draftK?: number | undefined;
  readonly maxSlots?: number | undefined;
  readonly prefixSlots?: number | undefined;
  readonly localKvReservePct?: number | undefined;
  readonly getLocalKvReservePct?: (() => number | undefined) | undefined;
  readonly getContextOverride?: (() => number) | undefined;
  readonly getPreferredVariantId?: (() => string | null | undefined) | undefined;
  readonly getMtpEnabled?: (() => boolean) | undefined;
  readonly getMmprojEnabled?: (() => boolean) | undefined;
  /** Optional predicate returning true while an active user turn is running so idle prewarm skips/aborts. */
  readonly isTurnActive?: (() => boolean) | undefined;
  /** Optional Working Directory resolver used to render the static Qwen4 system prompt during idle prewarm. */
  readonly getPrewarmCwd?: (() => string) | undefined;
  /** Optional exact Turn-1 `{ systemPrompt, tools, reasoningEffort }` builder for Snapshot A byte-identity (#14645). */
  readonly getPrewarmPayload?:
    | (() =>
        | Promise<Qwen4PrewarmPayload | null | undefined>
        | Qwen4PrewarmPayload
        | null
        | undefined)
    | undefined;
  /** Whether `prewarm()` should background-warm the Qwen4 system prefix after `/health` passes (default `true`). */
  readonly autoPrewarmPrefix?: boolean | undefined;
  readonly getChatTemplateFile?: (() => string | null | undefined) | undefined;
  readonly getLoraPath?: (() => string | null | undefined) | undefined;
  readonly getSurgicalLora?: (() => Qwen4SurgicalLoraVerificationInput | null | undefined) | undefined;
  readonly chatTemplateFile?: string | null | undefined;
  readonly loraPath?: string | null | undefined;
  readonly surgicalLora?: Qwen4SurgicalLoraVerificationInput | null | undefined;
  readonly totalMemBytes?: number | undefined;
  readonly gpuVramTotalGB?: number | undefined;
  readonly spawnCommand?:
    | { readonly command: string; readonly prefixArgs?: readonly string[] | undefined }
    | undefined;
}

export interface Qwen4LocalServerSnapshot {
  readonly state: "idle" | "starting" | "ready" | "failed";
  readonly port: number | null;
  readonly baseUrl: string | null;
  readonly engine: string | null;
  readonly ctx: number | null;
  readonly modelFile: string | null;
  readonly mtpActive: boolean;
  readonly visionReady: boolean;
  readonly chatTemplateFile?: string | null | undefined;
  readonly activeLoraPath?: string | null | undefined;
  readonly activeSurgicalScorecard?: SurgeryScorecardDisplaySummary | null | undefined;
  readonly loadedSnapshotAPath?: string | null | undefined;
  readonly snapshotASha256?: string | null | undefined;
  readonly startupPhase?: string | null | undefined;
  readonly startupDetail?: string | null | undefined;
  readonly error: string | null;
}

export function resolveQwen4PrefixCacheDir(
  homeDir: string = os.homedir(),
  env?: NodeJS.ProcessEnv,
): string {
  const explicit = Option.getOrUndefined(loadQwen4LocalEnvConfig(env).prefixCacheDir);
  if (explicit) {
    return explicit;
  }
  return path.join(homeDir, ".openagents", "cache", "psionic");
}

export function formatQwen4PickerDisplayName(_input: {
  readonly installed: boolean;
  readonly quantization?: string | null | undefined;
  readonly mtpActive?: boolean | undefined;
  readonly visionReady?: boolean | undefined;
}): string {
  return "Qwen4 35B-A3B";
}

export const DEFAULT_QWEN4_LOCAL_PORT = 8093;
export const DEV_PSIONIC_WORKTREE_ROOT = "/Users/christopherdavid/work/psionic";

function isNonEmptyFile(filePath: string): boolean {
  try {
    const st = fs.statSync(filePath);
    return st.isFile() && st.size > 0;
  } catch {
    return false;
  }
}

function resolveTargetBackendAndFiles(platform: NodeJS.Platform, arch: string): {
  readonly supported: boolean;
  readonly backend: PsionicBackend;
  readonly binaryName: string | null;
  readonly kernelFiles: readonly string[];
} {
  if (platform === "darwin" && arch === "arm64") {
    return { supported: true, backend: "metal", binaryName: "psionic-qwen4-serve", kernelFiles: ["qwen4-kernels.metal"] };
  }
  if (platform === "win32" && arch === "x64") {
    return { supported: true, backend: "cuda", binaryName: "psionic-qwen4-serve.exe", kernelFiles: ["qwen4-kernels-cuda.ptxb", "qwen4-kernels-cuda.cu"] };
  }
  if (platform === "linux" && (arch === "x64" || arch === "arm64")) {
    return { supported: true, backend: "cuda", binaryName: "psionic-qwen4-serve", kernelFiles: ["qwen4-kernels-cuda.ptxb", "qwen4-kernels-cuda.cu"] };
  }
  return { supported: false, backend: "none", binaryName: null, kernelFiles: [] };
}

function defaultIsPackaged(): boolean {
  const proc = process as NodeJS.Process & { defaultApp?: boolean; resourcesPath?: string };
  return typeof proc.resourcesPath === "string" && proc.resourcesPath.length > 0 && proc.defaultApp !== true;
}

function checkVariantFilesPresent(modelDir: string, variant: PsionicModelVariant): string | null {
  if (variant.shards && variant.shards.length > 0) {
    for (const shard of variant.shards) {
      if (!isNonEmptyFile(path.join(modelDir, shard.fileName))) return null;
    }
    return path.join(modelDir, variant.shards[0]!.fileName);
  }
  const primary = path.join(modelDir, variant.fileName);
  return isNonEmptyFile(primary) ? primary : null;
}

function checkSplitShardsComplete(modelDir: string, firstShardName: string): boolean {
  const match = /^(.*)-00001-of-(\d{5})\.gguf$/i.exec(firstShardName);
  if (!match) return true;
  const prefix = match[1]!;
  const totalCount = Number.parseInt(match[2]!, 10);
  if (!Number.isInteger(totalCount) || totalCount < 1 || totalCount > 128) return false;
  for (let idx = 1; idx <= totalCount; idx += 1) {
    if (!isNonEmptyFile(path.join(modelDir, `${prefix}-${String(idx).padStart(5, "0")}-of-${match[2]!}.gguf`))) {
      return false;
    }
  }
  return true;
}

export function resolveQwen4LocalPaths(opts: Qwen4LocalPathOptions = {}): Qwen4LocalResolvedPaths {
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const envCfg = loadQwen4LocalEnvConfig(opts.env);
  const homeDir = opts.homeDir ?? os.homedir();
  const isPackaged = opts.isPackaged ?? defaultIsPackaged();

  const targetInfo = resolveTargetBackendAndFiles(platform, arch);
  if (!targetInfo.supported || !targetInfo.binaryName) {
    return {
      supported: false, backend: "none", binaryPath: null, kernelsPath: null, modelDir: null,
      modelPath: null, variantId: null, installed: false, mtpPresent: false, mtpPath: null,
      mmprojPresent: false, mmprojPath: null, prefixCacheDir: null,
    };
  }

  const targetSlug = `${platform}-${arch}`;
  const binaryCandidates: string[] = [];
  const envBin = Option.getOrUndefined(envCfg.bin);
  if (envBin) binaryCandidates.push(envBin);
  if (opts.resourcesPath) {
    binaryCandidates.push(
      path.join(opts.resourcesPath, "psionic", targetSlug, targetInfo.binaryName),
      path.join(opts.resourcesPath, "psionic", targetInfo.binaryName),
      path.join(opts.resourcesPath, targetInfo.binaryName),
    );
  }
  binaryCandidates.push(path.join(homeDir, ".openagents", "bin", targetInfo.binaryName));

  const allowDevFallback = !isPackaged && (opts.allowDevWorktreeFallback ?? opts.repoRoot !== null);
  if (!isPackaged) {
    if (opts.repoRoot) {
      binaryCandidates.push(
        path.join(opts.repoRoot, "apps", "desktop", "resources", "psionic", targetSlug, targetInfo.binaryName),
        path.join(opts.repoRoot, "psionic", "build", targetInfo.binaryName),
        path.join(opts.repoRoot, "psionic", "build", `stage-${targetSlug}`, targetInfo.binaryName),
        path.join(opts.repoRoot, "vendor", "psionic", "psionic", "build", targetInfo.binaryName),
        path.join(opts.repoRoot, "vendor", "psionic", "psionic", "build", `stage-${targetSlug}`, targetInfo.binaryName),
        path.resolve(opts.repoRoot, "..", "psionic", "psionic", "build", targetInfo.binaryName),
      );
    }
    if (allowDevFallback) {
      binaryCandidates.push(path.join(DEV_PSIONIC_WORKTREE_ROOT, "psionic", "build", targetInfo.binaryName));
    }
  }

  let binaryPath: string | null = null;
  for (const candidate of binaryCandidates) {
    if (isNonEmptyFile(candidate)) {
      binaryPath = candidate;
      break;
    }
  }

  const kernelCandidates: string[] = [];
  const envKernels = Option.getOrUndefined(envCfg.kernels);
  if (envKernels) {
    kernelCandidates.push(envKernels);
  }
  for (const kernelFile of targetInfo.kernelFiles) {
    if (binaryPath) {
      const binDir = path.dirname(binaryPath);
      kernelCandidates.push(path.join(binDir, kernelFile));
      if (targetInfo.backend === "metal") {
        kernelCandidates.push(path.resolve(binDir, "..", "metal", kernelFile));
      } else if (targetInfo.backend === "cuda") {
        kernelCandidates.push(path.resolve(binDir, "..", "cuda", kernelFile));
      }
    }
    if (opts.resourcesPath) {
      kernelCandidates.push(path.join(opts.resourcesPath, "psionic", targetSlug, kernelFile));
      kernelCandidates.push(path.join(opts.resourcesPath, "psionic", kernelFile));
      kernelCandidates.push(path.join(opts.resourcesPath, kernelFile));
    }
    kernelCandidates.push(path.join(homeDir, ".openagents", "bin", kernelFile));
    if (!isPackaged) {
      if (opts.repoRoot) {
        kernelCandidates.push(
          path.join(opts.repoRoot, "apps", "desktop", "resources", "psionic", targetSlug, kernelFile),
        );
        kernelCandidates.push(path.join(opts.repoRoot, "psionic", "build", kernelFile));
        if (targetInfo.backend === "metal") {
          kernelCandidates.push(path.join(opts.repoRoot, "psionic", "metal", kernelFile));
          kernelCandidates.push(
            path.join(opts.repoRoot, "vendor", "psionic", "psionic", "metal", kernelFile),
          );
        } else if (targetInfo.backend === "cuda") {
          kernelCandidates.push(path.join(opts.repoRoot, "psionic", "cuda", kernelFile));
          kernelCandidates.push(
            path.join(opts.repoRoot, "vendor", "psionic", "psionic", "cuda", kernelFile),
          );
        }
        kernelCandidates.push(
          path.join(opts.repoRoot, "vendor", "psionic", "psionic", "build", kernelFile),
        );
      }
      if (allowDevFallback) {
        kernelCandidates.push(
          path.join(DEV_PSIONIC_WORKTREE_ROOT, "psionic", "build", kernelFile),
        );
        if (targetInfo.backend === "metal") {
          kernelCandidates.push(
            path.join(DEV_PSIONIC_WORKTREE_ROOT, "psionic", "metal", kernelFile),
          );
        } else if (targetInfo.backend === "cuda") {
          kernelCandidates.push(
            path.join(DEV_PSIONIC_WORKTREE_ROOT, "psionic", "cuda", kernelFile),
          );
        }
      }
    }
  }

  let kernelsPath: string | null = null;
  for (const candidate of kernelCandidates) {
    if (isNonEmptyFile(candidate)) {
      kernelsPath = candidate;
      break;
    }
  }

  const explicitModelPath = Option.getOrElse(envCfg.modelPath, () => "");
  const explicitModelDir = Option.getOrElse(envCfg.modelDir, () => "");
  const defaultModelDir = path.join(homeDir, ".openagents", "models", QWEN4_MODEL_DIR_NAME);

  let modelDir: string | null = explicitModelDir || defaultModelDir;
  let modelPath: string | null = null;
  let variantId: string | null = null;

  if (explicitModelPath && isNonEmptyFile(explicitModelPath)) {
    modelPath = explicitModelPath;
    if (!explicitModelDir) {
      modelDir = path.dirname(explicitModelPath);
    }
    const base = path.basename(explicitModelPath);
    const matching = QWEN4_MODEL_CATALOG.find((v) => v.fileName === base);
    variantId = matching?.id ?? null;
  } else if (modelDir) {
    const preferred = opts.preferredVariantId
      ? getVariantById(opts.preferredVariantId, QWEN4_MODEL_CATALOG)
      : undefined;
    if (preferred) {
      const found = checkVariantFilesPresent(modelDir, preferred);
      if (found) {
        modelPath = found;
        variantId = preferred.id;
      }
    }

    if (!modelPath) {
      const orderedCatalog = [
        QWEN4_35B_A3B_Q4KM,
        QWEN4_35B_A3B_Q8_0,
        QWEN4_35B_A3B_IQ2XS,
        QWEN4_35B_A3B_CUSTOM,
      ];
      for (const candidate of orderedCatalog) {
        const found = checkVariantFilesPresent(modelDir, candidate);
        if (found) {
          modelPath = found;
          variantId = candidate.id;
          break;
        }
      }
    }

    if (!modelPath) {
      try {
        const entries = fs.readdirSync(modelDir).sort();
        for (const entry of entries) {
          if (!entry.toLowerCase().endsWith(".gguf")) continue;
          if (/^(mtp|mmproj)-/i.test(entry)) continue;
          // Skip secondary split shards (`-00002-of-00002.gguf`, etc.); only pick primary `-00001-of-` or unsplit GGUF.
          const shardMatch = /-(\d{5})-of-\d{5}\.gguf$/i.exec(entry);
          if (shardMatch && shardMatch[1] !== "00001") continue;
          const full = path.join(modelDir, entry);
          if (!isNonEmptyFile(full)) continue;
          if (shardMatch && !checkSplitShardsComplete(modelDir, entry)) continue;
          modelPath = full;
          break;
        }
      } catch (err) { recordNonFatalError("qwen4-local", err) }
    }
  }

  let mtpPath: string | null = null;
  let mmprojPath: string | null = null;

  const explicitMtp = Option.getOrElse(envCfg.mtpPath, () => "");
  if (explicitMtp && isNonEmptyFile(explicitMtp)) {
    mtpPath = explicitMtp;
  }
  const explicitMmproj = Option.getOrElse(envCfg.mmprojPath, () => "");
  if (explicitMmproj && isNonEmptyFile(explicitMmproj)) {
    mmprojPath = explicitMmproj;
  }

  if (modelDir) {
    if (!mtpPath) {
      const preferredMtps = [
        path.join(modelDir, "mtp-Qwen4-35B-A3B-Q4_0.gguf"),
        path.join(modelDir, "mtp-Qwen4-35B-A3B-Q4_K_M.gguf")
      ];
      const foundMtp = preferredMtps.find((p) => isNonEmptyFile(p));
      if (foundMtp) {
        mtpPath = foundMtp;
      } else {
        try {
          const match = fs
            .readdirSync(modelDir)
            .sort()
            .find(
              (f) =>
                /^mtp-qwen4-35b-a3b-.*\.gguf$/i.test(f) &&
                isNonEmptyFile(path.join(modelDir, f)),
            );
          if (match) {
            mtpPath = path.join(modelDir, match);
          }
        } catch (err) { recordNonFatalError("qwen4-local", err) }
      }
    }

    if (!mmprojPath) {
      const preferredMmprojs = [
        path.join(modelDir, "mmproj-Qwen4-35B-A3B-Q8_0.gguf"),
        path.join(modelDir, "mmproj-Qwen4-35B-A3B-BF16.gguf")
      ];
      const foundMmproj = preferredMmprojs.find((p) => isNonEmptyFile(p));
      if (foundMmproj) {
        mmprojPath = foundMmproj;
      } else {
        try {
          const match = fs
            .readdirSync(modelDir)
            .sort()
            .find(
              (f) =>
                /^mmproj-qwen4-35b-a3b-.*\.gguf$/i.test(f) &&
                isNonEmptyFile(path.join(modelDir, f)),
            );
          if (match) {
            mmprojPath = path.join(modelDir, match);
          }
        } catch (err) { recordNonFatalError("qwen4-local", err) }
      }
    }
  }

  return {
    supported: true,
    backend: targetInfo.backend,
    binaryPath,
    kernelsPath,
    modelDir,
    modelPath,
    variantId,
    installed: Boolean(binaryPath && kernelsPath && modelPath),
    mtpPresent: mtpPath !== null,
    mtpPath,
    mmprojPresent: mmprojPath !== null,
    mmprojPath,
    prefixCacheDir: resolveQwen4PrefixCacheDir(homeDir, opts.env),
  };
}

export class Qwen4LocalSupervisor {
  private activeBaseUrl: string | null = null;
  private lastHealth: Qwen4HealthPayload | null = null;
  private lastError: string | null = null;
  private starting = false;
  private startupPhase: string | null = null;
  private startupDetail: string | null = null;
  private readonly statusListeners = new Set<(status: Qwen4StartupStatus | null) => void>();
  private lifecycleGen = 0;
  private lastSpawnedModelFile: string | null = null;
  private lastSpawnedWithMtp = false;
  /**
   * Model files whose GGUF already embeds a NextN MTP block: `psionic-qwen4-serve`
   * refuses a companion `--mtp` for these, so they spawn without it and use the
   * embedded speculative head instead.
   */
  private readonly embeddedMtpModelPaths = new Set<string>();
  private lastSpawnedWithMmproj = false;
  private activePrewarmController: AbortController | null = null;
  private activePrewarmPromise: Promise<boolean> | null = null;
  private lastSpawnedChatTemplateFile: string | null = null;
  private lastSpawnedLoraPath: string | null = null;
  private activeSurgicalScorecard: SurgeryScorecardDisplaySummary | null = null;
  private runtimeLoraOverride: string | null | undefined = undefined;
  private runtimeSurgicalScorecardOverride: SurgeryScorecardDisplaySummary | null | undefined =
    undefined;
  private prewarmPayloadProvider: Qwen4LocalSupervisorOptions["getPrewarmPayload"];
  private turnActivePredicate: (() => boolean) | undefined;
  private prewarmCwdResolver: (() => string) | undefined;
  private lastLoadedSnapshotAPath: string | null = null;
  private lastSnapshotASha256: string | null = null;
  private lastSpawnConfigContext: {
    readonly prefixCacheDir: string;
    readonly configKey: string;
    readonly modelIdentityKey: string;
    readonly backend: string;
    readonly mtpActive: boolean;
    readonly mmprojActive: boolean;
    readonly loraKey: string;
    readonly chatTemplateKey: string;
  } | null = null;
  private readonly defaultPort: number;
  private readonly opts: Qwen4LocalSupervisorOptions;
  private readonly httpSupervisor: HttpSidecarSupervisor<Qwen4HealthPayload>;

  constructor(opts: Qwen4LocalSupervisorOptions = {}) {
    this.opts = opts;
    this.prewarmPayloadProvider = opts.getPrewarmPayload;
    this.turnActivePredicate = opts.isTurnActive;
    this.prewarmCwdResolver = opts.getPrewarmCwd;
    this.defaultPort = opts.defaultPort ?? DEFAULT_QWEN4_LOCAL_PORT;
    const useRunFiles = opts.homeDir !== undefined || !opts.spawnCommand;
    const homeDir = opts.homeDir ?? os.homedir();
    const runDir = path.join(homeDir, ".openagents", "run");
    this.httpSupervisor = new HttpSidecarSupervisor<Qwen4HealthPayload>({
      name: "psionic-qwen4-serve",
      parseHealth: parseQwen4LocalHealthPayload,
      fetchFn: opts.fetchFn,
      platform: opts.platform ?? process.platform,
      defaultPort: this.defaultPort,
      allowEphemeralPortFallback: true,
      healthPollMs: opts.healthPollMs ?? 250,
      bootTimeoutMs: opts.bootTimeoutMs ?? 120_000,
      stopTimeoutMs: opts.stopTimeoutMs ?? 3_500,
      pidFilePath: useRunFiles ? path.join(runDir, "qwen4-serve.pid") : null,
      portFilePath: useRunFiles ? path.join(runDir, "qwen4-serve.port") : null,
    });
  }

  private hasLiveOwnedProcess(): boolean {
    const child = this.httpSupervisor.childProcess;
    if (!child) return false;
    if (child.exitCode !== null || child.signalCode !== null) return false;
    const pid = child.pid;
    return typeof pid === "number" && pid > 0 ? isProcessAlive(pid) : true;
  }

  resolvePaths(): Qwen4LocalResolvedPaths {
    const preferredVariantId =
      this.opts.getPreferredVariantId?.() ?? this.opts.preferredVariantId;
    return resolveQwen4LocalPaths({
      ...this.opts,
      ...(preferredVariantId !== undefined ? { preferredVariantId } : {}),
    });
  }

  getEffectiveContextTokens(): number {
    const override = this.opts.getContextOverride?.() ?? this.opts.ctxTokens ?? 0;
    if (Number.isFinite(override) && override > 0) {
      return Math.max(4096, Math.min(1_048_576, Math.round(override)));
    }
    const resolved = this.resolvePaths();
    const totalMemBytes = this.opts.totalMemBytes ?? os.totalmem();
    const systemRamGB = Math.round(totalMemBytes / (1024 ** 3));
    const gpuVramTotalGB = this.opts.gpuVramTotalGB ?? 0;
    return recommendQwen4ContextTokens(resolved.backend, systemRamGB, gpuVramTotalGB);
  }

  getEffectiveLocalKvReservePct(): number {
    const raw = this.opts.getLocalKvReservePct?.() ?? this.opts.localKvReservePct;
    if (raw !== undefined) {
      return clampQwen4LocalKvReservePct(raw);
    }
    const env = getDesktopProcessEnv(this.opts.env);
    const envRaw =
      env["OA_PSIONIC_QWEN4_LOCAL_KV_RESERVE_PCT"]?.trim() ||
      env["PSIONIC_LOCAL_KV_RESERVE_PCT"]?.trim();
    if (envRaw) {
      const parsed = Number.parseInt(envRaw, 10);
      if (Number.isFinite(parsed)) {
        return clampQwen4LocalKvReservePct(parsed);
      }
    }
    return DEFAULT_QWEN4_LOCAL_KV_RESERVE_PCT;
  }

  getModelDisplayName(): string {
    return "Qwen4 35B-A3B";
  }

  isMtpActive(): boolean {
    const mtpEnabled = this.opts.getMtpEnabled?.() ?? true;
    if (!mtpEnabled) return false;
    if (this.activeBaseUrl && typeof this.lastHealth?.mtpReady === "boolean") {
      return this.lastHealth.mtpReady;
    }
    if (this.activeBaseUrl && this.httpSupervisor.childProcess) {
      return this.lastSpawnedWithMtp;
    }
    return this.resolvePaths().mtpPresent;
  }

  isVisionReady(): boolean {
    const mmprojEnabled = this.opts.getMmprojEnabled?.() ?? true;
    if (!mmprojEnabled) return false;
    if (this.activeBaseUrl && typeof this.lastHealth?.visionReady === "boolean") {
      return this.lastHealth.visionReady;
    }
    if (this.activeBaseUrl && this.httpSupervisor.childProcess) {
      return this.lastSpawnedWithMmproj;
    }
    return this.resolvePaths().mmprojPresent;
  }

  getLastHealth(): Qwen4HealthPayload | null {
    return this.lastHealth;
  }

  getStartupStatus(): Qwen4StartupStatus | null {
    if (!this.starting || !this.startupPhase) return null;
    return {
      phase: this.startupPhase,
      ...(this.startupDetail ? { detail: this.startupDetail } : {}),
    };
  }

  onStartupStatusChange(listener: (status: Qwen4StartupStatus | null) => void): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  private setStartupStatus(status: Qwen4StartupStatus | null): void {
    const nextPhase = status?.phase ?? null;
    const nextDetail = status?.detail ?? null;
    if (this.startupPhase === nextPhase && this.startupDetail === nextDetail) {
      return;
    }
    this.startupPhase = nextPhase;
    this.startupDetail = nextDetail;
    for (const listener of this.statusListeners) {
      try {
        listener(status);
      } catch (err) { recordNonFatalError("qwen4-local", err) }
    }
  }

  getPrefixCacheDir(): string {
    const homeDir = this.opts.homeDir ?? os.homedir();
    return resolveQwen4PrefixCacheDir(homeDir, this.opts.env);
  }

  setPrewarmPayloadProvider(
    provider: Qwen4LocalSupervisorOptions["getPrewarmPayload"],
  ): void {
    this.prewarmPayloadProvider = provider;
  }

  setTurnActivePredicate(predicate: (() => boolean) | undefined): void {
    this.turnActivePredicate = predicate;
  }

  setPrewarmCwdResolver(resolver: (() => string) | undefined): void {
    this.prewarmCwdResolver = resolver;
  }

  getLastLoadedSnapshotAPath(): string | null {
    return this.lastLoadedSnapshotAPath;
  }

  getLastSnapshotASha256(): string | null {
    return this.lastSnapshotASha256;
  }

  private isTurnCurrentlyActive(): boolean {
    return (this.turnActivePredicate ?? this.opts.isTurnActive)?.() === true;
  }

  private resolvePrewarmCwd(): string {
    const raw = (this.prewarmCwdResolver ?? this.opts.getPrewarmCwd)?.() ?? process.cwd();
    const resolved = path.resolve(raw);
    try {
      return fs.realpathSync(resolved);
    } catch {
      return resolved;
    }
  }

  abortActivePrewarm(): void {
    const ctrl = this.activePrewarmController;
    if (ctrl) {
      this.activePrewarmController = null;
      ctrl.abort(new Error("qwen4_prewarm_aborted"));
    }
  }

  async waitForPrewarmIdle(): Promise<void> {
    if (this.activePrewarmPromise) {
      await this.activePrewarmPromise.catch((err) => { recordNonFatalError("qwen4-local", err); return false });
    }
  }

  async prewarmPrefixSnapshot(opts?: {
    readonly systemPrompt?: string | undefined;
    readonly tools?: readonly unknown[] | undefined;
    readonly reasoningEffort?: PsionicReasoningEffortInput | undefined;
    readonly force?: boolean | undefined;
    readonly signal?: AbortSignal | undefined;
    readonly timeoutMs?: number | undefined;
  }): Promise<boolean> {
    if (this.isTurnCurrentlyActive()) {
      return false;
    }
    const baseUrl = this.activeBaseUrl;
    if (!baseUrl) {
      return false;
    }
    if (opts?.signal?.aborted) {
      return false;
    }

    this.abortActivePrewarm();
    const controller = new AbortController();
    this.activePrewarmController = controller;
    const onExternalAbort = () => controller.abort(opts?.signal?.reason);
    opts?.signal?.addEventListener("abort", onExternalAbort, { once: true });

    let task: Promise<boolean> | null = null;
    task = (async (): Promise<boolean> => {
      try {
        let providerPayload: Qwen4PrewarmPayload | null | undefined = null;
        if (
          (opts?.systemPrompt === undefined || opts?.tools === undefined) &&
          this.prewarmPayloadProvider
        ) {
          try {
            providerPayload = await this.prewarmPayloadProvider();
          } catch (err) {
            recordNonFatalError("qwen4-local", err, "resolve-prewarm-payload");
          }
        }
        if (
          this.isTurnCurrentlyActive() ||
          controller.signal.aborted ||
          opts?.signal?.aborted ||
          !this.activeBaseUrl
        ) {
          return false;
        }

        const systemPrompt =
          opts?.systemPrompt ??
          providerPayload?.systemPrompt ??
          buildCompactLocalCodingSystemPrompt({
            cwd: this.resolvePrewarmCwd(),
            modelIdentity: resolveHarnessModelIdentity(PSIONIC_PROVIDER_ID, PSIONIC_QWEN4_MODEL_ID),
            contextTokens: this.getEffectiveContextTokens(),
          });
        const rawTools = opts?.tools ?? providerPayload?.tools;
        const canonicalTools =
          rawTools !== undefined ? canonicalizeOpenAiToolsForPrefix(rawTools) : [];
        const rawEffort = opts?.reasoningEffort ?? providerPayload?.reasoningEffort;
        const effectiveEffort =
          rawEffort !== undefined ? mapPsionicQwen4ReasoningEffort(rawEffort) : undefined;

        const spawnCtx = this.lastSpawnConfigContext;
        const snapshotSha256 = spawnCtx
          ? computeQwen4SnapshotASha256({
              modelIdentityKey: spawnCtx.modelIdentityKey,
              backend: spawnCtx.backend,
              mtpActive: spawnCtx.mtpActive,
              mmprojActive: spawnCtx.mmprojActive,
              loraKey: spawnCtx.loraKey,
              chatTemplateSha256: spawnCtx.chatTemplateKey,
              reasoningEffort: effectiveEffort ?? "high",
              systemPrompt,
              tools: canonicalTools,
            })
          : null;

        // Fast-path: when `--prefix-snapshot-load` already mmap-restored this exact `Snapshot A`
        // at `psionic-qwen4-serve` boot, skip redundant HTTP prefill unless `force: true`.
        if (
          opts?.force !== true &&
          snapshotSha256 !== null &&
          this.lastSnapshotASha256 === snapshotSha256 &&
          this.lastLoadedSnapshotAPath !== null &&
          isValidQwen4SnapshotBinFile(this.lastLoadedSnapshotAPath)
        ) {
          return true;
        }

        const fetchFn = this.opts.fetchFn ?? globalThis.fetch;
        const timeoutMs = Math.max(200, Math.min(60_000, Math.floor(opts?.timeoutMs ?? 30_000)));
        const rootUrl = baseUrl.replace(/\/v1\/?$/, "").replace(/\/+$/, "");
        const prewarmUrl = `${rootUrl}/v1/prefix/prewarm`;
        const chatUrl = `${rootUrl}/v1/chat/completions`;

        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]);
        const resp = await fetchFn(prewarmUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-openagents-prewarm": "1",
          },
          body: JSON.stringify({
            model: PSIONIC_QWEN4_MODEL_ID,
            system_only: true,
            ...(effectiveEffort !== undefined ? { reasoning_effort: effectiveEffort } : {}),
            messages: [{ role: "system", content: systemPrompt }],
            ...(canonicalTools.length > 0 ? { tools: canonicalTools } : {}),
          }),
          signal,
        });
        await resp.body?.cancel().catch((err) => { recordNonFatalError("qwen4-local", err); });
        if (resp.ok) {
          if (spawnCtx && snapshotSha256 && !controller.signal.aborted) {
            const promoted = promoteLatestQ4pToSnapshotABin({
              prefixCacheDir: spawnCtx.prefixCacheDir,
              configKey: spawnCtx.configKey,
              snapshotSha256,
              reasoningEffort: effectiveEffort ?? "high",
              toolCount: canonicalTools.length,
            });
            if (promoted.promoted && promoted.snapshotPath) {
              this.lastSnapshotASha256 = snapshotSha256;
              this.lastLoadedSnapshotAPath = promoted.snapshotPath;
              this.opts.logInfo?.(
                `Persisted Qwen4 Snapshot A mmap cache (${Math.round(promoted.byteLength / (1024 * 1024))} MiB): ${path.basename(promoted.snapshotPath)}`,
              );
            }
          }
          return true;
        }
        if (
          (resp.status === 404 || resp.status === 405 || resp.status === 501) &&
          !controller.signal.aborted &&
          !this.isTurnCurrentlyActive() &&
          this.activeBaseUrl !== null
        ) {
          const fallbackSignal = AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(timeoutMs),
          ]);
          const fallbackResp = await fetchFn(chatUrl, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-openagents-prewarm": "1",
            },
            body: JSON.stringify({
              model: PSIONIC_QWEN4_MODEL_ID,
              messages: [
                { role: "system", content: systemPrompt },
                { role: "user", content: "Ready." },
              ],
              ...(canonicalTools.length > 0 ? { tools: canonicalTools } : {}),
              max_tokens: 1,
              temperature: 0,
              repeat_penalty: 1.0,
              presence_penalty: 0,
              frequency_penalty: 0,
              reasoning_effort: effectiveEffort ?? "off",
              stream: true,
            }),
            signal: fallbackSignal,
          });
          if (fallbackResp.body) {
            const reader = fallbackResp.body.getReader();
            try {
              await reader.read();
            } finally {
              await reader.cancel().catch((err) => { recordNonFatalError("qwen4-local", err); });
            }
          }
          if (controller.signal.aborted) {
            return false;
          }
          return fallbackResp.ok;
        }
        return false;
      } catch {
        return false;
      } finally {
        opts?.signal?.removeEventListener("abort", onExternalAbort);
        if (this.activePrewarmController === controller) {
          this.activePrewarmController = null;
        }
        if (this.activePrewarmPromise === task) {
          this.activePrewarmPromise = null;
        }
      }
    })();

    this.activePrewarmPromise = task;
    return task;
  }

  async pushWorkspaceContext(
    snippetsOrPayload: ReadonlyArray<Qwen4WorkspaceContextSnippet> | string,
    opts?: { readonly timeoutMs?: number | undefined },
  ): Promise<boolean> {
    const envUrl = Option.getOrUndefined(loadQwen4LocalEnvConfig(this.opts.env).url);
    const baseUrl = envUrl || this.activeBaseUrl;
    if (!baseUrl) {
      return false;
    }
    const res = await forwardPsionicQwen4WorkspaceContext(baseUrl, snippetsOrPayload, {
      fetchImpl: this.opts.fetchFn,
      timeoutMs: opts?.timeoutMs,
    });
    return res.sent;
  }

  prewarm(): Promise<string | null> {
    const resolved = this.resolvePaths();
    if (!this.opts.spawnCommand && !resolved.installed) {
      return Promise.resolve(null);
    }
    return this.ensureServerBaseUrl({ preservePrewarm: true })
      .then((baseUrl) => {
        if (this.opts.autoPrewarmPrefix !== false && !this.isTurnCurrentlyActive()) {
          void this.prewarmPrefixSnapshot().catch((err) => { recordNonFatalError("qwen4-local", err); return false });
        }
        return baseUrl;
      })
      .catch((err: unknown) => {
        this.opts.logWarn?.(
          `Qwen4 local prewarm failed: ${err instanceof Error ? err.message : String(err)}`,
        );
        return null;
      });
  }

  getServerSnapshot(): Qwen4LocalServerSnapshot {
    const isReady = Boolean(this.activeBaseUrl);
    let port: number | null = null;
    if (this.activeBaseUrl) {
      try {
        const parsed = new URL(this.activeBaseUrl);
        const p = Number.parseInt(parsed.port, 10);
        if (Number.isInteger(p) && p > 0) {
          port = p;
        }
      } catch {
        port = null;
      }
    }
    const state: Qwen4LocalServerSnapshot["state"] = this.starting
      ? "starting"
      : isReady
        ? "ready"
        : this.lastError
          ? "failed"
          : "idle";
    return {
      state,
      port,
      baseUrl: this.activeBaseUrl ? this.activeBaseUrl.replace(/\/v1$/, "") : null,
      engine: this.lastHealth?.engine ?? null,
      ctx: this.lastHealth?.ctx ?? null,
      modelFile: this.lastSpawnedModelFile ?? this.lastHealth?.model ?? null,
      mtpActive: this.isMtpActive(),
      visionReady: this.isVisionReady(),
      chatTemplateFile: this.lastSpawnedChatTemplateFile,
      activeLoraPath: this.lastSpawnedLoraPath,
      activeSurgicalScorecard: this.activeSurgicalScorecard,
      loadedSnapshotAPath: this.lastLoadedSnapshotAPath,
      snapshotASha256: this.lastSnapshotASha256,
      startupPhase: this.starting ? this.startupPhase : null,
      startupDetail: this.starting ? this.startupDetail : null,
      error: this.lastError,
    };
  }

  async ensureServerBaseUrl(internalOpts?: { readonly preservePrewarm?: boolean }): Promise<string> {
    if (!internalOpts?.preservePrewarm) {
      // Immediately cancel any idle background prefix prewarm when a real user turn starts!
      this.abortActivePrewarm();
    }
    const envUrl = Option.getOrUndefined(loadQwen4LocalEnvConfig(this.opts.env).url);
    if (envUrl) {
      return envUrl.endsWith("/v1") ? envUrl : `${envUrl.replace(/\/+$/, "")}/v1`;
    }
    if (this.activeBaseUrl) {
      // If we own a live `psionic-qwen4-serve` child process that already passed startup `/health`
      // (`child.once("exit")` clears `activeBaseUrl`), return immediately instead of blocking on a
      // 1.5s `/health` probe that would time out behind active single-threaded inference.
      if (this.hasLiveOwnedProcess()) {
        return this.activeBaseUrl;
      }
      const health = await this.httpSupervisor.probeHealth(this.activeBaseUrl);
      if (health) {
        this.lastHealth = health;
        return this.activeBaseUrl;
      }
      this.activeBaseUrl = null;
      this.lastHealth = null;
    }
    if (!this.httpSupervisor.childProcess && !this.opts.spawnCommand) {
      const savedPort = this.httpSupervisor.readSavedPort();
      const candidatePorts =
        savedPort !== null && savedPort !== this.defaultPort
          ? [savedPort, this.defaultPort]
          : [this.defaultPort];
      for (const candidatePort of candidatePorts) {
        const existingHealth = await this.httpSupervisor.probeHealth(candidatePort);
        if (existingHealth) {
          this.lastHealth = existingHealth;
          this.activeBaseUrl = `http://127.0.0.1:${candidatePort}/v1`;
          return this.activeBaseUrl;
        }
      }
    }
    return await this.httpSupervisor.runSingleFlight("qwen4-local", () => this.spawnAndWait());
  }

  async restartServerBaseUrl(): Promise<string> {
    const keepRuntimeLora = this.runtimeLoraOverride;
    const keepSurgicalScorecard = this.runtimeSurgicalScorecardOverride;
    await this.dispose();
    this.runtimeLoraOverride = keepRuntimeLora;
    this.runtimeSurgicalScorecardOverride = keepSurgicalScorecard;
    return await this.ensureServerBaseUrl();
  }

  private async resolveRootServerUrl(ensureRunning = true): Promise<string | null> {
    const envUrl = Option.getOrUndefined(loadQwen4LocalEnvConfig(this.opts.env).url);
    if (envUrl) {
      return envUrl.replace(/\/v1\/?$/, "").replace(/\/+$/, "");
    }
    if (this.activeBaseUrl) {
      return this.activeBaseUrl.replace(/\/v1\/?$/, "").replace(/\/+$/, "");
    }
    if (!ensureRunning) {
      return null;
    }
    const baseUrl = await this.ensureServerBaseUrl();
    return baseUrl.replace(/\/v1\/?$/, "").replace(/\/+$/, "");
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs: number,
  ): Promise<Response> {
    const fetchImpl = this.opts.fetchFn ?? globalThis.fetch;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(100, timeoutMs));
    try {
      return await fetchImpl(url, {
        ...init,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  private buildRpcHostContext(): Qwen4RpcHostContext {
    return {
      fetchWithTimeout: (url, init, timeoutMs) => this.fetchWithTimeout(url, init, timeoutMs),
      lastHealthCtx: this.lastHealth?.ctx ?? null,
      lastHealthEngine: this.lastHealth?.engine ?? null,
      effectiveContextTokens: this.getEffectiveContextTokens(),
      visionReady: this.isVisionReady(),
      mtpActive: this.isMtpActive(),
      lastSpawnedLoraPath: this.lastSpawnedLoraPath,
    };
  }

  async fetchProps(opts: {
    readonly timeoutMs?: number | undefined;
    readonly ensureRunning?: boolean | undefined;
  } = {}): Promise<Qwen4ServerProps | null> {
    const rootUrl = await this.resolveRootServerUrl(opts.ensureRunning ?? true);
    if (!rootUrl) return null;
    return fetchQwen4PropsHttp(rootUrl, opts.timeoutMs ?? 5_000, this.buildRpcHostContext());
  }

  async setLora(
    input: Qwen4SetLoraInput,
    opts: {
      readonly timeoutMs?: number | undefined;
      readonly ensureRunning?: boolean | undefined;
      readonly fallbackRestart?: boolean | undefined;
    } = {},
  ): Promise<Qwen4SetLoraResult> {
    const { loraPath, scale, adaptersPayload } = normalizeSetLoraInput(input);
    const hadRunningServer = Boolean(
      this.activeBaseUrl ||
        Option.isSome(loadQwen4LocalEnvConfig(this.opts.env).url),
    );
    if (!hadRunningServer && opts.ensureRunning) {
      this.runtimeLoraOverride = loraPath;
    }
    const rootUrl = await this.resolveRootServerUrl(opts.ensureRunning ?? false);
    if (!rootUrl) {
      this.runtimeLoraOverride = loraPath;
      this.lastSpawnedLoraPath = loraPath;
      if (loraPath === null) {
        this.runtimeSurgicalScorecardOverride = null;
        this.activeSurgicalScorecard = null;
      }
      return {
        ok: true,
        activeLoraPath: loraPath,
        scale: loraPath ? scale : 0,
        restarted: false,
        error: null,
      };
    }
    if (
      !hadRunningServer &&
      this.lastSpawnedLoraPath === loraPath &&
      (loraPath === null || scale === 1.0)
    ) {
      this.runtimeLoraOverride = loraPath;
      if (loraPath === null) {
        this.runtimeSurgicalScorecardOverride = null;
        this.activeSurgicalScorecard = null;
      }
      return {
        ok: true,
        activeLoraPath: loraPath,
        scale: loraPath ? scale : 0,
        restarted: true,
        error: null,
      };
    }

    const timeoutMs = opts.timeoutMs ?? 15_000;
    const headers = { "content-type": "application/json" };
    let res = await this.fetchWithTimeout(
      `${rootUrl}/lora-adapters`,
      { method: "POST", headers, body: JSON.stringify(adaptersPayload) },
      timeoutMs,
    );
    if (res.status === 404 || res.status === 405) {
      res = await this.fetchWithTimeout(
        `${rootUrl}/v1/lora`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            action: loraPath ? "load" : "unload",
            ...(loraPath ? { id: path.basename(loraPath) } : {}),
            lora_path: loraPath,
            path: loraPath,
            scale: loraPath ? scale : 0,
            adapters: adaptersPayload,
          }),
        },
        timeoutMs,
      );
    }
    if ((res.status === 404 || res.status === 405 || res.status === 501) && opts.fallbackRestart) {
      this.runtimeLoraOverride = loraPath;
      await this.restartServerBaseUrl();
      return {
        ok: true,
        activeLoraPath: loraPath,
        scale: loraPath ? scale : 0,
        restarted: true,
        error: null,
      };
    }
    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      return {
        ok: false,
        activeLoraPath: this.lastSpawnedLoraPath,
        scale,
        restarted: false,
        error: `LoRA update failed with HTTP ${res.status}${errBody ? `: ${errBody.slice(0, 200)}` : ""}`,
      };
    }
    const raw = (await res.json().catch(() => ({}))) as
      | Readonly<Record<string, unknown>>
      | ReadonlyArray<unknown>;
    this.runtimeLoraOverride = loraPath;
    this.lastSpawnedLoraPath = loraPath;
    this.lastLoadedSnapshotAPath = null;
    this.lastSnapshotASha256 = null;
    if (this.lastSpawnConfigContext) {
      const nextLoraKey = loraPath ? (computeFileSha256HexSync(loraPath) ?? loraPath) : "";
      const nextConfigKey = computeQwen4SnapshotAConfigKey({
        modelIdentityKey: this.lastSpawnConfigContext.modelIdentityKey,
        backend: this.lastSpawnConfigContext.backend,
        mtpActive: this.lastSpawnConfigContext.mtpActive,
        mmprojActive: this.lastSpawnConfigContext.mmprojActive,
        loraIdentityKey: nextLoraKey,
        chatTemplateIdentityKey: this.lastSpawnConfigContext.chatTemplateKey,
        cwd: this.resolvePrewarmCwd(),
      });
      this.lastSpawnConfigContext = {
        ...this.lastSpawnConfigContext,
        loraKey: nextLoraKey,
        configKey: nextConfigKey,
      };
    }
    if (loraPath === null) {
      this.runtimeSurgicalScorecardOverride = null;
      this.activeSurgicalScorecard = null;
    }
    return {
      ok: true,
      activeLoraPath: loraPath,
      scale: loraPath ? scale : 0,
      restarted: false,
      error: null,
      raw,
    };
  }

  getActiveSurgicalScorecard(): SurgeryScorecardDisplaySummary | null {
    return this.activeSurgicalScorecard;
  }

  /**
   * Verifies a `behavioral-surgery-v1` adapter fail-closed against its signed
   * `SurgeryAdapterManifest` (`(base_model_sha256, adapter_sha256)` + Gate 1–6
   * NIP-EVAL scorecard) before hot-loading it onto `psionic-qwen4-serve`.
   */
  async setVerifiedSurgicalLora(
    spec: Qwen4SurgicalLoraVerificationInput | null,
    opts: {
      readonly timeoutMs?: number | undefined;
      readonly ensureRunning?: boolean | undefined;
      readonly fallbackRestart?: boolean | undefined;
    } = {},
  ): Promise<Qwen4SetLoraResult & { readonly scorecard?: SurgeryScorecardDisplaySummary | null }> {
    if (spec === null) {
      this.runtimeSurgicalScorecardOverride = null;
      const res = await this.setLora(null, opts);
      if (res.ok) {
        this.activeSurgicalScorecard = null;
      }
      return { ...res, scorecard: this.activeSurgicalScorecard };
    }
    const verified = verifyQwen4SurgicalLora(spec);
    if (!verified.ok) {
      this.opts.logWarn?.(verified.error);
      return {
        ok: false,
        activeLoraPath: this.lastSpawnedLoraPath,
        scale: 0,
        restarted: false,
        error: verified.error,
        scorecard: this.activeSurgicalScorecard,
      };
    }
    const prevRuntimeLora = this.runtimeLoraOverride;
    const prevRuntimeScorecard = this.runtimeSurgicalScorecardOverride;
    const prevScorecard = this.activeSurgicalScorecard;
    this.runtimeSurgicalScorecardOverride = verified.scorecardSummary;
    this.activeSurgicalScorecard = verified.scorecardSummary;
    const res = await this.setLora(verified.loraPath, opts);
    if (!res.ok) {
      this.runtimeLoraOverride = prevRuntimeLora;
      this.runtimeSurgicalScorecardOverride = prevRuntimeScorecard;
      this.activeSurgicalScorecard = prevScorecard;
      return { ...res, scorecard: this.activeSurgicalScorecard };
    }
    this.runtimeSurgicalScorecardOverride = verified.scorecardSummary;
    this.activeSurgicalScorecard = verified.scorecardSummary;
    return { ...res, scorecard: verified.scorecardSummary };
  }

  async runQualify(opts: Qwen4QualifyOptions = {}): Promise<Qwen4QualifyResult> {
    const rootUrl = await this.resolveRootServerUrl(opts.ensureRunning ?? true);
    if (!rootUrl) {
      return {
        ok: false,
        measuredTokPerSec: 0,
        verifiedChat: false,
        verifiedTools: false,
        verifiedVision: false,
        contextTokens: null,
        activeLoraPath: this.lastSpawnedLoraPath,
        error: "psionic-qwen4-serve is not running.",
      };
    }
    return runQwen4QualifyHttp(rootUrl, opts, this.buildRpcHostContext());
  }

  private async spawnAndWait(): Promise<string> {
    const bootGen = this.lifecycleGen;
    if (this.activeBaseUrl && this.hasLiveOwnedProcess()) {
      return this.activeBaseUrl;
    }

    // Never allow two owned `psionic-qwen4-serve` processes (~30 GB GPU each) to accumulate in memory.
    const lingeringPid = this.httpSupervisor.readSavedPid();
    if (
      this.httpSupervisor.childProcess !== null ||
      (lingeringPid !== null && isProcessAlive(lingeringPid))
    ) {
      await this.httpSupervisor.stopProcess();
    }

    const resolved = this.resolvePaths();
    if (
      !this.opts.spawnCommand &&
      (!resolved.installed || !resolved.binaryPath || !resolved.kernelsPath || !resolved.modelPath)
    ) {
      throw new Error(
        "Local Qwen4 35B-A3B runtime or GGUF checkpoint not found (expected ~/.openagents/models/qwen4-35b-a3b and psionic-qwen4-serve).",
      );
    }

    const port = await this.httpSupervisor.findFreePort(this.defaultPort);
    if (this.lifecycleGen !== bootGen) {
      throw new Error("psionic-qwen4-serve startup cancelled by dispose().");
    }
    const baseUrl = `http://127.0.0.1:${port}/v1`;
    const homeDir = this.opts.homeDir ?? os.homedir();
    const runDir = path.join(homeDir, ".openagents", "run");
    const logFilePath = path.join(homeDir, ".openagents", "logs", "psionic-qwen4-serve.log");

    const command = this.opts.spawnCommand ? this.opts.spawnCommand.command : resolved.binaryPath!;
    const prefixArgs = this.opts.spawnCommand?.prefixArgs ?? [];
    const ctxSize = this.getEffectiveContextTokens();
    const mtpEnabled = this.opts.getMtpEnabled?.() ?? true;
    const mmprojEnabled = this.opts.getMmprojEnabled?.() ?? true;
    let modelEmbedsMtp =
      resolved.modelPath !== null && this.embeddedMtpModelPaths.has(resolved.modelPath);
    if (!modelEmbedsMtp && mtpEnabled && resolved.mtpPresent && resolved.modelPath) {
      if (doesGgufEmbedNextNMtpBlock(resolved.modelPath)) {
        modelEmbedsMtp = true;
        this.embeddedMtpModelPaths.add(resolved.modelPath);
        this.opts.logInfo?.(describeCompanionSkipLog(resolved.modelPath, resolved.mtpPath));
      }
    }
    const useMtp =
      mtpEnabled && resolved.mtpPresent && Boolean(resolved.mtpPath) && !modelEmbedsMtp;
    const useMmproj = mmprojEnabled && resolved.mmprojPresent && Boolean(resolved.mmprojPath);

    const env = getDesktopProcessEnv(this.opts.env);
    const envCfg = loadQwen4LocalEnvConfig(this.opts.env);
    const prefixCacheDir = resolveQwen4PrefixCacheDir(homeDir, this.opts.env);
    try {
      fs.mkdirSync(prefixCacheDir, { recursive: true });
    } catch (err) { recordNonFatalError("qwen4-local", err) }

    const rawChatTemplateFile =
      this.opts.getChatTemplateFile?.() ??
      this.opts.chatTemplateFile ??
      Option.getOrNull(envCfg.chatTemplateFile);
    const candidateChatTemplateFile =
      typeof rawChatTemplateFile === "string" && rawChatTemplateFile.trim().length > 0
        ? rawChatTemplateFile.trim()
        : null;
    let effectiveChatTemplateFile: string | null = null;
    if (candidateChatTemplateFile) {
      if (this.opts.spawnCommand || isNonEmptyFile(candidateChatTemplateFile)) {
        effectiveChatTemplateFile = candidateChatTemplateFile;
      } else {
        this.opts.logWarn?.(
          `Skipping missing Qwen4 chat template override file: ${candidateChatTemplateFile}`,
        );
      }
    }

    let verifiedSurgicalLoraPath: string | null = null;
    let verifiedSurgicalScorecard: SurgeryScorecardDisplaySummary | null = null;
    const configuredSurgicalLora =
      this.runtimeLoraOverride !== undefined
        ? null
        : (this.opts.getSurgicalLora?.() ?? this.opts.surgicalLora ?? null);
    if (configuredSurgicalLora) {
      const verified = verifyQwen4SurgicalLora(configuredSurgicalLora);
      if (!verified.ok) {
        this.opts.logWarn?.(verified.error);
        throw new Error(verified.error);
      }
      verifiedSurgicalLoraPath = verified.loraPath;
      verifiedSurgicalScorecard = verified.scorecardSummary;
    }

    const rawLoraPath =
      this.runtimeLoraOverride !== undefined
        ? this.runtimeLoraOverride
        : (this.opts.getLoraPath?.() ??
          this.opts.loraPath ??
          Option.getOrNull(envCfg.loraPath));
    const candidateLoraPath =
      typeof rawLoraPath === "string" && rawLoraPath.trim().length > 0
        ? rawLoraPath.trim()
        : null;
    let effectiveLoraPath: string | null = verifiedSurgicalLoraPath;
    if (!effectiveLoraPath && candidateLoraPath) {
      if (this.opts.spawnCommand || isNonEmptyFile(candidateLoraPath)) {
        effectiveLoraPath = candidateLoraPath;
      } else {
        this.opts.logWarn?.(`Skipping missing Qwen4 LoRA adapter file: ${candidateLoraPath}`);
      }
    }

    const modelIdentityKey = resolved.modelPath
      ? buildQwen4ModelIdentityKeySync(resolved.modelPath)
      : `spawn:${command}`;
    const loraKey = effectiveLoraPath
      ? (computeFileSha256HexSync(effectiveLoraPath) ?? effectiveLoraPath)
      : "";
    const chatTemplateKey = effectiveChatTemplateFile
      ? (computeFileSha256HexSync(effectiveChatTemplateFile) ?? effectiveChatTemplateFile)
      : "";
    const mtpActiveForKey = Boolean(useMtp || (mtpEnabled && modelEmbedsMtp));
    const prewarmCwd = this.resolvePrewarmCwd();
    const configKey = computeQwen4SnapshotAConfigKey({
      modelIdentityKey,
      backend: resolved.backend,
      mtpActive: mtpActiveForKey,
      mmprojActive: useMmproj,
      loraIdentityKey: loraKey,
      chatTemplateIdentityKey: chatTemplateKey,
      cwd: prewarmCwd,
    });

    let expectedBootSnapshotSha: string | null = null;
    if (this.prewarmPayloadProvider) {
      try {
        const maybePayload = await Promise.race([
          Promise.resolve(this.prewarmPayloadProvider()),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 250)),
        ]);
        if (maybePayload && typeof maybePayload.systemPrompt === "string") {
          const canonTools =
            maybePayload.tools !== undefined
              ? canonicalizeOpenAiToolsForPrefix(maybePayload.tools)
              : [];
          const bootEffort =
            maybePayload.reasoningEffort !== undefined
              ? mapPsionicQwen4ReasoningEffort(maybePayload.reasoningEffort)
              : "high";
          expectedBootSnapshotSha = computeQwen4SnapshotASha256({
            modelIdentityKey,
            backend: resolved.backend,
            mtpActive: mtpActiveForKey,
            mmprojActive: useMmproj,
            loraKey,
            chatTemplateSha256: chatTemplateKey,
            reasoningEffort: bootEffort,
            systemPrompt: maybePayload.systemPrompt,
            tools: canonTools,
          });
        }
      } catch (err) {
        recordNonFatalError("qwen4-local", err, "boot-snapshot-sha");
      }
    }

    const cachedSnapshotA = readQwen4SnapshotALoadPathFromIndex(
      prefixCacheDir,
      configKey,
      expectedBootSnapshotSha,
    );

    const configuredLocalKvReservePct =
      this.opts.getLocalKvReservePct?.() ?? this.opts.localKvReservePct;
    const argsBuilderEnv: NodeJS.ProcessEnv = {
      ...env,
      QWEN4_PREFIX_CACHE_DIR: prefixCacheDir,
    };
    const { serverArgs, maxSlots, prefixSnapshotLoadPath } = buildQwen4LocalServerSpawnArgs({
      modelPath: resolved.modelPath ?? "",
      kernelsPath: resolved.kernelsPath ?? "",
      port,
      ctxSize,
      mtpEnabled,
      useMtpCompanion: useMtp,
      mtpPath: resolved.mtpPath,
      useMmproj,
      mmprojPath: resolved.mmprojPath,
      draftK: this.opts.draftK,
      maxSlots: this.opts.maxSlots,
      prefixSlots: this.opts.prefixSlots,
      localKvReservePct: configuredLocalKvReservePct ?? this.getEffectiveLocalKvReservePct(),
      chatTemplateFile: effectiveChatTemplateFile,
      loraPath: effectiveLoraPath,
      surgicalLoraPath: verifiedSurgicalLoraPath,
      prefixSnapshotLoadPath: cachedSnapshotA?.snapshotPath ?? null,
      prefixCacheDir:
        expectedBootSnapshotSha !== null && cachedSnapshotA === null ? "" : prefixCacheDir,
      env: argsBuilderEnv,
    });
    if (prefixSnapshotLoadPath) {
      this.opts.logInfo?.(
        `Loading Qwen4 Snapshot A mmap cache at boot: ${path.basename(prefixSnapshotLoadPath)}`,
      );
    }
    const spawnEnv: NodeJS.ProcessEnv = {
      ...env,
      ...(prefixSnapshotLoadPath
        ? {}
        : {
            QWEN4_PREFIX_CACHE_DIR: prefixCacheDir,
            ...(Option.isSome(envCfg.cacheDir) ? {} : { QWEN4_CACHE_DIR: prefixCacheDir }),
          }),
      ...(Option.isSome(envCfg.repackCacheDir) ? {} : { QWEN4_REPACK_CACHE_DIR: prefixCacheDir }),
      ...(Option.isSome(envCfg.psionicMaxSlots) ? {} : { PSIONIC_MAX_SLOTS: String(maxSlots) }),
    };

    this.starting = true;
    this.lastError = null;
    this.setStartupStatus({
      phase: "Starting Qwen4 35B-A3B…",
      detail: `Launching ${resolved.backend === "cuda" ? "CUDA" : "Metal 4"} server (${ctxSize.toLocaleString("en-US")} ctx)`,
    });
    try {
      const boot = await this.httpSupervisor.spawnAndWaitForHealth({
        command,
        args: [...prefixArgs, ...serverArgs],
        port,
        logFilePath,
        ...(this.httpSupervisor.pidFilePath ? { runDir } : {}),
        env: spawnEnv,
        logTailLines: 5,
        onSpawned: (proc) => {
          this.opts.logInfo?.(`Spawned psionic-qwen4-serve on ${baseUrl} (pid=${proc.pid ?? -1})`);
        },
        onLogLine: (line) => {
          if (this.lifecycleGen !== bootGen) return;
          const parsedStatus = parseQwen4StartupStatusLine(line);
          if (parsedStatus) {
            this.setStartupStatus(parsedStatus);
          }
        },
        onExitAfterReady: () => {
          this.activeBaseUrl = null;
          this.lastHealth = null;
          this.setStartupStatus(null);
        },
      });

      if (this.lifecycleGen !== bootGen) {
        await this.httpSupervisor.stopProcess();
        throw new Error("psionic-qwen4-serve startup cancelled by dispose().");
      }

      this.lastHealth = boot.health;
      this.lastSpawnedModelFile = resolved.modelPath ? path.basename(resolved.modelPath) : null;
      this.lastSpawnedWithMtp = useMtp || (mtpEnabled && modelEmbedsMtp);
      this.lastSpawnedWithMmproj = useMmproj;
      this.lastSpawnedChatTemplateFile = effectiveChatTemplateFile;
      this.lastSpawnedLoraPath = effectiveLoraPath;
      this.lastLoadedSnapshotAPath = prefixSnapshotLoadPath;
      this.lastSnapshotASha256 = prefixSnapshotLoadPath ? (cachedSnapshotA?.snapshotSha256 ?? null) : null;
      this.lastSpawnConfigContext = {
        prefixCacheDir,
        configKey,
        modelIdentityKey,
        backend: resolved.backend,
        mtpActive: mtpActiveForKey,
        mmprojActive: useMmproj,
        loraKey,
        chatTemplateKey,
      };
      this.activeSurgicalScorecard =
        effectiveLoraPath !== null
          ? (this.runtimeSurgicalScorecardOverride !== undefined
              ? this.runtimeSurgicalScorecardOverride
              : verifiedSurgicalScorecard)
          : null;
      this.activeBaseUrl = baseUrl;
      return baseUrl;
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      // The model already carries its own NextN MTP block, so the companion `--mtp`
      // file is redundant and the server refuses it. Retry once without it.
      if (
        useMtp &&
        resolved.modelPath &&
        this.lifecycleGen === bootGen &&
        /already has a NextN MTP block/i.test(rawMsg)
      ) {
        this.embeddedMtpModelPaths.add(resolved.modelPath);
        this.opts.logWarn?.(
          `${path.basename(resolved.modelPath)} already embeds an MTP block; restarting psionic-qwen4-serve without companion ${path.basename(resolved.mtpPath ?? "")}`,
        );
        this.starting = false;
        return await this.spawnAndWait();
      }
      const formatted = formatQwen4StartupFailure(rawMsg);
      this.lastError = formatted;
      for (const listener of this.statusListeners) {
        try {
          listener(null);
        } catch (err) { recordNonFatalError("qwen4-local", err) }
      }
      throw new Error(formatted);
    } finally {
      this.starting = false;
      this.setStartupStatus(null);
    }
  }

  async stop(): Promise<void> {
    await this.dispose();
  }

  async dispose(): Promise<void> {
    this.lifecycleGen += 1;
    this.abortActivePrewarm();
    this.activeBaseUrl = null;
    this.lastHealth = null;
    this.lastError = null;
    this.starting = false;
    this.setStartupStatus(null);
    this.lastSpawnedModelFile = null;
    this.lastSpawnedWithMtp = false;
    this.lastSpawnedWithMmproj = false;
    this.lastSpawnedChatTemplateFile = null;
    this.lastSpawnedLoraPath = null;
    this.lastLoadedSnapshotAPath = null;
    this.lastSnapshotASha256 = null;
    this.lastSpawnConfigContext = null;
    this.activeSurgicalScorecard = null;
    this.runtimeLoraOverride = undefined;
    this.runtimeSurgicalScorecardOverride = undefined;
    await this.httpSupervisor.stopProcess();
  }

  readonly ensureServerBaseUrlEffect = Effect.fn("Qwen4LocalSupervisor.ensureServerBaseUrl")(
    function* (
      this: Qwen4LocalSupervisor,
      opts?: Parameters<Qwen4LocalSupervisor["ensureServerBaseUrl"]>[0],
    ) {
      return yield* Effect.tryPromise({
        try: () => this.ensureServerBaseUrl(opts),
      catch: (err) =>
        new SidecarSpawnError({
          sidecarName: "psionic-qwen4-serve",
          command: "psionic-qwen4-serve",
          message: err instanceof Error ? err.message : String(err),
          cause: err,
        }),
    });
  });

  readonly disposeEffect = Effect.fn("Qwen4LocalSupervisor.dispose")(function* (
    this: Qwen4LocalSupervisor,
  ) {
    yield* Effect.tryPromise({
      try: () => this.dispose(),
      catch: (err) => (err instanceof Error ? err.message : String(err)),
    }).pipe(
      Effect.catch((reason) =>
        Effect.logDebug("Qwen4LocalSupervisor.dispose ignored teardown error", {
          reason,
        }),
      ),
    );
  });
}

export class Qwen4LocalSupervisorService extends Context.Service<
  Qwen4LocalSupervisorService,
  Qwen4LocalSupervisor
>()("@openagentsinc/desktop/Qwen4LocalSupervisorService") {}

/**
 * Builds a scoped Effect `Layer` providing `Qwen4LocalSupervisorService`,
 * automatically terminating `psionic-qwen4-serve` when the enclosing `Scope` closes (#14499).
 */
export const makeQwen4LocalSupervisorLayer = (
  opts: Qwen4LocalSupervisorOptions = {},
): Layer.Layer<Qwen4LocalSupervisorService> =>
  Layer.effect(
    Qwen4LocalSupervisorService,
    Effect.acquireRelease(
      Effect.sync(() => new Qwen4LocalSupervisor(opts)),
      (supervisor) => supervisor.disposeEffect(),
    ),
  );
