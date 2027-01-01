import os from "node:os";
import type {
  AcpAgentDescriptor,
  PsionicLocalModelActionResult,
  PsionicLocalModelEntry,
  PsionicLocalModelId,
  PsionicLocalModelsSnapshot,
  PsionicModelDownloadSnapshot,
} from "@openagentsinc/app-contracts";
import {
  deleteManagedLocalModel,
  inspectLocalModelsCatalog,
  loadManagedLocalModel,
  pauseBackgroundModelDownload,
  redownloadManagedLocalModel,
  startBackgroundModelPackDownload,
  startBackgroundPq4aLoraUpgrade,
  subscribeModelDownloadUpdates,
  unloadManagedLocalModel,
  type ActiveModelDownloadSnapshot,
  type LocalModelsCatalogSnapshot,
  type ManagedModelId,
} from "@openagentsinc/psionic-code/model-manager";
import { resolveBundledPsionicBinDir } from "./acp/specs.ts";

const VALID_PSIONIC_LOCAL_MODEL_IDS = new Set<string>([
  "local/pq4a",
  "local/mistral-5-nano",
  "local/muse-glimmer-1.5",
]);

export function parsePsionicLocalModelId(raw: unknown): PsionicLocalModelId | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return VALID_PSIONIC_LOCAL_MODEL_IDS.has(trimmed) ? (trimmed as PsionicLocalModelId) : null;
}

function toDownloadSnapshot(snap: ActiveModelDownloadSnapshot): PsionicModelDownloadSnapshot {
  return {
    targetId: snap.targetId,
    kind: snap.kind,
    phase: snap.phase,
    itemLabel: snap.itemLabel,
    itemIndex: snap.itemIndex,
    itemTotal: snap.itemTotal,
    downloadedBytes: snap.downloadedBytes,
    totalBytes: snap.totalBytes,
    bytesPerSec: snap.bytesPerSec,
    ...(snap.source !== undefined ? { source: snap.source } : {}),
    ...(snap.errorMessage !== undefined ? { errorMessage: snap.errorMessage } : {}),
  };
}

function toPublicCatalogSnapshot(catalog: LocalModelsCatalogSnapshot): PsionicLocalModelsSnapshot {
  const models: PsionicLocalModelEntry[] = catalog.models.map((m) => ({
    id: m.id,
    packId: m.packId,
    displayName: m.displayName,
    shortName: m.shortName,
    architectureSummary: m.architectureSummary,
    port: m.port,
    provider: m.provider,
    state: m.state,
    isActiveInSession: m.isActiveInSession,
    binaryReady: m.binaryReady,
    ...(m.checkpoint ? { checkpoint: { ...m.checkpoint } } : {}),
    disk: { ...m.disk },
    hardwareFit: { ...m.hardwareFit },
    ...(m.activeDownload ? { activeDownload: toDownloadSnapshot(m.activeDownload) } : {}),
  }));
  return {
    hardwareSummary: catalog.hardwareSummary,
    freeDiskBytes: catalog.freeDiskBytes,
    models,
  };
}

export interface DesktopPsionicModelsServiceOptions {
  readonly homeDir?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly onRefreshAgents?: (() => Promise<readonly AcpAgentDescriptor[]>) | undefined;
  readonly onDownloadProgress?: ((progress: PsionicModelDownloadSnapshot) => void) | undefined;
}

export class DesktopPsionicModelsService {
  readonly #homeDir: string;
  readonly #env: NodeJS.ProcessEnv;
  readonly #fetchImpl?: typeof fetch | undefined;
  readonly #onRefreshAgents?: (() => Promise<readonly AcpAgentDescriptor[]>) | undefined;
  readonly #unsubscribeUpdates: () => void;

  constructor(options: DesktopPsionicModelsServiceOptions = {}) {
    this.#homeDir = options.homeDir ?? os.homedir();
    const baseEnv = options.env ?? process.env;
    const bundledBinDir = resolveBundledPsionicBinDir({ env: baseEnv });
    this.#env =
      bundledBinDir && !baseEnv.OA_PSIONIC_BUNDLED_BIN_DIR
        ? { ...baseEnv, OA_PSIONIC_BUNDLED_BIN_DIR: bundledBinDir }
        : { ...baseEnv };
    this.#fetchImpl = options.fetchImpl;
    this.#onRefreshAgents = options.onRefreshAgents;
    this.#unsubscribeUpdates = subscribeModelDownloadUpdates((snap) => {
      options.onDownloadProgress?.(toDownloadSnapshot(snap));
    });
  }

  dispose(): void {
    this.#unsubscribeUpdates();
  }

  async listModels(): Promise<PsionicLocalModelsSnapshot> {
    const catalog = await inspectLocalModelsCatalog({
      homeDir: this.#homeDir,
      env: this.#env,
      ...(this.#fetchImpl ? { fetchImpl: this.#fetchImpl } : {}),
    });
    return toPublicCatalogSnapshot(catalog);
  }

  async startDownload(rawModelId: unknown): Promise<PsionicLocalModelActionResult> {
    const modelId = parsePsionicLocalModelId(rawModelId);
    if (!modelId) {
      return {
        ok: false,
        modelId: String(rawModelId ?? ""),
        message: "Unsupported Psionic local model ID.",
        error: "Unsupported Psionic local model ID.",
      };
    }

    try {
      startBackgroundModelPackDownload(modelId as ManagedModelId, {
        homeDir: this.#homeDir,
        env: this.#env,
        ...(this.#fetchImpl ? { fetchImpl: this.#fetchImpl } : {}),
        onCompleted: async () => {
          await this.#onRefreshAgents?.().catch(() => undefined);
        },
      });
      const snapshot = await this.listModels();
      return {
        ok: true,
        modelId,
        message: `Started downloading ${modelId}.`,
        snapshot,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        modelId,
        message: msg,
        error: msg,
      };
    }
  }

  async pauseDownload(rawModelId: unknown): Promise<PsionicLocalModelActionResult> {
    const modelId = parsePsionicLocalModelId(rawModelId);
    if (!modelId) {
      return {
        ok: false,
        modelId: String(rawModelId ?? ""),
        message: "Unsupported Psionic local model ID.",
        error: "Unsupported Psionic local model ID.",
      };
    }
    const paused = pauseBackgroundModelDownload(modelId as ManagedModelId);
    const snapshot = await this.listModels();
    return {
      ok: true,
      modelId,
      message: paused
        ? `Paused download for ${modelId}. Partial files were kept so you can resume anytime.`
        : `No active download for ${modelId}.`,
      snapshot,
    };
  }

  async loadModel(rawModelId: unknown): Promise<PsionicLocalModelActionResult> {
    const modelId = parsePsionicLocalModelId(rawModelId);
    if (!modelId) {
      return {
        ok: false,
        modelId: String(rawModelId ?? ""),
        message: "Unsupported Psionic local model ID.",
        error: "Unsupported Psionic local model ID.",
      };
    }
    try {
      await loadManagedLocalModel(modelId as ManagedModelId, {
        homeDir: this.#homeDir,
        env: this.#env,
        ...(this.#fetchImpl ? { fetchImpl: this.#fetchImpl } : {}),
      });
      const [snapshot, agents] = await Promise.all([
        this.listModels(),
        this.#onRefreshAgents ? this.#onRefreshAgents().catch(() => undefined) : Promise.resolve(undefined),
      ]);
      return {
        ok: true,
        modelId,
        message: `${modelId} is loaded and ready.`,
        snapshot,
        ...(agents ? { agents } : {}),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        modelId,
        message: msg,
        error: msg,
        snapshot: await this.listModels().catch(() => undefined),
      };
    }
  }

  async unloadModel(rawModelId: unknown): Promise<PsionicLocalModelActionResult> {
    const modelId = parsePsionicLocalModelId(rawModelId);
    if (!modelId) {
      return {
        ok: false,
        modelId: String(rawModelId ?? ""),
        message: "Unsupported Psionic local model ID.",
        error: "Unsupported Psionic local model ID.",
      };
    }
    try {
      await unloadManagedLocalModel(modelId as ManagedModelId, {
        homeDir: this.#homeDir,
        ...(this.#fetchImpl ? { fetchImpl: this.#fetchImpl } : {}),
      });
      const [snapshot, agents] = await Promise.all([
        this.listModels(),
        this.#onRefreshAgents ? this.#onRefreshAgents().catch(() => undefined) : Promise.resolve(undefined),
      ]);
      return {
        ok: true,
        modelId,
        message: `Unloaded ${modelId} from memory.`,
        snapshot,
        ...(agents ? { agents } : {}),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        modelId,
        message: msg,
        error: msg,
      };
    }
  }

  async upgradeModel(rawModelId: unknown): Promise<PsionicLocalModelActionResult> {
    const modelId = parsePsionicLocalModelId(rawModelId);
    if (modelId !== "local/pq4a") {
      return {
        ok: false,
        modelId: String(rawModelId ?? ""),
        message: "Checkpoint upgrade is currently only supported for local/pq4a.",
        error: "Checkpoint upgrade is currently only supported for local/pq4a.",
      };
    }
    try {
      startBackgroundPq4aLoraUpgrade({
        homeDir: this.#homeDir,
        ...(this.#fetchImpl ? { fetchImpl: this.#fetchImpl } : {}),
        onCompleted: async () => {
          await this.#onRefreshAgents?.().catch(() => undefined);
        },
      });
      const snapshot = await this.listModels();
      return {
        ok: true,
        modelId,
        message: "Started PQ4A 1217 checkpoint upgrade.",
        snapshot,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        modelId,
        message: msg,
        error: msg,
      };
    }
  }

  async redownloadModel(
    rawModelId: unknown,
    options?: { readonly cleanAll?: boolean | undefined },
  ): Promise<PsionicLocalModelActionResult> {
    const modelId = parsePsionicLocalModelId(rawModelId);
    if (!modelId) {
      return {
        ok: false,
        modelId: String(rawModelId ?? ""),
        message: "Unsupported Psionic local model ID.",
        error: "Unsupported Psionic local model ID.",
      };
    }
    try {
      await redownloadManagedLocalModel(modelId as ManagedModelId, {
        homeDir: this.#homeDir,
        env: this.#env,
        ...(this.#fetchImpl ? { fetchImpl: this.#fetchImpl } : {}),
        cleanAll: options?.cleanAll === true,
        onCompleted: async () => {
          await this.#onRefreshAgents?.().catch(() => undefined);
        },
      });
      const snapshot = await this.listModels();
      return {
        ok: true,
        modelId,
        message: `Re-verifying and syncing ${modelId}.`,
        snapshot,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        modelId,
        message: msg,
        error: msg,
      };
    }
  }

  async deleteModel(rawModelId: unknown): Promise<PsionicLocalModelActionResult> {
    const modelId = parsePsionicLocalModelId(rawModelId);
    if (!modelId) {
      return {
        ok: false,
        modelId: String(rawModelId ?? ""),
        message: "Unsupported Psionic local model ID.",
        error: "Unsupported Psionic local model ID.",
      };
    }
    try {
      await deleteManagedLocalModel(modelId as ManagedModelId, {
        homeDir: this.#homeDir,
        ...(this.#fetchImpl ? { fetchImpl: this.#fetchImpl } : {}),
      });
      const [snapshot, agents] = await Promise.all([
        this.listModels(),
        this.#onRefreshAgents ? this.#onRefreshAgents().catch(() => undefined) : Promise.resolve(undefined),
      ]);
      return {
        ok: true,
        modelId,
        message: `Removed local files for ${modelId}.`,
        snapshot,
        ...(agents ? { agents } : {}),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        modelId,
        message: msg,
        error: msg,
      };
    }
  }
}
