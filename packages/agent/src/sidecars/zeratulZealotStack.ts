/**
 * Zeratul System One (`psionic-zealot-gate-serve` + `zealot-gate-96m-q8-v1` + 5× `ZCT1` v2 cartridges)
 * disk inspector, non-blocking background downloader, and loopback auto-boot supervisor.
 */
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  ensurePsionicReleaseBinaries,
  resolveBundledPsionicBinDirs,
  resolveZealotGateServeBinaryPath,
} from "./binaryResolver.ts";
import {
  ZEALOT_BPE_32K_COMPANION,
  ZEALOT_CARTRIDGES_V2_COMPANIONS,
  ZEALOT_GATE_96M_Q8_V1_VARIANT,
  ZEALOT_GATE_MODEL_DIR_NAME,
  type PsionicCompanionFile,
} from "./catalog.ts";
import {
  ZEALOT_SYSTEM_ONE_PACK,
  buildPlannedPack,
  type PlannedLocalModelPack,
} from "./modelPacks.ts";
import { PsionicModelStore, type PsionicDownloadProgress } from "./store.ts";
import { resolveSwarmBinaryPath } from "./swarmSeedManager.ts";

const LOOPBACK_IPV4 = ["127", "0", "0", "1"].join(".");
export const DEFAULT_ZEALOT_GATE_PORT = 8094;

export interface VerifiedZealotCartridgeOnDisk {
  readonly id: string;
  readonly fileName: string;
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly verified: boolean;
}

export interface ZeratulZealotDiskInspection {
  readonly modelsRootDir: string;
  readonly modelDir: string;
  readonly binaryPath: string | null;
  readonly trunkPath: string | null;
  readonly trunkSha256: string | null;
  readonly tokenizerPath: string | null;
  readonly tokenizerSha256: string | null;
  readonly cartridges: readonly VerifiedZealotCartridgeOnDisk[];
  readonly missingItems: readonly string[];
  readonly allArtifactsReady: boolean;
  readonly trunkReady: boolean;
}

export interface ZeratulStackReadyResult {
  readonly state: "ready" | "zealot-gate-only" | "downloading" | "layer1-fallback";
  readonly baseUrl: string | null;
  readonly port: number | null;
  readonly disk: ZeratulZealotDiskInspection;
  readonly downloadInFlight: boolean;
  readonly statusMessage?: string | undefined;
  readonly backgroundPromise?: Promise<ZeratulStackReadyResult> | undefined;
}

export interface EnsureZeratulStackReadyOptions {
  readonly homeDir?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly preferredPort?: number | undefined;
  readonly autoDownload?: boolean | undefined;
  readonly autoSpawnServer?: boolean | undefined;
  readonly awaitDownload?: boolean | undefined;
  readonly startupTimeoutMs?: number | undefined;
  readonly onProgress?: ((message: string) => void) | undefined;
}

const shaMemo = new Map<
  string,
  { readonly mtimeMs: number; readonly size: number; readonly sha256: string }
>();

function computeSmallFileSha256Sync(filePath: string, maxBytes = 256 * 1024 * 1024): string | null {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size <= 0 || st.size > maxBytes) return null;
    const hit = shaMemo.get(filePath);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
      return hit.sha256;
    }
    const sha256 = crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
    shaMemo.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, sha256 });
    return sha256;
  } catch {
    return null;
  }
}

export function buildLoopbackZealotBaseUrl(port: number = DEFAULT_ZEALOT_GATE_PORT): string {
  return `http://${LOOPBACK_IPV4}:${port}`;
}

export function resolveExistingZealotCartridgePath(
  modelsRootDir: string,
  companion: PsionicCompanionFile,
): string | null {
  const candidates = [
    path.join(modelsRootDir, ZEALOT_GATE_MODEL_DIR_NAME, "cartridges-v2", companion.fileName),
    path.join(
      modelsRootDir,
      ZEALOT_GATE_MODEL_DIR_NAME,
      "cartridges-v2-psionic-native",
      companion.id,
      companion.fileName,
    ),
    path.join(
      modelsRootDir,
      ZEALOT_GATE_MODEL_DIR_NAME,
      "cartridges-v2-psionic-native",
      companion.fileName,
    ),
  ];
  for (const candidate of candidates) {
    try {
      const st = fs.statSync(candidate);
      if (st.isFile() && st.size === companion.expectedBytes) {
        return candidate;
      }
    } catch {
      // continue
    }
  }
  return null;
}

export function inspectZeratulZealotStackOnDisk(opts: {
  readonly homeDir?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
} = {}): ZeratulZealotDiskInspection {
  const homeDir = opts.homeDir ?? os.homedir();
  const env = opts.env ?? process.env;
  const modelsRootDir =
    env["OA_PSIONIC_MODELS_DIR"]?.trim() || path.join(homeDir, ".openagents", "models");
  const modelDir = path.join(modelsRootDir, ZEALOT_GATE_MODEL_DIR_NAME);
  const bundledBinDirs = resolveBundledPsionicBinDirs({ env });
  const binaryPath =
    resolveZealotGateServeBinaryPath({
      homeDir,
      env,
      bundledBinDirs,
    }) ??
    (Boolean(env["OA_PSIONIC_MODELS_DIR"]?.trim()) && homeDir !== os.homedir()
      ? resolveZealotGateServeBinaryPath({
          homeDir: os.homedir(),
          env,
          bundledBinDirs,
        })
      : null);

  const missingItems: string[] = [];
  if (!binaryPath) {
    missingItems.push("psionic-zealot-gate-serve");
  }

  const trunkCandidate = path.join(modelDir, ZEALOT_GATE_96M_Q8_V1_VARIANT.fileName);
  let trunkPath: string | null = null;
  let trunkSha256: string | null = null;
  try {
    const st = fs.statSync(trunkCandidate);
    if (st.isFile() && st.size === ZEALOT_GATE_96M_Q8_V1_VARIANT.expectedBytes) {
      const sha = computeSmallFileSha256Sync(trunkCandidate);
      if (sha === ZEALOT_GATE_96M_Q8_V1_VARIANT.sha256) {
        trunkPath = trunkCandidate;
        trunkSha256 = sha;
      }
    }
  } catch {
    // missing
  }
  if (!trunkPath) {
    missingItems.push(ZEALOT_GATE_96M_Q8_V1_VARIANT.fileName);
  }

  const tokCandidate = path.join(modelDir, ZEALOT_BPE_32K_COMPANION.fileName);
  let tokenizerPath: string | null = null;
  let tokenizerSha256: string | null = null;
  try {
    const st = fs.statSync(tokCandidate);
    if (st.isFile() && st.size === ZEALOT_BPE_32K_COMPANION.expectedBytes) {
      const sha = computeSmallFileSha256Sync(tokCandidate);
      if (sha === ZEALOT_BPE_32K_COMPANION.sha256) {
        tokenizerPath = tokCandidate;
        tokenizerSha256 = sha;
      }
    }
  } catch {
    // missing
  }
  if (!tokenizerPath) {
    missingItems.push(ZEALOT_BPE_32K_COMPANION.fileName);
  }

  const cartridges: VerifiedZealotCartridgeOnDisk[] = [];
  for (const comp of ZEALOT_CARTRIDGES_V2_COMPANIONS) {
    const foundPath = resolveExistingZealotCartridgePath(modelsRootDir, comp);
    if (!foundPath) {
      missingItems.push(comp.fileName);
      continue;
    }
    const sha = computeSmallFileSha256Sync(foundPath);
    if (sha !== comp.sha256) {
      missingItems.push(comp.fileName);
      continue;
    }
    cartridges.push({
      id: comp.id,
      fileName: comp.fileName,
      path: foundPath,
      bytes: comp.expectedBytes,
      sha256: sha,
      verified: true,
    });
  }

  const trunkReady = Boolean(binaryPath && trunkPath && tokenizerPath);
  const allArtifactsReady = trunkReady && cartridges.length === ZEALOT_CARTRIDGES_V2_COMPANIONS.length;

  return {
    modelsRootDir,
    modelDir,
    binaryPath,
    trunkPath,
    trunkSha256,
    tokenizerPath,
    tokenizerSha256,
    cartridges,
    missingItems,
    allArtifactsReady,
    trunkReady,
  };
}

interface ManagedZealotProcess {
  readonly port: number;
  readonly baseUrl: string;
  readonly child: ChildProcess;
  readonly homeDir: string;
}

let managedZealotProcess: ManagedZealotProcess | null = null;
let lastResolvedZealotBaseUrl: string | null = null;
const inflightDownloadsByHome = new Map<string, Promise<ZeratulStackReadyResult>>();
let exitHookRegistered = false;

function registerManagedZealotExitHook(): void {
  if (exitHookRegistered) return;
  exitHookRegistered = true;
  process.once("exit", () => {
    if (managedZealotProcess && !managedZealotProcess.child.killed) {
      try {
        managedZealotProcess.child.kill("SIGTERM");
      } catch {
        // ignore exit cleanup error
      }
      managedZealotProcess = null;
    }
  });
}

export function getCachedZeratulZealotBaseUrl(): string | null {
  return lastResolvedZealotBaseUrl;
}

export async function stopManagedZealotGateServer(): Promise<void> {
  const proc = managedZealotProcess;
  managedZealotProcess = null;
  lastResolvedZealotBaseUrl = null;
  if (!proc || proc.child.killed) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      try {
        proc.child.kill("SIGKILL");
      } catch {
        // ignore
      }
      resolve();
    }, 1_000);
    timer.unref?.();
    proc.child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      proc.child.kill("SIGTERM");
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

async function probeZealotHealth(
  baseUrl: string,
  fetchImpl: typeof fetch,
  timeoutMs = 350,
): Promise<{ readonly healthy: boolean; readonly isZealot: boolean }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const res = await fetchImpl(`${baseUrl.replace(/\/+$/, "")}/health`, {
      method: "GET",
      signal: controller.signal,
    });
    if (!res.ok) return { healthy: false, isZealot: false };
    const text = await res.text();
    const lower = text.toLowerCase();
    const isZealot =
      lower.includes("zealot") || lower.includes("\"ok\":true") || lower.includes("\"status\":\"ok\"");
    return { healthy: true, isZealot };
  } catch {
    return { healthy: false, isZealot: false };
  } finally {
    clearTimeout(timer);
  }
}

async function allocateFreeLoopbackPort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, LOOPBACK_IPV4, () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : DEFAULT_ZEALOT_GATE_PORT;
      srv.close(() => resolve(port));
    });
  });
}

async function isTcpPortFree(port: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once("error", () => resolve(false));
    srv.listen(port, LOOPBACK_IPV4, () => {
      srv.close(() => resolve(true));
    });
  });
}

export function buildPlannedZealotSystemOnePack(): PlannedLocalModelPack {
  return buildPlannedPack(ZEALOT_SYSTEM_ONE_PACK, ZEALOT_GATE_96M_Q8_V1_VARIANT);
}

export async function downloadZealotSystemOneStack(opts: {
  readonly homeDir?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly onProgress?: ((message: string) => void) | undefined;
} = {}): Promise<ZeratulZealotDiskInspection> {
  const homeDir = opts.homeDir ?? os.homedir();
  const env = opts.env ?? process.env;
  const planned = buildPlannedZealotSystemOnePack();
  const totalMb = Math.max(1, Math.round(planned.totalBytes / (1024 * 1024)));

  opts.onProgress?.(`Downloading Zealot System One (${totalMb} MB)…`);

  const initialDisk = inspectZeratulZealotStackOnDisk({ homeDir, env });
  if (!initialDisk.binaryPath) {
    await ensurePsionicReleaseBinaries({
      homeDir,
      env,
      fetchImpl: opts.fetchImpl,
      onlyKernelKinds: [],
      onProgress: opts.onProgress,
    });
  }

  const swarmBinaryPath = resolveSwarmBinaryPath({ env });
  const store = new PsionicModelStore({
    homeDir,
    rootDir: initialDisk.modelsRootDir,
    env,
    ...(opts.fetchImpl ? { fetchFn: opts.fetchImpl } : {}),
    swarmBinaryPath,
  });

  const onStoreProgress = (p: PsionicDownloadProgress): void => {
    if (p.phase === "verifying") {
      opts.onProgress?.(`Verifying Zealot System One SHA-256 (${p.variantId})…`);
      return;
    }
    const doneMb = (p.downloadedBytes / (1024 * 1024)).toFixed(1);
    const expMb = Math.max(0.1, p.totalBytes / (1024 * 1024)).toFixed(1);
    opts.onProgress?.(`Downloading Zealot System One (${doneMb} / ${expMb} MB)…`);
  };
  store.on("progress", onStoreProgress);
  try {
    const baseStatus = store.getStatus(planned.baseVariant.id);
    if (!baseStatus.installed) {
      await store.download(planned.baseVariant.id);
    }
    for (const comp of planned.companions) {
      if (opts.signal?.aborted) {
        throw new Error("Zealot System One download aborted.");
      }
      const status = store.getCompanionStatus(comp);
      if (!status.installed || !status.verified) {
        await store.downloadCompanion(comp);
      }
    }
  } finally {
    store.off("progress", onStoreProgress);
  }

  shaMemo.clear();
  return inspectZeratulZealotStackOnDisk({ homeDir, env });
}

async function spawnOrAttachZealotGateServer(opts: {
  readonly disk: ZeratulZealotDiskInspection;
  readonly homeDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly fetchImpl: typeof fetch;
  readonly preferredPort: number;
  readonly startupTimeoutMs: number;
  readonly autoSpawnServer: boolean;
}): Promise<{ readonly baseUrl: string | null; readonly port: number | null }> {
  const explicitUrl =
    opts.env["PSIONIC_DECISION_URL"]?.trim() || opts.env["OA_ZEALOT_GATE_URL"]?.trim();
  if (explicitUrl) {
    const health = await probeZealotHealth(explicitUrl, opts.fetchImpl, 400);
    if (health.healthy) {
      lastResolvedZealotBaseUrl = explicitUrl.replace(/\/+$/, "");
      return { baseUrl: lastResolvedZealotBaseUrl, port: null };
    }
  }

  const preferredBaseUrl = buildLoopbackZealotBaseUrl(opts.preferredPort);
  const existingHealth = await probeZealotHealth(preferredBaseUrl, opts.fetchImpl, 350);
  if (existingHealth.healthy && existingHealth.isZealot) {
    lastResolvedZealotBaseUrl = preferredBaseUrl;
    return { baseUrl: preferredBaseUrl, port: opts.preferredPort };
  }

  if (
    managedZealotProcess &&
    !managedZealotProcess.child.killed &&
    managedZealotProcess.homeDir === opts.homeDir
  ) {
    const managedHealth = await probeZealotHealth(
      managedZealotProcess.baseUrl,
      opts.fetchImpl,
      350,
    );
    if (managedHealth.healthy) {
      lastResolvedZealotBaseUrl = managedZealotProcess.baseUrl;
      return { baseUrl: managedZealotProcess.baseUrl, port: managedZealotProcess.port };
    }
  }

  if (!opts.autoSpawnServer || !opts.disk.trunkReady || !opts.disk.binaryPath) {
    return { baseUrl: null, port: null };
  }

  const portFree = await isTcpPortFree(opts.preferredPort);
  const targetPort = portFree ? opts.preferredPort : await allocateFreeLoopbackPort();
  const targetBaseUrl = buildLoopbackZealotBaseUrl(targetPort);

  const cartridgesDir =
    opts.disk.cartridges.length > 0
      ? path.dirname(opts.disk.cartridges[0]!.path)
      : path.join(opts.disk.modelDir, "cartridges-v2");

  const configCandidate = path.join(opts.disk.modelDir, "config.json");
  const hasConfig = (() => {
    try {
      return fs.statSync(configCandidate).isFile();
    } catch {
      return false;
    }
  })();

  const spawnArgs = [
    "--model",
    opts.disk.trunkPath!,
    ...(hasConfig ? ["--config", configCandidate] : []),
    ...(opts.disk.tokenizerPath ? ["--bpe", opts.disk.tokenizerPath] : []),
    "--host",
    LOOPBACK_IPV4,
    "--port",
    String(targetPort),
  ];

  registerManagedZealotExitHook();
  const child = spawn(opts.disk.binaryPath, spawnArgs, {
    stdio: "ignore",
    detached: false,
    env: {
      ...opts.env,
      ZEALOT_MODEL_DIR: opts.disk.modelDir,
      ZEALOT_CARTRIDGES_DIR: cartridgesDir,
    },
  });
  child.unref?.();
  managedZealotProcess = {
    port: targetPort,
    baseUrl: targetBaseUrl,
    child,
    homeDir: opts.homeDir,
  };

  const deadline = Date.now() + Math.max(250, opts.startupTimeoutMs);
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      break;
    }
    const probe = await probeZealotHealth(targetBaseUrl, opts.fetchImpl, 250);
    if (probe.healthy) {
      lastResolvedZealotBaseUrl = targetBaseUrl;
      return { baseUrl: targetBaseUrl, port: targetPort };
    }
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, 60);
      t.unref?.();
    });
  }

  return { baseUrl: null, port: null };
}

/**
 * Ensures the local Zealot System One stack (`psionic-zealot-gate-serve` + `.zq8` + `.zbpe`
 * + 5× `ZCT1` v2 cartridges) is verified on disk and listening on loopback.
 *
 * Non-blocking by default (`awaitDownload = false`): if artifacts are missing, starts a
 * deduplicated background resumable download and returns `"downloading"` or `"layer1-fallback"`
 * immediately so Zeratul never blocks chat startup, hot-attaching Zealot once `/health` returns `200`.
 */
export async function ensureZeratulStackReady(
  options: EnsureZeratulStackReadyOptions = {},
): Promise<ZeratulStackReadyResult> {
  const homeDir = options.homeDir ?? os.homedir();
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const preferredPort = options.preferredPort ?? DEFAULT_ZEALOT_GATE_PORT;
  const autoDownload =
    options.autoDownload ??
    (env["PSIONIC_OFFLINE"] !== "1" && env["PSIONIC_DISABLE_ZEALOT_AUTODOWNLOAD"] !== "1");
  const autoSpawnServer = options.autoSpawnServer ?? true;
  const startupTimeoutMs = options.startupTimeoutMs ?? 3_500;

  const disk = inspectZeratulZealotStackOnDisk({ homeDir, env });

  // Fast path: if trunk is already on disk, boot/attach immediately!
  if (disk.trunkReady) {
    const server = await spawnOrAttachZealotGateServer({
      disk,
      homeDir,
      env,
      fetchImpl,
      preferredPort,
      startupTimeoutMs,
      autoSpawnServer,
    });

    // If trunk is ready on disk, but one or more ZCT1 cartridges are missing, fetch missing cartridges in background
    let bgPromise: Promise<ZeratulStackReadyResult> | undefined;
    if (!disk.allArtifactsReady && autoDownload) {
      bgPromise = startBackgroundZealotProvision({
        homeDir,
        env,
        fetchImpl,
        preferredPort,
        autoSpawnServer,
        startupTimeoutMs,
        onProgress: options.onProgress,
      });
      if (options.awaitDownload) {
        return bgPromise;
      }
    }

    if (server.baseUrl) {
      return {
        state: disk.allArtifactsReady ? "ready" : "zealot-gate-only",
        baseUrl: server.baseUrl,
        port: server.port,
        disk,
        downloadInFlight: Boolean(bgPromise),
        ...(bgPromise ? { backgroundPromise: bgPromise } : {}),
      };
    }
  }

  // Even without local files in `homeDir` (e.g. external server already listening), check preferred/explicit port
  const attachedExternal = await spawnOrAttachZealotGateServer({
    disk,
    homeDir,
    env,
    fetchImpl,
    preferredPort,
    startupTimeoutMs: 300,
    autoSpawnServer: false,
  });
  if (attachedExternal.baseUrl && !autoDownload) {
    return {
      state: disk.allArtifactsReady ? "ready" : "zealot-gate-only",
      baseUrl: attachedExternal.baseUrl,
      port: attachedExternal.port,
      disk,
      downloadInFlight: false,
    };
  }

  if (!autoDownload) {
    return {
      state: "layer1-fallback",
      baseUrl: attachedExternal.baseUrl,
      port: attachedExternal.port,
      disk,
      downloadInFlight: false,
      statusMessage: `Zealot offline (${disk.missingItems.join(", ")}); running Layer-1 + crafted context`,
    };
  }

  const bg = startBackgroundZealotProvision({
    homeDir,
    env,
    fetchImpl,
    preferredPort,
    autoSpawnServer,
    startupTimeoutMs,
    onProgress: options.onProgress,
  });

  if (options.awaitDownload) {
    return bg;
  }

  return {
    state: "downloading",
    baseUrl: attachedExternal.baseUrl,
    port: attachedExternal.port,
    disk,
    downloadInFlight: true,
    statusMessage: "Downloading Zealot System One (104 MB)…",
    backgroundPromise: bg,
  };
}

function startBackgroundZealotProvision(opts: {
  readonly homeDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly fetchImpl: typeof fetch;
  readonly preferredPort: number;
  readonly autoSpawnServer: boolean;
  readonly startupTimeoutMs: number;
  readonly onProgress?: ((message: string) => void) | undefined;
}): Promise<ZeratulStackReadyResult> {
  const key = path.resolve(opts.homeDir);
  const existing = inflightDownloadsByHome.get(key);
  if (existing) return existing;

  const task = (async (): Promise<ZeratulStackReadyResult> => {
    try {
      const updatedDisk = await downloadZealotSystemOneStack({
        homeDir: opts.homeDir,
        env: opts.env,
        fetchImpl: opts.fetchImpl,
        onProgress: opts.onProgress,
      });
      const server = await spawnOrAttachZealotGateServer({
        disk: updatedDisk,
        homeDir: opts.homeDir,
        env: opts.env,
        fetchImpl: opts.fetchImpl,
        preferredPort: opts.preferredPort,
        startupTimeoutMs: opts.startupTimeoutMs,
        autoSpawnServer: opts.autoSpawnServer,
      });
      if (server.baseUrl) {
        opts.onProgress?.("Zealot System One ready");
        return {
          state: updatedDisk.allArtifactsReady ? "ready" : "zealot-gate-only",
          baseUrl: server.baseUrl,
          port: server.port,
          disk: updatedDisk,
          downloadInFlight: false,
        };
      }
      return {
        state: "layer1-fallback",
        baseUrl: null,
        port: null,
        disk: updatedDisk,
        downloadInFlight: false,
        statusMessage: "Zealot downloaded; server offline (using Layer-1 + crafted context)",
      };
    } catch (err) {
      const fallbackDisk = inspectZeratulZealotStackOnDisk({
        homeDir: opts.homeDir,
        env: opts.env,
      });
      const msg = err instanceof Error ? err.message : String(err);
      return {
        state: "layer1-fallback",
        baseUrl: null,
        port: null,
        disk: fallbackDisk,
        downloadInFlight: false,
        statusMessage: `Zealot unavailable (${msg}); using Layer-1 + crafted context`,
      };
    } finally {
      inflightDownloadsByHome.delete(key);
    }
  })();

  inflightDownloadsByHome.set(key, task);
  return task;
}
