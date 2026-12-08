// Firm reason: 6 (Canonical Psionic Inkling 2 Mini & Qwen4-35B-A3B runtime facade with Effect v4 Service & Layer #14337 #14499)

import { Context, Effect, Layer, ManagedRuntime } from "effect";
import { EffectPubSubEmitter } from "./effectEventBus.ts";
import {
  DSPARK_MTP_COMPANION,
  PSIONIC_MODEL_CATALOG,
  QWEN4_MMPROJ_BF16_COMPANION,
  QWEN4_MTP_Q4KM_COMPANION,
  getBaseVariant,
  getVariantById,
  isOverlayVariant,
  resolveVariantModelFamily,
  selectDefaultVariant,
  type PsionicCompanionFile,
  type PsionicModelVariant,
} from "./catalog.ts";
import {
  evaluateHardwarePolicy,
  probeHardware,
  type ProbeHardwareOptions,
  type PsionicHardwarePolicy,
  type PsionicHardwareReport,
} from "./hardwarePolicy.ts";
import {
  ModelDownloadError,
  SidecarSpawnError,
  type PsionicStoreError,
} from "./sidecarErrors.ts";
import {
  PsionicModelStore,
  type DeleteVariantOptions,
  type PsionicCompanionStatus,
  type PsionicDownloadProgress,
  type PsionicManifest,
  type PsionicStoreOptions,
  type PsionicVariantStatus,
} from "./store.ts";
import {
  cancelStoreDownloadEffect,
  classifyPsionicStoreError,
  downloadVariantEffect,
  verifyVariantEffect,
} from "./storeEffect.ts";
import {
  PsionicProcessSupervisor,
  type PsionicSupervisorOptions,
  type PsionicSupervisorSnapshot,
} from "./supervisor.ts";

export * from "./catalog.ts";
export * from "./hardwarePolicy.ts";
export * from "./store.ts";
export * from "./storeEffect.ts";
export * from "./supervisor.ts";
export * from "./swarmOperations.ts";
export * from "./swarmSeedManager.ts";
export * from "./sidecarErrors.ts";

export interface PsionicManagerOptions {
  store?: PsionicStoreOptions;
  supervisor?: PsionicSupervisorOptions;
  hardware?: ProbeHardwareOptions;
  defaultVariantId?: string;
  getContextOverride?: () => number;
  getDsparkEnabled?: () => boolean;
}

export interface PsionicHardwareProbeResult {
  report: PsionicHardwareReport;
  policy: PsionicHardwarePolicy;
  recommendedVariant: PsionicModelVariant;
}

/**
 * Unified canonical facade wiring catalog, PLE-aware hardware policy, verified store,
 * and process supervisor across `@openagentsinc/agent` and `apps/desktop` (#14499).
 */
export class PsionicLocalModelManager extends EffectPubSubEmitter {
  readonly store: PsionicModelStore;
  readonly supervisor: PsionicProcessSupervisor;
  private readonly hardwareOpts: ProbeHardwareOptions;
  private readonly getContextOverride: (() => number) | undefined;
  private readonly getDsparkEnabled: (() => boolean) | undefined;
  private activeVariantId: string;
  private lastHardwareReport: PsionicHardwareReport | null = null;
  private readonly runtime = ManagedRuntime.make(Layer.empty);
  private runtimeDisposed = false;

  constructor(opts: PsionicManagerOptions = {}) {
    super();
    this.store = new PsionicModelStore(opts.store);
    this.supervisor = new PsionicProcessSupervisor(opts.supervisor);
    this.hardwareOpts = opts.hardware ?? {};
    this.getContextOverride = opts.getContextOverride;
    this.getDsparkEnabled = opts.getDsparkEnabled;
    this.activeVariantId = opts.defaultVariantId ?? PSIONIC_MODEL_CATALOG[0]!.id;

    this.store.on("progress", (progress: PsionicDownloadProgress) => {
      this.emit("download-progress", progress);
    });
    this.store.on("status-change", (status: PsionicVariantStatus) => {
      this.emit("status-change", status);
    });
    this.store.on("companion-change", (status: PsionicCompanionStatus) => {
      this.emit("companion-change", status);
    });
    this.supervisor.on("state", (snapshot: PsionicSupervisorSnapshot) => {
      this.emit("supervisor-state", snapshot);
    });
  }

  getCatalog(): readonly PsionicModelVariant[] {
    return this.store.catalog;
  }

  getCompanionSpec(): PsionicCompanionFile {
    return this.store.companion ?? DSPARK_MTP_COMPANION;
  }

  getDsparkStatus(): PsionicCompanionStatus {
    return this.store.getCompanionStatus();
  }

  getQwen4MtpStatus(): PsionicCompanionStatus {
    return this.store.getCompanionStatus(QWEN4_MTP_Q4KM_COMPANION);
  }

  getQwen4MmprojStatus(): PsionicCompanionStatus {
    return this.store.getCompanionStatus(QWEN4_MMPROJ_BF16_COMPANION);
  }

  async downloadDspark(): Promise<PsionicManifest> {
    return await this.store.downloadCompanion();
  }

  async verifyDspark(): Promise<PsionicManifest> {
    return await this.store.verifyCompanion();
  }

  async deleteDspark(
    opts: Pick<DeleteVariantOptions, "isTurnActive"> = {},
  ): Promise<void> {
    await this.store.deleteCompanion(this.store.companion, {
      ...(opts.isTurnActive ? { isTurnActive: opts.isTurnActive } : {}),
      stopServer: async () => {
        const snap = this.supervisor.getSnapshot();
        if (snap.state !== "idle") {
          await this.supervisor.stop();
        }
      },
    });
  }

  async downloadCompanion(companionId: string): Promise<PsionicManifest> {
    return await this.store.downloadCompanion(companionId);
  }

  async verifyCompanion(companionId: string): Promise<PsionicManifest> {
    return await this.store.verifyCompanion(companionId);
  }

  async deleteCompanion(
    companionId: string,
    opts: DeleteVariantOptions = {},
  ): Promise<void> {
    await this.store.deleteCompanion(companionId, opts);
  }

  getActiveVariantId(): string {
    return this.activeVariantId;
  }

  setActiveVariantId(variantId: string): PsionicModelVariant {
    const v = this.store.getVariant(variantId);
    this.activeVariantId = v.id;
    return v;
  }

  getStatus(variantId: string = this.activeVariantId): PsionicVariantStatus {
    return this.store.getStatus(variantId);
  }

  getAllStatuses(): PsionicVariantStatus[] {
    return this.store.catalog.map((v) => this.store.getStatus(v.id));
  }

  getSupervisorSnapshot(): PsionicSupervisorSnapshot {
    return this.supervisor.getSnapshot();
  }

  getLastHardwareReport(): PsionicHardwareReport | null {
    return this.lastHardwareReport;
  }

  async verify(variantId: string = this.activeVariantId): Promise<PsionicManifest> {
    return await this.store.verifyVariant(variantId);
  }

  getActiveContextTokens(variantId: string = this.activeVariantId): number {
    const variant = getVariantById(variantId, this.store.catalog);
    const maxClamp = resolveVariantModelFamily(variant) === "qwen4-35b-a3b" ? 1_048_576 : 65536;
    const override = this.getContextOverride?.() ?? 0;
    if (Number.isFinite(override) && override > 0) {
      return Math.max(4096, Math.min(maxClamp, Math.round(override)));
    }
    const hw = this.lastHardwareReport;
    if (hw) {
      return evaluateHardwarePolicy(hw, variant).recommendedCtx;
    }
    return resolveVariantModelFamily(variant) === "qwen4-35b-a3b" ? 262_144 : 32768;
  }

  async probeHardware(variantId?: string): Promise<PsionicHardwareProbeResult> {
    const report = await probeHardware({
      ...this.hardwareOpts,
      diskProbePath: this.hardwareOpts.diskProbePath ?? this.store.rootDir,
    });
    this.lastHardwareReport = report;
    const variant = variantId ? getVariantById(variantId, this.store.catalog) : undefined;
    const policy = evaluateHardwarePolicy(report, variant);
    const recommendedVariant = selectDefaultVariant({
      platform: report.platform,
      ramGB: report.systemRamGB,
      cudaVramGB: report.gpuVramTotalGB,
    });
    return { report, policy, recommendedVariant };
  }

  async download(variantId: string = this.activeVariantId): Promise<PsionicManifest> {
    return await this.store.download(variantId);
  }

  pauseDownload(): void {
    this.store.pause();
  }

  async resumeDownload(variantId: string = this.activeVariantId): Promise<PsionicManifest> {
    return await this.store.resume(variantId);
  }

  async cancelDownload(): Promise<void> {
    await this.store.cancel();
  }

  async importCustomModel(sourcePath: string, customVariantId?: string): Promise<PsionicManifest> {
    return await this.store.importCustomModel(sourcePath, customVariantId);
  }

  async deleteVariant(
    variantId: string = this.activeVariantId,
    opts: Pick<DeleteVariantOptions, "isTurnActive"> = {},
  ): Promise<void> {
    await this.store.deleteVariant(variantId, {
      ...(opts.isTurnActive ? { isTurnActive: opts.isTurnActive } : {}),
      stopServer: async () => {
        const snap = this.supervisor.getSnapshot();
        if (snap.state !== "idle") {
          await this.supervisor.stop();
        }
      },
    });
  }

  async setHFToken(token: string): Promise<void> {
    await this.store.setHFToken(token);
  }

  async clearHFToken(): Promise<void> {
    await this.store.clearHFToken();
  }

  async hasHFToken(): Promise<boolean> {
    return (await this.store.resolveHFToken()) !== null;
  }

  private async buildLaunchRequest(variantId: string) {
    const variant = this.store.getVariant(variantId);
    if (!this.store.isInstalled(variant.id)) {
      throw new Error(
        `${variant.name} isn't downloaded yet. Click Download below to install it locally.`,
      );
    }

    const hw = this.lastHardwareReport ?? (await this.probeHardware(variant.id)).report;
    const policy = evaluateHardwarePolicy(hw, variant);
    if (!policy.supported) {
      throw new Error(policy.reason);
    }

    const baseVariant = isOverlayVariant(variant)
      ? getBaseVariant(variant, this.store.catalog)
      : variant;

    const maxClamp = resolveVariantModelFamily(variant) === "qwen4-35b-a3b" ? 1_048_576 : 65536;
    const override = this.getContextOverride?.() ?? 0;
    const ctxTokens =
      Number.isFinite(override) && override > 0
        ? Math.max(4096, Math.min(maxClamp, Math.round(override)))
        : policy.recommendedCtx;

    const dsparkEnabled = this.getDsparkEnabled?.() ?? true;
    const hasDspark = this.store.hasCompanionFile();

    return {
      variantId: variant.id,
      modelPath: this.store.weightsPath(baseVariant),
      loraPath: isOverlayVariant(variant) ? this.store.weightsPath(variant) : null,
      ctxTokens,
      dsparkEnabled,
      dsparkMtpPath: hasDspark ? this.store.companionPath() : null,
    };
  }

  async ensureServerReady(
    variantId: string = this.activeVariantId,
  ): Promise<PsionicSupervisorSnapshot> {
    const req = await this.buildLaunchRequest(variantId);
    return await this.supervisor.ensureReady(req);
  }

  async prewarm(variantId: string = this.activeVariantId): Promise<void> {
    try {
      const req = await this.buildLaunchRequest(variantId);
      this.supervisor.prewarm(req);
    } catch (err) {
      if (!this.runtimeDisposed) {
        this.runtime.runFork(
          Effect.logDebug("PsionicLocalModelManager.prewarm skipped", {
            variantId,
            reason: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    }
  }

  async restartForVariant(variantId: string): Promise<PsionicSupervisorSnapshot> {
    this.setActiveVariantId(variantId);
    const req = await this.buildLaunchRequest(variantId);
    return await this.supervisor.restartForVariantChange(req);
  }

  async stopServer(): Promise<void> {
    await this.supervisor.stop();
  }

  async dispose(): Promise<void> {
    if (this.runtimeDisposed) return;
    await this.runtime.runPromise(this.disposeEffect());
    this.runtimeDisposed = true;
    await this.runtime.dispose().catch(() => undefined);
  }

  /** Effect v4 traced methods (#14499). */
  readonly downloadEffect = Effect.fn("PsionicLocalModelManager.download")(
    function* (
      this: PsionicLocalModelManager,
      variantId: string = this.activeVariantId,
    ): Effect.fn.Return<PsionicManifest, PsionicStoreError> {
      return yield* downloadVariantEffect(this.store, variantId);
    },
  );

  readonly verifyEffect = Effect.fn("PsionicLocalModelManager.verify")(
    function* (
      this: PsionicLocalModelManager,
      variantId: string = this.activeVariantId,
    ): Effect.fn.Return<PsionicManifest, PsionicStoreError> {
      return yield* verifyVariantEffect(this.store, variantId);
    },
  );

  readonly ensureServerReadyEffect = Effect.fn("PsionicLocalModelManager.ensureServerReady")(
    function* (
      this: PsionicLocalModelManager,
      variantId: string = this.activeVariantId,
    ): Effect.fn.Return<PsionicSupervisorSnapshot, SidecarSpawnError> {
      return yield* Effect.tryPromise({
        try: () => this.ensureServerReady(variantId),
        catch: (err) =>
          new SidecarSpawnError({
            sidecarName: "psionic-inkling-serve",
            command: "psionic-inkling-serve",
            message: err instanceof Error ? err.message : String(err),
            cause: err,
          }),
      });
    },
  );

  readonly deleteVariantEffect = Effect.fn("PsionicLocalModelManager.deleteVariant")(
    function* (
      this: PsionicLocalModelManager,
      variantId: string = this.activeVariantId,
      opts: Pick<DeleteVariantOptions, "isTurnActive"> = {},
    ): Effect.fn.Return<void, PsionicStoreError> {
      return yield* Effect.tryPromise({
        try: () => this.deleteVariant(variantId, opts),
        catch: (err) => classifyPsionicStoreError(variantId, err),
      });
    },
  );

  readonly probeHardwareEffect = Effect.fn("PsionicLocalModelManager.probeHardware")(
    function* (
      this: PsionicLocalModelManager,
      variantId?: string,
    ): Effect.fn.Return<PsionicHardwareProbeResult, ModelDownloadError> {
      return yield* Effect.tryPromise({
        try: () => this.probeHardware(variantId),
        catch: (err) =>
          new ModelDownloadError({
            variantId: variantId ?? this.activeVariantId,
            message: err instanceof Error ? err.message : String(err),
            cause: err,
          }),
      });
    },
  );

  readonly disposeEffect = Effect.fn("PsionicLocalModelManager.dispose")(function* (
    this: PsionicLocalModelManager,
  ) {
    yield* cancelStoreDownloadEffect(this.store);
    yield* this.supervisor.stopEffect();
    this.removeAllListeners();
  });
}

export class PsionicLocalModelManagerService extends Context.Service<
  PsionicLocalModelManagerService,
  PsionicLocalModelManager
>()("@openagentsinc/agent/PsionicLocalModelManagerService") {}

/**
 * Builds a scoped Effect `Layer` providing `PsionicLocalModelManagerService`.
 * Automatically cancels downloads and terminates the owned supervisor on `Scope` close.
 */
export const makePsionicLocalModelManagerLayer = (
  opts: PsionicManagerOptions = {},
): Layer.Layer<PsionicLocalModelManagerService> =>
  Layer.effect(
    PsionicLocalModelManagerService,
    Effect.acquireRelease(
      Effect.sync(() => new PsionicLocalModelManager(opts)),
      (manager) => manager.disposeEffect(),
    ),
  );
