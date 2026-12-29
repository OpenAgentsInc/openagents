/**
 * Zeratul System 1.5 Dragoon (`psionic-dragoon-serve` + `oa.dragoon.compact-300m.v3.q8.dq8`
 * + `oa.dragoon.apply-300m.v2.q8.dq8` + `zealot-bpe-32k.zbpe`) disk inspector and loopback
 * auto-boot supervisor (`:8095`).
 *
 * Lightweight (~305 MB active RSS, CPU/Accelerate DQ8 FeQ8 — never touches
 * `/tmp/psionic-metal-heavy.lock`) so Dragoon loads alongside Zealot (`:8094`)
 * even when local S2 PQ4A (`:8093`) is contested or falls back to Cloud PQ4A.
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  resolveBundledPsionicBinDirs,
  resolveDragoonServeBinaryPath,
} from "./binaryResolver.ts";
import {
  ZEALOT_BPE_32K_COMPANION,
  ZEALOT_GATE_MODEL_DIR_NAME,
} from "./catalog.ts";

const LOOPBACK_IPV4 = ["127", "0", "0", "1"].join(".");
export const DEFAULT_DRAGOON_SERVE_PORT = 8095;

export const DRAGOON_COMPACT_300M_V64_DIR = "dragoon-compact-300m-v6.4-servealigned-2048ctx";
export const DRAGOON_COMPACT_300M_V64_FILE = "oa.dragoon.compact-300m.v6.4-servealigned-2048ctx.q8.dq8";
export const DRAGOON_COMPACT_300M_V62_DIR = "dragoon-compact-300m-v6.2-2048ctx";
export const DRAGOON_COMPACT_300M_V62_FILE = "oa.dragoon.compact-300m.v6.2-2048ctx.q8.dq8";
export const DRAGOON_COMPACT_300M_V51_DIR = "dragoon-compact-300m-v5.1-clean";
export const DRAGOON_COMPACT_300M_V51_FILE = "oa.dragoon.compact-300m.v5.1-clean.q8.dq8";
export const DRAGOON_COMPACT_300M_V4_DIR = "dragoon-compact-300m-q8-v4";
export const DRAGOON_COMPACT_300M_V4_FILE = "oa.dragoon.compact-300m.v4.q8.dq8";
export const DRAGOON_COMPACT_300M_DIR = "dragoon-compact-300m-q8-v3";
export const DRAGOON_COMPACT_300M_FILE = "oa.dragoon.compact-300m.v3.q8.dq8";

export const DRAGOON_APPLY_300M_V48_DIR = "dragoon-apply-300m-v4.8-r22-2048ctx";
export const DRAGOON_APPLY_300M_V48_FILE = "oa.dragoon.apply-300m.v4.8-r22-2048ctx.q8.dq8";
export const DRAGOON_APPLY_300M_V47_DIR = "dragoon-apply-300m-v4.7-cleanshort-2048ctx";
export const DRAGOON_APPLY_300M_V47_FILE = "oa.dragoon.apply-300m.v4.7-cleanshort-2048ctx.q8.dq8";
export const DRAGOON_APPLY_300M_V43_DIR = "dragoon-apply-300m-v4.3-2048ctx";
export const DRAGOON_APPLY_300M_V43_FILE = "oa.dragoon.apply-300m.v4.3-2048ctx.q8.dq8";
export const DRAGOON_APPLY_300M_V4_DIR = "dragoon-apply-300m-v4-2048ctx";
export const DRAGOON_APPLY_300M_V4_FILE = "oa.dragoon.apply-300m.v4-2048ctx.q8.dq8";
export const DRAGOON_APPLY_300M_DIR = "dragoon-apply-300m-q8-v2";
export const DRAGOON_APPLY_300M_FILE = "oa.dragoon.apply-300m.v2.q8.dq8";

export const DRAGOON_TASSADAR_300M_V70_DIR = "dragoon-tassadar-300m-v7.0-full48";
export const DRAGOON_TASSADAR_300M_V70_FILE = "oa.dragoon.tassadar-300m.v7.0-full48.q8.dq8";
export const DRAGOON_TASSADAR_300M_V68_DIR = "dragoon-tassadar-300m-v6.8-full40";
export const DRAGOON_TASSADAR_300M_V68_FILE = "oa.dragoon.tassadar-300m.v6.8-full40.q8.dq8";
export const DRAGOON_TASSADAR_300M_V66_DIR = "dragoon-tassadar-300m-v6.6-full32";
export const DRAGOON_TASSADAR_300M_V66_FILE = "oa.dragoon.tassadar-300m.v6.6-full32.q8.dq8";

export const DRAGOON_EVAL_300M_V2_DIR = "dragoon-eval-300m-v2-2048ctx";
export const DRAGOON_EVAL_300M_V2_FILE = "oa.dragoon.eval-300m.v2-2048ctx.q8.dq8";

export interface DragoonDiskInspection {
  readonly modelsRootDir: string;
  readonly binaryPath: string | null;
  readonly tokenizerPath: string | null;
  readonly compactModelPath: string | null;
  readonly applyModelPath: string | null;
  readonly tassadarModelPath?: string | null | undefined;
  readonly evalModelPath?: string | null | undefined;
  readonly anyModelReady: boolean;
  readonly allModelsReady: boolean;
  readonly missingItems: readonly string[];
}

export interface DragoonHealthProbe {
  readonly healthy: boolean;
  readonly isDragoon: boolean;
  readonly compactLoaded: boolean;
  readonly applyLoaded: boolean;
  readonly tassadarLoaded?: boolean | undefined;
  readonly evalLoaded?: boolean | undefined;
  readonly ffnWidth?: number | undefined;
  readonly rssMb?: number | undefined;
}

export interface DragoonStackReadyResult {
  readonly state: "ready" | "partial" | "unavailable";
  readonly baseUrl: string | null;
  readonly port: number | null;
  readonly compactLoaded: boolean;
  readonly applyLoaded: boolean;
  readonly tassadarLoaded?: boolean | undefined;
  readonly evalLoaded?: boolean | undefined;
  readonly disk: DragoonDiskInspection;
  readonly statusMessage?: string | undefined;
}

export interface EnsureDragoonStackReadyOptions {
  readonly homeDir?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly preferredPort?: number | undefined;
  readonly autoSpawnServer?: boolean | undefined;
  readonly startupTimeoutMs?: number | undefined;
  readonly onProgress?: ((message: string) => void) | undefined;
}

export function buildLoopbackDragoonBaseUrl(port: number = DEFAULT_DRAGOON_SERVE_PORT): string {
  return `http://${LOOPBACK_IPV4}:${port}`;
}

function existingFilePath(candidate: string): string | null {
  try {
    const st = fs.statSync(candidate);
    if (st.isFile() && st.size > 0) return candidate;
  } catch {
    // missing
  }
  return null;
}

export function inspectDragoonStackOnDisk(opts: {
  readonly homeDir?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
} = {}): DragoonDiskInspection {
  const homeDir = opts.homeDir ?? os.homedir();
  const env = opts.env ?? process.env;
  const modelsRootDir =
    env["OA_PSIONIC_MODELS_DIR"]?.trim() || path.join(homeDir, ".openagents", "models");
  const bundledBinDirs = resolveBundledPsionicBinDirs({ env });
  const binaryPath =
    resolveDragoonServeBinaryPath({
      homeDir,
      env,
      bundledBinDirs,
    }) ??
    (Boolean(env["OA_PSIONIC_MODELS_DIR"]?.trim()) && homeDir !== os.homedir()
      ? resolveDragoonServeBinaryPath({
          homeDir: os.homedir(),
          env,
          bundledBinDirs,
        })
      : null);

  const tokenizerPath =
    existingFilePath(path.join(modelsRootDir, ZEALOT_GATE_MODEL_DIR_NAME, ZEALOT_BPE_32K_COMPANION.fileName)) ??
    existingFilePath(path.join(modelsRootDir, "zealot-bpe-32k", ZEALOT_BPE_32K_COMPANION.fileName));

  const allowExperimentalV62 = env["OA_DRAGOON_ENABLE_EXPERIMENTAL_V62"] === "1";
  const allowExperimentalV43 = env["OA_DRAGOON_ENABLE_EXPERIMENTAL_V43"] === "1";

  const compactModelPath =
    existingFilePath(
      path.join(modelsRootDir, DRAGOON_COMPACT_300M_V64_DIR, DRAGOON_COMPACT_300M_V64_FILE),
    ) ??
    (allowExperimentalV62
      ? existingFilePath(
          path.join(modelsRootDir, DRAGOON_COMPACT_300M_V62_DIR, DRAGOON_COMPACT_300M_V62_FILE),
        )
      : null) ??
    existingFilePath(
      path.join(modelsRootDir, DRAGOON_COMPACT_300M_V51_DIR, DRAGOON_COMPACT_300M_V51_FILE),
    ) ??
    existingFilePath(
      path.join(modelsRootDir, DRAGOON_COMPACT_300M_V4_DIR, DRAGOON_COMPACT_300M_V4_FILE),
    ) ??
    existingFilePath(
      path.join(modelsRootDir, DRAGOON_COMPACT_300M_DIR, DRAGOON_COMPACT_300M_FILE),
    );
  const applyModelPath =
    existingFilePath(
      path.join(modelsRootDir, DRAGOON_APPLY_300M_V48_DIR, DRAGOON_APPLY_300M_V48_FILE),
    ) ??
    existingFilePath(
      path.join(modelsRootDir, DRAGOON_APPLY_300M_V47_DIR, DRAGOON_APPLY_300M_V47_FILE),
    ) ??
    (allowExperimentalV43
      ? existingFilePath(
          path.join(modelsRootDir, DRAGOON_APPLY_300M_V43_DIR, DRAGOON_APPLY_300M_V43_FILE),
        )
      : null) ??
    existingFilePath(
      path.join(modelsRootDir, DRAGOON_APPLY_300M_V4_DIR, DRAGOON_APPLY_300M_V4_FILE),
    ) ??
    existingFilePath(
      path.join(modelsRootDir, DRAGOON_APPLY_300M_DIR, DRAGOON_APPLY_300M_FILE),
    );
  const tassadarModelPath =
    existingFilePath(
      path.join(modelsRootDir, DRAGOON_TASSADAR_300M_V70_DIR, DRAGOON_TASSADAR_300M_V70_FILE),
    ) ??
    existingFilePath(
      path.join(modelsRootDir, DRAGOON_TASSADAR_300M_V68_DIR, DRAGOON_TASSADAR_300M_V68_FILE),
    ) ??
    existingFilePath(
      path.join(modelsRootDir, DRAGOON_TASSADAR_300M_V66_DIR, DRAGOON_TASSADAR_300M_V66_FILE),
    );
  const evalModelPath = existingFilePath(
    path.join(modelsRootDir, DRAGOON_EVAL_300M_V2_DIR, DRAGOON_EVAL_300M_V2_FILE),
  );

  const missingItems: string[] = [];
  if (!binaryPath) missingItems.push("psionic-dragoon-serve");
  if (!tokenizerPath) missingItems.push(ZEALOT_BPE_32K_COMPANION.fileName);
  if (!compactModelPath) missingItems.push(DRAGOON_COMPACT_300M_V64_FILE);
  if (!applyModelPath) missingItems.push(DRAGOON_APPLY_300M_V47_FILE);

  const anyModelReady = Boolean(
    binaryPath &&
      tokenizerPath &&
      (compactModelPath || applyModelPath || tassadarModelPath || evalModelPath),
  );
  const allModelsReady = Boolean(binaryPath && tokenizerPath && compactModelPath && applyModelPath);

  return {
    modelsRootDir,
    binaryPath,
    tokenizerPath,
    compactModelPath,
    applyModelPath,
    ...(tassadarModelPath !== null ? { tassadarModelPath } : {}),
    evalModelPath,
    anyModelReady,
    allModelsReady,
    missingItems,
  };
}

interface ManagedDragoonProcess {
  readonly port: number;
  readonly baseUrl: string;
  readonly child: ChildProcess;
  readonly homeDir: string;
}

let managedDragoonProcess: ManagedDragoonProcess | null = null;
let lastResolvedDragoonBaseUrl: string | null = null;
let dragoonExitHookRegistered = false;

function registerManagedDragoonExitHook(): void {
  if (dragoonExitHookRegistered) return;
  dragoonExitHookRegistered = true;
  process.once("exit", () => {
    if (managedDragoonProcess && !managedDragoonProcess.child.killed) {
      try {
        managedDragoonProcess.child.kill("SIGTERM");
      } catch {
        // ignore exit cleanup error
      }
      managedDragoonProcess = null;
    }
  });
}

export function getCachedDragoonBaseUrl(): string | null {
  return lastResolvedDragoonBaseUrl;
}

export async function stopManagedDragoonServer(): Promise<void> {
  const proc = managedDragoonProcess;
  managedDragoonProcess = null;
  lastResolvedDragoonBaseUrl = null;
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

export async function probeDragoonHealth(
  baseUrl: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 350,
): Promise<DragoonHealthProbe> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const res = await fetchImpl(`${baseUrl.replace(/\/+$/, "")}/health`, {
      method: "GET",
      signal: controller.signal,
    });
    if (!res.ok) {
      return { healthy: false, isDragoon: false, compactLoaded: false, applyLoaded: false };
    }
    const raw = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!raw || raw["service"] !== "psionic-dragoon-serve") {
      return { healthy: false, isDragoon: false, compactLoaded: false, applyLoaded: false };
    }
    const models =
      typeof raw["models"] === "object" && raw["models"] !== null
        ? (raw["models"] as Record<string, unknown>)
        : {};
    const compact =
      typeof models["compact"] === "object" && models["compact"] !== null
        ? (models["compact"] as Record<string, unknown>)
        : {};
    const apply =
      typeof models["apply"] === "object" && models["apply"] !== null
        ? (models["apply"] as Record<string, unknown>)
        : {};
    const tassadarModel =
      typeof models["tassadar"] === "object" && models["tassadar"] !== null
        ? (models["tassadar"] as Record<string, unknown>)
        : {};
    const evalModel =
      typeof models["eval"] === "object" && models["eval"] !== null
        ? (models["eval"] as Record<string, unknown>)
        : {};
    const compactLoaded = compact["loaded"] === true;
    const applyLoaded = apply["loaded"] === true;
    const tassadarLoaded = raw["tassadar"] === true || tassadarModel["loaded"] === true;
    const evalLoaded = raw["eval"] === true || evalModel["loaded"] === true;
    const ok = raw["ok"] === true || raw["status"] === "ok";
    return {
      healthy: ok,
      isDragoon: true,
      compactLoaded,
      applyLoaded,
      tassadarLoaded,
      evalLoaded,
      ...(typeof raw["ffnWidth"] === "number" ? { ffnWidth: raw["ffnWidth"] } : {}),
      ...(typeof raw["rssMb"] === "number" ? { rssMb: raw["rssMb"] } : {}),
    };
  } catch {
    return { healthy: false, isDragoon: false, compactLoaded: false, applyLoaded: false };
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
      const port = typeof addr === "object" && addr ? addr.port : DEFAULT_DRAGOON_SERVE_PORT;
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

/**
 * Ensures `psionic-dragoon-serve` (`compact-300m` + `apply-300m`) is attached or booted on loopback.
 * Never throws or blocks chat startup when Dragoon artifacts are not yet installed.
 */
export async function ensureDragoonStackReady(
  options: EnsureDragoonStackReadyOptions = {},
): Promise<DragoonStackReadyResult> {
  const homeDir = options.homeDir ?? os.homedir();
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const preferredPort = options.preferredPort ?? DEFAULT_DRAGOON_SERVE_PORT;
  const autoSpawnServer = options.autoSpawnServer ?? true;
  const startupTimeoutMs = options.startupTimeoutMs ?? 4_000;

  const disk = inspectDragoonStackOnDisk({ homeDir, env });

  const explicitUrl =
    env["PSIONIC_DRAGOON_URL"]?.trim() || env["OA_DRAGOON_URL"]?.trim();
  if (explicitUrl) {
    const health = await probeDragoonHealth(explicitUrl, fetchImpl, 400);
    if (health.healthy && health.isDragoon) {
      lastResolvedDragoonBaseUrl = explicitUrl.replace(/\/+$/, "");
      return {
        state: health.compactLoaded && health.applyLoaded ? "ready" : "partial",
        baseUrl: lastResolvedDragoonBaseUrl,
        port: null,
        compactLoaded: health.compactLoaded,
        applyLoaded: health.applyLoaded,
        ...(health.tassadarLoaded !== undefined ? { tassadarLoaded: health.tassadarLoaded } : {}),
        ...(health.evalLoaded !== undefined ? { evalLoaded: health.evalLoaded } : {}),
        disk,
      };
    }
  }

  const preferredBaseUrl = buildLoopbackDragoonBaseUrl(preferredPort);
  const existingHealth = await probeDragoonHealth(preferredBaseUrl, fetchImpl, 350);
  if (existingHealth.healthy && existingHealth.isDragoon) {
    lastResolvedDragoonBaseUrl = preferredBaseUrl;
    return {
      state: existingHealth.compactLoaded && existingHealth.applyLoaded ? "ready" : "partial",
      baseUrl: preferredBaseUrl,
      port: preferredPort,
      compactLoaded: existingHealth.compactLoaded,
      applyLoaded: existingHealth.applyLoaded,
      ...(existingHealth.tassadarLoaded !== undefined
        ? { tassadarLoaded: existingHealth.tassadarLoaded }
        : {}),
      ...(existingHealth.evalLoaded !== undefined ? { evalLoaded: existingHealth.evalLoaded } : {}),
      disk,
    };
  }

  if (
    managedDragoonProcess &&
    !managedDragoonProcess.child.killed &&
    managedDragoonProcess.child.exitCode === null &&
    managedDragoonProcess.homeDir === homeDir
  ) {
    const managedHealth = await probeDragoonHealth(managedDragoonProcess.baseUrl, fetchImpl, 350);
    if (managedHealth.healthy && managedHealth.isDragoon) {
      lastResolvedDragoonBaseUrl = managedDragoonProcess.baseUrl;
      return {
        state: managedHealth.compactLoaded && managedHealth.applyLoaded ? "ready" : "partial",
        baseUrl: managedDragoonProcess.baseUrl,
        port: managedDragoonProcess.port,
        compactLoaded: managedHealth.compactLoaded,
        applyLoaded: managedHealth.applyLoaded,
        ...(managedHealth.tassadarLoaded !== undefined
          ? { tassadarLoaded: managedHealth.tassadarLoaded }
          : {}),
        ...(managedHealth.evalLoaded !== undefined ? { evalLoaded: managedHealth.evalLoaded } : {}),
        disk,
      };
    }
  }

  if (!autoSpawnServer || !disk.anyModelReady || !disk.binaryPath || !disk.tokenizerPath) {
    return {
      state: "unavailable",
      baseUrl: null,
      port: null,
      compactLoaded: false,
      applyLoaded: false,
      disk,
      statusMessage:
        disk.missingItems.length > 0
          ? `Dragoon offline (${disk.missingItems.join(", ")})`
          : "Dragoon server offline",
    };
  }

  const portFree = await isTcpPortFree(preferredPort);
  const targetPort = portFree ? preferredPort : await allocateFreeLoopbackPort();
  const targetBaseUrl = buildLoopbackDragoonBaseUrl(targetPort);

  const spawnArgs: string[] = [
    ...(disk.compactModelPath ? ["--compact-model", disk.compactModelPath] : []),
    ...(disk.applyModelPath ? ["--apply-model", disk.applyModelPath] : []),
    ...(disk.tassadarModelPath ? ["--tassadar-model", disk.tassadarModelPath] : []),
    ...(disk.evalModelPath ? ["--eval-model", disk.evalModelPath] : []),
    "--zbpe",
    disk.tokenizerPath,
    "--host",
    LOOPBACK_IPV4,
    "--port",
    String(targetPort),
  ];

  registerManagedDragoonExitHook();
  const child =
    process.platform !== "win32"
      ? spawn(
          "/bin/sh",
          ["-c", 'trap "" PIPE; exec "$0" "$@"', disk.binaryPath, ...spawnArgs],
          {
            stdio: "ignore",
            detached: false,
            env,
          },
        )
      : spawn(disk.binaryPath, spawnArgs, {
          stdio: "ignore",
          detached: false,
          env,
        });
  child.unref?.();
  managedDragoonProcess = {
    port: targetPort,
    baseUrl: targetBaseUrl,
    child,
    homeDir,
  };

  const deadline = Date.now() + Math.max(300, startupTimeoutMs);
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      break;
    }
    const probe = await probeDragoonHealth(targetBaseUrl, fetchImpl, 300);
    if (probe.healthy && probe.isDragoon) {
      lastResolvedDragoonBaseUrl = targetBaseUrl;
      options.onProgress?.("Dragoon System 1.5 ready");
      return {
        state: probe.compactLoaded && probe.applyLoaded ? "ready" : "partial",
        baseUrl: targetBaseUrl,
        port: targetPort,
        compactLoaded: probe.compactLoaded,
        applyLoaded: probe.applyLoaded,
        ...(probe.tassadarLoaded !== undefined ? { tassadarLoaded: probe.tassadarLoaded } : {}),
        ...(probe.evalLoaded !== undefined ? { evalLoaded: probe.evalLoaded } : {}),
        disk,
      };
    }
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, 75);
      t.unref?.();
    });
  }

  return {
    state: "unavailable",
    baseUrl: null,
    port: null,
    compactLoaded: false,
    applyLoaded: false,
    disk,
    statusMessage: "Dragoon server failed to become healthy within startup timeout",
  };
}
