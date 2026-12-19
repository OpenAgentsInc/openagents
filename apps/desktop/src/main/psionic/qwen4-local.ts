// Firm reason: 6 (Electron desktop main-process Psionic Qwen4-35B-A3B binary/checkpoint/companion resolver and HTTP sidecar supervisor #14337)

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as timersPromises from "node:timers/promises";
import { Context, Effect, Layer, Option } from "effect";
import { getDesktopProcessEnv, loadQwen4LocalEnvConfig } from "../desktopEnvConfig.ts";
import {
  DEFAULT_SIDECAR_SIGTERM_TIMEOUT_MS,
  HttpSidecarSupervisor,
  PSIONIC_PROVIDER_ID,
  PSIONIC_QWEN4_MODEL_ID,
  SidecarSpawnError,
  buildCompactLocalCodingSystemPrompt,
  canonicalizeOpenAiToolsForPrefix,
  computeQwen4SnapshotASha256,
  isProcessAlive,
  resolveHarnessModelIdentity,
  type SidecarDiagnosticsSnapshot,
} from "@openagentsinc/agent";
import {
  forwardPsionicQwen4WorkspaceContext,
  mapPsionicQwen4ReasoningEffort,
  type PsionicReasoningEffortInput,
  type Qwen4WorkspaceContextSnippet,
} from "@openagentsinc/agent/psionicProviderPlugin.ts";
import { recommendQwen4ContextTokens } from "./hardware.ts";
import {
  DEFAULT_QWEN4_LOCAL_PORT,
  DEV_PSIONIC_WORKTREE_ROOT,
  formatQwen4PickerDisplayName,
  isNonEmptyFile,
  resolveQwen4LocalPaths,
  resolveQwen4PrefixCacheDir,
  type Qwen4LocalPathOptions,
  type Qwen4LocalResolvedPaths,
} from "./qwen4-local-paths.ts";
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
  DEFAULT_QWEN4_LOCAL_PORT,
  DEV_PSIONIC_WORKTREE_ROOT,
  buildQwen4ModelIdentityKeySync,
  computeQwen4SnapshotAConfigKey,
  doesGgufEmbedNextNMtpBlock,
  formatQwen4PickerDisplayName,
  formatQwen4StartupFailure,
  isValidQwen4SnapshotBinFile,
  parseQwen4LocalHealthPayload,
  parseQwen4StartupStatusLine,
  resolveQwen4LocalPaths,
  resolveQwen4PrefixCacheDir,
  verifyQwen4SurgicalLora,
  type Qwen4HealthPayload,
  type Qwen4LocalPathOptions,
  type Qwen4LocalResolvedPaths,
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
  readonly abortTimeoutMs?: number | undefined;
  readonly drainTimeoutMs?: number | undefined;
  readonly drainPollMs?: number | undefined;
  readonly sigtermTimeoutMs?: number | undefined;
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
  readonly inFlightRequests?: number | undefined;
  readonly draining?: boolean | undefined;
  readonly gpuResidentBytes?: number | undefined;
  readonly hostAnonBytes?: number | undefined;
  readonly peakFootprintBytes?: number | undefined;
  readonly kernelCacheHit?: boolean | undefined;
  readonly compileMs?: number | undefined;
  readonly error: string | null;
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
      stopTimeoutMs: opts.stopTimeoutMs ?? DEFAULT_SIDECAR_SIGTERM_TIMEOUT_MS,
      abortTimeoutMs: opts.abortTimeoutMs,
      drainTimeoutMs: opts.drainTimeoutMs,
      drainPollMs: opts.drainPollMs,
      sigtermTimeoutMs: opts.sigtermTimeoutMs,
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
    } catch (err) {
      recordNonFatalError("qwen4-local", err, "realpath-cwd");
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
      } catch (err) {
        recordNonFatalError("qwen4-local", err, "prewarm-prefix");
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
      } catch (err) {
        recordNonFatalError("qwen4-local", err, "parse-base-url");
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
    const residency = isReady ? this.httpSupervisor.getDiagnosticsSnapshot().residency : null;
    const inFlightRequests = residency?.inFlightRequests ?? this.lastHealth?.inFlightRequests;
    const draining = residency?.draining ?? this.lastHealth?.draining;
    const gpuResidentBytes = residency?.gpuResidentBytes ?? this.lastHealth?.gpuResidentBytes;
    const hostAnonBytes = residency?.hostAnonBytes ?? this.lastHealth?.hostAnonBytes;
    const peakFootprintBytes = residency?.peakFootprintBytes ?? this.lastHealth?.peakFootprintBytes;
    const kernelCacheHit = residency?.kernelCacheHit ?? this.lastHealth?.kernelCacheHit;
    const compileMs = residency?.compileMs ?? this.lastHealth?.compileMs;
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
      ...(inFlightRequests !== undefined ? { inFlightRequests } : {}),
      ...(draining !== undefined ? { draining } : {}),
      ...(gpuResidentBytes !== undefined ? { gpuResidentBytes } : {}),
      ...(hostAnonBytes !== undefined ? { hostAnonBytes } : {}),
      ...(peakFootprintBytes !== undefined ? { peakFootprintBytes } : {}),
      ...(kernelCacheHit !== undefined ? { kernelCacheHit } : {}),
      ...(compileMs !== undefined ? { compileMs } : {}),
      error: this.lastError,
    };
  }

  getSidecarDiagnosticsSnapshot(): SidecarDiagnosticsSnapshot {
    return this.httpSupervisor.getDiagnosticsSnapshot();
  }

  async probeSidecarDiagnostics(timeoutMs = 1_000): Promise<SidecarDiagnosticsSnapshot> {
    const rootUrl = this.activeBaseUrl ? this.activeBaseUrl.replace(/\/v1$/, "") : null;
    return await this.httpSupervisor.probeDiagnostics(rootUrl, timeoutMs);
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
    const timeoutSignal = AbortSignal.timeout(Math.max(100, timeoutMs));
    const signal = init.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal;
    return await fetchImpl(url, {
      ...init,
      signal,
    });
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
          timersPromises.setTimeout(250, null, { ref: false }),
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
    let ownedPort: number | undefined;
    if (this.activeBaseUrl && this.hasLiveOwnedProcess()) {
      try {
        const parsed = new URL(this.activeBaseUrl);
        const p = Number.parseInt(parsed.port, 10);
        if (Number.isInteger(p) && p > 0) ownedPort = p;
      } catch {
        // ignore invalid activeBaseUrl
      }
    }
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
    await this.httpSupervisor.stopProcess(
      ownedPort !== undefined ? { port: ownedPort } : undefined,
    );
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
