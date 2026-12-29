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
  ZEALOT_ACTION_V1_CARTRIDGE_SPEC,
  ZEALOT_BPE_32K_COMPANION,
  ZEALOT_CARTRIDGES_V2_COMPANIONS,
  ZEALOT_GATE_96M_Q8_V1_VARIANT,
  ZEALOT_GATE_MODEL_DIR_NAME,
  ZEALOT_ROUTE_AGY_V2_CARTRIDGE_SPEC,
  ZEALOT_ZERATUL_ACTIVE_V35_CARTRIDGES,
  ZEALOT_ZERATUL_CALIBRATED_V33_CARTRIDGES,
  ZEALOT_ZERATUL_CALIBRATED_V34C_CARTRIDGES,
  type PsionicCompanionFile,
  type ZealotPinnedCartridgeSpec,
} from "./catalog.ts";
import {
  ZEALOT_SYSTEM_ONE_PACK,
  buildPlannedPack,
  type PlannedLocalModelPack,
} from "./modelPacks.ts";
import { PsionicModelStore, type PsionicDownloadProgress } from "./store.ts";
import { resolveSwarmBinaryPath } from "./swarmSeedManager.ts";
import {
  ensureDragoonStackReady,
  type DragoonStackReadyResult,
} from "./dragoonStack.ts";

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
  readonly cartridgesDir?: string | null | undefined;
  readonly cartridgePackGeneration?: "v3.5" | "v3.4c" | "v3.3" | "v3.2" | "v2" | "none" | undefined;
  readonly cartridges: readonly VerifiedZealotCartridgeOnDisk[];
  readonly missingItems: readonly string[];
  readonly allArtifactsReady: boolean;
  readonly trunkReady: boolean;
  readonly extendedZealotModels?: readonly string[] | undefined;
  readonly routeAgyCartridge?: VerifiedZealotCartridgeOnDisk | null | undefined;
  readonly actionCartridge?: VerifiedZealotCartridgeOnDisk | null | undefined;
}

export interface ZeratulStackReadyResult {
  readonly state: "ready" | "zealot-gate-only" | "downloading" | "layer1-fallback";
  readonly baseUrl: string | null;
  readonly port: number | null;
  readonly disk: ZeratulZealotDiskInspection;
  readonly downloadInFlight: boolean;
  readonly statusMessage?: string | undefined;
  readonly backgroundPromise?: Promise<ZeratulStackReadyResult> | undefined;
  readonly dragoon?: DragoonStackReadyResult | undefined;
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

/**
 * Ironwood Day-2 ZCT1 v3.2 + v3 8-cartridge active pack (`psionic-zealot-gate-serve`
 * mounts up to 8 flat `.zct1` files alphabetically from `--cartridges-dir`).
 */
export const ZEALOT_ACTIVE_V32_CARTRIDGES: readonly ZealotPinnedCartridgeSpec[] = [
  {
    id: "oa.zealot.evidence.v3",
    fileName: "oa.zealot.evidence.v3.zct1",
    expectedBytes: 1_748_712,
    sha256: "e1a0c80d8c0ecea8cb5f126c90d041fac46cf19bdbcc4a5b05f478bb7f069a2f",
  },
  {
    id: "oa.zealot.exec-route.v3",
    fileName: "oa.zealot.exec-route.v3.zct1",
    expectedBytes: 1_750_264,
    sha256: "e1dc99cf35555ea452007c2713d1b9d9e79f218b43d636ad198ccf76b49eddcc",
  },
  {
    id: "oa.zealot.flag-bug.v3",
    fileName: "oa.zealot.flag-bug.v3.zct1",
    expectedBytes: 1_751_040,
    sha256: "0fca68a722830bd34013c498e982a9d714785a279d23938f8b2a9d94286a2063",
  },
  {
    id: "oa.zealot.flag-sec.v3",
    fileName: "oa.zealot.flag-sec.v3.zct1",
    expectedBytes: 1_753_368,
    sha256: "c6d655bcf1afc1a734a8f4a030295ffd420944dcc0c73f32679b93040c0a4ddc",
  },
  {
    id: "oa.zealot.meta-attn.v3",
    fileName: "oa.zealot.meta-attn.v3.zct1",
    expectedBytes: 1_751_040,
    sha256: "71679b5749f1e48a8a8502cec329f349a45b53eaa83211af4c2750cf165fc072",
  },
  {
    id: "oa.zealot.route.v3.2",
    fileName: "oa.zealot.route.v3.2.zct1",
    expectedBytes: 1_750_264,
    sha256: "ca3893817e3c84f09a3faf7bb82b015b5929d4b652092792f624814e5b58e072",
  },
  {
    id: "oa.zealot.select.v3",
    fileName: "oa.zealot.select.v3.zct1",
    expectedBytes: 1_748_712,
    sha256: "8db56d3f1eb032faa864823a32cd2632de04f0ffb1a2be3a15ed4e4908bb1cf0",
  },
  {
    id: "oa.zealot.verify.v3.2",
    fileName: "oa.zealot.verify.v3.2.zct1",
    expectedBytes: 1_750_264,
    sha256: "04f81cd59fa0bff92d82c0c0e098a5fac3f5c877308273cd38f96e49e660f57e",
  },
];

function resolvePinnedV32CartridgePath(
  modelsRootDir: string,
  spec: ZealotPinnedCartridgeSpec,
): string | null {
  const modelDir = path.join(modelsRootDir, ZEALOT_GATE_MODEL_DIR_NAME);
  const candidates = [
    path.join(modelDir, "cartridges-v3.2-active8", spec.fileName),
    path.join(modelDir, "cartridges-v3.2-pack", spec.id, spec.fileName),
    path.join(modelDir, "cartridges-v3.2-pack", spec.fileName),
    path.join(modelDir, "cartridges-v3.2", spec.id, spec.fileName),
    path.join(modelDir, "cartridges-v3-96m", spec.id, spec.fileName),
    path.join(modelDir, "cartridges-v3-active8", spec.fileName),
  ];
  for (const candidate of candidates) {
    try {
      const st = fs.statSync(candidate);
      if (st.isFile() && st.size === spec.expectedBytes) {
        const sha = computeSmallFileSha256Sync(candidate);
        if (sha === spec.sha256) {
          return candidate;
        }
      }
    } catch {
      // continue
    }
  }
  return null;
}

function ensureFlatCartridgeStagingDir(
  targetFlatDir: string,
  entries: readonly VerifiedZealotCartridgeOnDisk[],
): { readonly dir: string; readonly stagedEntries: readonly VerifiedZealotCartridgeOnDisk[] } {
  const expectedFiles = new Set(entries.map((e) => e.fileName));
  const sameDir =
    entries.length > 0 &&
    entries.every((e) => path.dirname(e.path) === path.dirname(entries[0]!.path))
      ? path.dirname(entries[0]!.path)
      : null;
  if (sameDir) {
    try {
      const existingZct1 = fs.readdirSync(sameDir).filter((f) => f.endsWith(".zct1"));
      if (
        existingZct1.length === entries.length &&
        existingZct1.every((f) => expectedFiles.has(f))
      ) {
        return { dir: sameDir, stagedEntries: entries };
      }
    } catch {
      // fall through to clean flat staging dir
    }
  }
  try {
    fs.mkdirSync(targetFlatDir, { recursive: true });
    for (const stale of fs.readdirSync(targetFlatDir)) {
      if (stale.endsWith(".zct1") && !expectedFiles.has(stale)) {
        fs.rmSync(path.join(targetFlatDir, stale), { force: true });
      }
    }
    const staged: VerifiedZealotCartridgeOnDisk[] = [];
    for (const entry of entries) {
      const dst = path.join(targetFlatDir, entry.fileName);
      let okOnDst = false;
      try {
        const st = fs.statSync(dst);
        okOnDst = st.isFile() && st.size === entry.bytes && computeSmallFileSha256Sync(dst) === entry.sha256;
      } catch {
        okOnDst = false;
      }
      if (!okOnDst) {
        fs.copyFileSync(entry.path, dst);
      }
      staged.push({ ...entry, path: dst });
    }
    return { dir: targetFlatDir, stagedEntries: staged };
  } catch {
    return {
      dir: entries[0] ? path.dirname(entries[0].path) : targetFlatDir,
      stagedEntries: entries,
    };
  }
}

export function resolveExistingZealotCartridgePath(
  modelsRootDir: string,
  companion:
    | Pick<PsionicCompanionFile, "id" | "fileName" | "expectedBytes">
    | ZealotPinnedCartridgeSpec,
): string | null {
  const baseDir = path.join(modelsRootDir, ZEALOT_GATE_MODEL_DIR_NAME);
  const expectedSha = "sha256" in companion && companion.sha256 ? companion.sha256 : null;
  const candidates = [
    path.join(baseDir, "cartridges-action", companion.fileName),
    path.join(baseDir, "cartridges-v3.8-active9", companion.fileName),
    path.join(baseDir, "cartridges-v3.8", companion.fileName),
    path.join(baseDir, "cartridges-daytoday", companion.fileName),
    path.join(baseDir, "cartridges-agy-v2", companion.fileName),
    path.join(baseDir, companion.fileName),
    path.join(baseDir, "cartridges-v3.5-active8", companion.fileName),
    path.join(baseDir, "cartridges-v3.5-96m", companion.id, companion.fileName),
    path.join(baseDir, "cartridges-v3.5-96m", companion.fileName),
    path.join(baseDir, "cartridges-v3.4c-active8", companion.fileName),
    path.join(baseDir, "cartridges-v3.4-active8", companion.fileName),
    path.join(baseDir, "cartridges-v3.4-pack", companion.id, companion.fileName),
    path.join(baseDir, "cartridges-v3.4-pack", companion.fileName),
    path.join(baseDir, "cartridges-v3.3-calibrated8", companion.fileName),
    path.join(baseDir, "cartridges-v3.3-pack", companion.id, companion.fileName),
    path.join(baseDir, "cartridges-v3.3-pack", companion.fileName),
    path.join(baseDir, "cartridges-v3.2-active8", companion.fileName),
    path.join(baseDir, "cartridges-v3.2-pack", companion.id, companion.fileName),
    path.join(baseDir, "cartridges-v3.2-pack", companion.fileName),
    path.join(baseDir, "cartridges-v2", companion.fileName),
    path.join(baseDir, "cartridges-v2-psionic-native", companion.id, companion.fileName),
    path.join(baseDir, "cartridges-v2-psionic-native", companion.fileName),
  ];
  for (const candidate of candidates) {
    try {
      const st = fs.statSync(candidate);
      if (st.isFile() && st.size === companion.expectedBytes) {
        if (expectedSha && computeSmallFileSha256Sync(candidate) !== expectedSha) {
          continue;
        }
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

  // Prefer Ironwood v3.5 active-8 pack first, then v3.4c 8-head pack, then calibrated v3.2/v3.3 8-head pack,
  // then Day-2 v3.2 active-8 pack, falling back cleanly to Wave-1 v2 5-head companions.
  const activeV35Verified: VerifiedZealotCartridgeOnDisk[] = [];
  for (const spec of ZEALOT_ZERATUL_ACTIVE_V35_CARTRIDGES) {
    const foundPath = resolveExistingZealotCartridgePath(modelsRootDir, spec);
    if (!foundPath) break;
    const sha = computeSmallFileSha256Sync(foundPath);
    if (sha !== spec.sha256) break;
    activeV35Verified.push({
      id: spec.id,
      fileName: spec.fileName,
      path: foundPath,
      bytes: spec.expectedBytes,
      sha256: sha,
      verified: true,
    });
  }

  const calibratedV34cVerified: VerifiedZealotCartridgeOnDisk[] = [];
  if (activeV35Verified.length !== ZEALOT_ZERATUL_ACTIVE_V35_CARTRIDGES.length) {
    for (const spec of ZEALOT_ZERATUL_CALIBRATED_V34C_CARTRIDGES) {
      const foundPath = resolveExistingZealotCartridgePath(modelsRootDir, spec);
      if (!foundPath) break;
      const sha = computeSmallFileSha256Sync(foundPath);
      if (sha !== spec.sha256) break;
      calibratedV34cVerified.push({
        id: spec.id,
        fileName: spec.fileName,
        path: foundPath,
        bytes: spec.expectedBytes,
        sha256: sha,
        verified: true,
      });
    }
  }

  const calibratedV33Verified: VerifiedZealotCartridgeOnDisk[] = [];
  if (
    activeV35Verified.length !== ZEALOT_ZERATUL_ACTIVE_V35_CARTRIDGES.length &&
    calibratedV34cVerified.length !== ZEALOT_ZERATUL_CALIBRATED_V34C_CARTRIDGES.length
  ) {
    for (const spec of ZEALOT_ZERATUL_CALIBRATED_V33_CARTRIDGES) {
      const foundPath = resolveExistingZealotCartridgePath(modelsRootDir, spec);
      if (!foundPath) break;
      const sha = computeSmallFileSha256Sync(foundPath);
      if (sha !== spec.sha256) break;
      calibratedV33Verified.push({
        id: spec.id,
        fileName: spec.fileName,
        path: foundPath,
        bytes: spec.expectedBytes,
        sha256: sha,
        verified: true,
      });
    }
  }

  const v32Verified: VerifiedZealotCartridgeOnDisk[] = [];
  if (
    activeV35Verified.length !== ZEALOT_ZERATUL_ACTIVE_V35_CARTRIDGES.length &&
    calibratedV34cVerified.length !== ZEALOT_ZERATUL_CALIBRATED_V34C_CARTRIDGES.length &&
    calibratedV33Verified.length !== ZEALOT_ZERATUL_CALIBRATED_V33_CARTRIDGES.length
  ) {
    for (const spec of ZEALOT_ACTIVE_V32_CARTRIDGES) {
      const foundV32 = resolvePinnedV32CartridgePath(modelsRootDir, spec);
      if (!foundV32) break;
      v32Verified.push({
        id: spec.id,
        fileName: spec.fileName,
        path: foundV32,
        bytes: spec.expectedBytes,
        sha256: spec.sha256,
        verified: true,
      });
    }
  }

  let cartridges: readonly VerifiedZealotCartridgeOnDisk[] = [];
  let cartridgesDir: string | null = null;
  let cartridgePackGeneration: "v3.5" | "v3.4c" | "v3.3" | "v3.2" | "v2" | "none" = "none";

  if (activeV35Verified.length === ZEALOT_ZERATUL_ACTIVE_V35_CARTRIDGES.length) {
    const staged = ensureFlatCartridgeStagingDir(
      path.join(modelDir, "cartridges-v3.5-active8"),
      activeV35Verified,
    );
    cartridges = staged.stagedEntries;
    cartridgesDir = staged.dir;
    cartridgePackGeneration = "v3.5";
  } else if (calibratedV34cVerified.length === ZEALOT_ZERATUL_CALIBRATED_V34C_CARTRIDGES.length) {
    const staged = ensureFlatCartridgeStagingDir(
      path.join(modelDir, "cartridges-v3.4c-active8"),
      calibratedV34cVerified,
    );
    cartridges = staged.stagedEntries;
    cartridgesDir = staged.dir;
    cartridgePackGeneration = "v3.4c";
  } else if (calibratedV33Verified.length === ZEALOT_ZERATUL_CALIBRATED_V33_CARTRIDGES.length) {
    const staged = ensureFlatCartridgeStagingDir(
      path.join(modelDir, "cartridges-v3.3-calibrated8"),
      calibratedV33Verified,
    );
    cartridges = staged.stagedEntries;
    cartridgesDir = staged.dir;
    cartridgePackGeneration = "v3.3";
  } else if (v32Verified.length === ZEALOT_ACTIVE_V32_CARTRIDGES.length) {
    const staged = ensureFlatCartridgeStagingDir(
      path.join(modelDir, "cartridges-v3.2-active8"),
      v32Verified,
    );
    cartridges = staged.stagedEntries;
    cartridgesDir = staged.dir;
    cartridgePackGeneration = "v3.2";
  } else {
    const v2Found: VerifiedZealotCartridgeOnDisk[] = [];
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
      v2Found.push({
        id: comp.id,
        fileName: comp.fileName,
        path: foundPath,
        bytes: comp.expectedBytes,
        sha256: sha,
        verified: true,
      });
    }
    if (v2Found.length === ZEALOT_CARTRIDGES_V2_COMPANIONS.length) {
      const staged = ensureFlatCartridgeStagingDir(
        path.join(modelDir, "cartridges-v2-active"),
        v2Found,
      );
      cartridges = staged.stagedEntries;
      cartridgesDir = staged.dir;
      cartridgePackGeneration = "v2";
    } else {
      cartridges = v2Found;
    }
  }

  const trunkReady = Boolean(binaryPath && trunkPath && tokenizerPath);
  const allArtifactsReady = trunkReady && cartridgePackGeneration !== "none";

  // Inventory staged Phase-2 Zealot 350M specialists (Large, PRM, Embed) on disk
  const extendedZealotModels: string[] = [];
  const extendedCandidates: ReadonlyArray<readonly [string, string]> = [
    ["zealot-large-350m-q8-v5", path.join(modelsRootDir, "zealot-large-350m-q8-v5", "zealot-large-350m-gate-q8-v5.zq8")],
    ["zealot-large-350m-q8-v4", path.join(modelsRootDir, "zealot-large-350m-q8-v4", "zealot-large-350m-gate-q8-v4.zq8")],
    ["zealot-large-350m-q8-v3", path.join(modelsRootDir, "zealot-large-350m-q8-v3", "zealot-large-350m-gate-q8-v3.zq8")],
    ["zealot-prm-350m-v42-true2048", path.join(modelsRootDir, "zealot-prm-350m-v42-true2048", "zealot-prm-350m-v42-true2048-q8.zq8")],
    ["zealot-prm-350m-q8-v4.0-lupi-2048", path.join(modelsRootDir, "zealot-prm-350m-q8-v4.0-lupi-2048", "zealot-prm-350m-v40-lupi-2048-q8.zq8")],
    ["zealot-prm-350m-q8-v3.3-lupi", path.join(modelsRootDir, "zealot-prm-350m-q8-v3.3-lupi", "zealot-prm-350m-v33-lupi-q8.zq8")],
    ["zealot-prm-350m-q8-v3.2-onpolicy", path.join(modelsRootDir, "zealot-prm-350m-q8-v3.2-onpolicy", "zealot-prm-350m-v32-onpolicy-q8.zq8")],
    ["zealot-prm-350m-q8-v3.1-execverifier", path.join(modelsRootDir, "zealot-prm-350m-q8-v3.1-execverifier", "zealot-prm-350m-v31-execverifier-q8.zq8")],
    ["zealot-prm-350m-q8-v2.4", path.join(modelsRootDir, "zealot-prm-350m-q8-v2.4", "zealot-prm-350m-v24-q8.zq8")],
    ["zealot-prm-350m-q8-v2.3", path.join(modelsRootDir, "zealot-prm-350m-q8-v2.3", "zealot-prm-350m-v23-q8.zq8")],
    ["zealot-prm-350m-q8-v2.1", path.join(modelsRootDir, "zealot-prm-350m-q8-v2.1", "zealot-prm-350m-v21-q8.zq8")],
    ["zealot-embed-350m-q8-v3", path.join(modelsRootDir, "zealot-embed-350m-q8-v3")],
    ["zealot-embed-350m-q8-v2", path.join(modelsRootDir, "zealot-embed-350m-q8-v2")],
    ["dragoon-compact-300m-v6.4-servealigned-2048ctx", path.join(modelsRootDir, "dragoon-compact-300m-v6.4-servealigned-2048ctx", "oa.dragoon.compact-300m.v6.4-servealigned-2048ctx.q8.dq8")],
    ["dragoon-compact-300m-v6.2-2048ctx", path.join(modelsRootDir, "dragoon-compact-300m-v6.2-2048ctx", "oa.dragoon.compact-300m.v6.2-2048ctx.q8.dq8")],
    ["dragoon-compact-300m-v5.1-clean", path.join(modelsRootDir, "dragoon-compact-300m-v5.1-clean", "oa.dragoon.compact-300m.v5.1-clean.q8.dq8")],
    ["dragoon-compact-300m-q8-v4", path.join(modelsRootDir, "dragoon-compact-300m-q8-v4", "oa.dragoon.compact-300m.v4.q8.dq8")],
    ["dragoon-apply-300m-v4.8-r22-2048ctx", path.join(modelsRootDir, "dragoon-apply-300m-v4.8-r22-2048ctx", "oa.dragoon.apply-300m.v4.8-r22-2048ctx.q8.dq8")],
    ["dragoon-apply-300m-v4.7-cleanshort-2048ctx", path.join(modelsRootDir, "dragoon-apply-300m-v4.7-cleanshort-2048ctx", "oa.dragoon.apply-300m.v4.7-cleanshort-2048ctx.q8.dq8")],
    ["dragoon-apply-300m-v4.3-2048ctx", path.join(modelsRootDir, "dragoon-apply-300m-v4.3-2048ctx", "oa.dragoon.apply-300m.v4.3-2048ctx.q8.dq8")],
    ["dragoon-apply-300m-v4-2048ctx", path.join(modelsRootDir, "dragoon-apply-300m-v4-2048ctx", "oa.dragoon.apply-300m.v4-2048ctx.q8.dq8")],
    ["dragoon-eval-300m-v2-2048ctx", path.join(modelsRootDir, "dragoon-eval-300m-v2-2048ctx", "oa.dragoon.eval-300m.v2-2048ctx.q8.dq8")],
    ["dragoon-tassadar-300m-v6.8-full40", path.join(modelsRootDir, "dragoon-tassadar-300m-v6.8-full40", "oa.dragoon.tassadar-300m.v6.8-full40.q8.dq8")],
    ["dragoon-tassadar-300m-v5.1-perfect", path.join(modelsRootDir, "dragoon-tassadar-300m-v5.1-perfect", "oa.dragoon.tassadar-300m.v5.1-perfect.q8.dq8")],
    ["dragoon-tassadar-300m-q8-v3", path.join(modelsRootDir, "dragoon-tassadar-300m-q8-v3", "oa.dragoon.tassadar-300m.v3.q8.dq8")],
    ["dragoon-ui-nav-300m-q8-v1", path.join(modelsRootDir, "dragoon-ui-nav-300m-q8-v1", "oa.dragoon.ui-jarvis-300m.v1.q8.dq8")],
  ];
  for (const [label, candidate] of extendedCandidates) {
    try {
      const st = fs.statSync(candidate);
      if (st.isFile() || st.isDirectory()) {
        extendedZealotModels.push(label);
      }
    } catch {
      // absent
    }
  }

  let routeAgyCartridge: VerifiedZealotCartridgeOnDisk | null = null;
  const routeAgyFoundPath = resolveExistingZealotCartridgePath(
    modelsRootDir,
    ZEALOT_ROUTE_AGY_V2_CARTRIDGE_SPEC,
  );
  if (routeAgyFoundPath) {
    const routeAgySha = computeSmallFileSha256Sync(routeAgyFoundPath);
    if (routeAgySha === ZEALOT_ROUTE_AGY_V2_CARTRIDGE_SPEC.sha256) {
      routeAgyCartridge = {
        id: ZEALOT_ROUTE_AGY_V2_CARTRIDGE_SPEC.id,
        fileName: ZEALOT_ROUTE_AGY_V2_CARTRIDGE_SPEC.fileName,
        path: routeAgyFoundPath,
        bytes: ZEALOT_ROUTE_AGY_V2_CARTRIDGE_SPEC.expectedBytes,
        sha256: routeAgySha,
        verified: true,
      };
    }
  }

  let actionCartridge: VerifiedZealotCartridgeOnDisk | null = null;
  const actionFoundPath = resolveExistingZealotCartridgePath(
    modelsRootDir,
    ZEALOT_ACTION_V1_CARTRIDGE_SPEC,
  );
  if (actionFoundPath) {
    const actionSha = computeSmallFileSha256Sync(actionFoundPath);
    if (actionSha === ZEALOT_ACTION_V1_CARTRIDGE_SPEC.sha256) {
      actionCartridge = {
        id: ZEALOT_ACTION_V1_CARTRIDGE_SPEC.id,
        fileName: ZEALOT_ACTION_V1_CARTRIDGE_SPEC.fileName,
        path: actionFoundPath,
        bytes: ZEALOT_ACTION_V1_CARTRIDGE_SPEC.expectedBytes,
        sha256: actionSha,
        verified: true,
      };
    }
  }

  return {
    modelsRootDir,
    modelDir,
    binaryPath,
    trunkPath,
    trunkSha256,
    tokenizerPath,
    tokenizerSha256,
    cartridgesDir,
    cartridgePackGeneration,
    cartridges,
    missingItems,
    allArtifactsReady,
    trunkReady,
    ...(extendedZealotModels.length > 0 ? { extendedZealotModels } : {}),
    ...(routeAgyCartridge ? { routeAgyCartridge } : {}),
    ...(actionCartridge ? { actionCartridge } : {}),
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

export function buildZealotGateSpawnArgs(opts: {
  readonly disk: ZeratulZealotDiskInspection;
  readonly port: number;
}): { readonly cartridgesDir: string; readonly spawnArgs: readonly string[] } {
  const cartridgesDir =
    opts.disk.cartridgesDir ??
    (opts.disk.cartridges.length > 0
      ? path.dirname(opts.disk.cartridges[0]!.path)
      : path.join(opts.disk.modelDir, "cartridges-v2"));

  const explicitCartridges = [
    ...opts.disk.cartridges.slice(0, 8),
    ...(opts.disk.routeAgyCartridge?.verified &&
    !opts.disk.cartridges.some((c) => c.id === opts.disk.routeAgyCartridge?.id)
      ? [opts.disk.routeAgyCartridge]
      : []),
    ...(opts.disk.actionCartridge?.verified &&
    !opts.disk.cartridges.some((c) => c.id === opts.disk.actionCartridge?.id)
      ? [opts.disk.actionCartridge]
      : []),
  ];
  const explicitCartridgeArgs = explicitCartridges.flatMap((c) => ["--cartridge", c.path]);

  const configCandidate = path.join(opts.disk.modelDir, "config.json");
  const hasConfig = fs.existsSync(configCandidate);

  const spawnArgs = [
    "--model",
    opts.disk.trunkPath!,
    ...(hasConfig ? ["--config", configCandidate] : []),
    ...(opts.disk.tokenizerPath ? ["--zbpe", opts.disk.tokenizerPath] : []),
    "--cartridges-dir",
    cartridgesDir,
    ...explicitCartridgeArgs,
    "--host",
    LOOPBACK_IPV4,
    "--port",
    String(opts.port),
  ];

  return { cartridgesDir, spawnArgs };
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

  const { cartridgesDir, spawnArgs } = buildZealotGateSpawnArgs({
    disk: opts.disk,
    port: targetPort,
  });

  registerManagedZealotExitHook();
  const child =
    process.platform !== "win32"
      ? spawn(
          "/bin/sh",
          ["-c", 'trap "" PIPE; exec "$0" "$@"', opts.disk.binaryPath, ...spawnArgs],
          {
            stdio: "ignore",
            detached: false,
            env: {
              ...opts.env,
              ZEALOT_MODEL_DIR: opts.disk.modelDir,
              ZEALOT_CARTRIDGES_DIR: cartridgesDir,
            },
          },
        )
      : spawn(opts.disk.binaryPath, spawnArgs, {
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
  const dragoonPromise = ensureDragoonStackReady({
    homeDir,
    env,
    fetchImpl,
    autoSpawnServer,
    startupTimeoutMs,
    onProgress: options.onProgress,
  }).catch(() => undefined);

  // Fast path: if trunk is already on disk, boot/attach immediately alongside Dragoon!
  if (disk.trunkReady) {
    const [server, dragoon] = await Promise.all([
      spawnOrAttachZealotGateServer({
        disk,
        homeDir,
        env,
        fetchImpl,
        preferredPort,
        startupTimeoutMs,
        autoSpawnServer,
      }),
      dragoonPromise,
    ]);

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
        ...(dragoon ? { dragoon } : {}),
      };
    }
  }

  // Even without local files in `homeDir` (e.g. external server already listening), check preferred/explicit port
  const [attachedExternal, dragoon] = await Promise.all([
    spawnOrAttachZealotGateServer({
      disk,
      homeDir,
      env,
      fetchImpl,
      preferredPort,
      startupTimeoutMs: 300,
      autoSpawnServer: false,
    }),
    dragoonPromise,
  ]);
  if (attachedExternal.baseUrl && !autoDownload) {
    return {
      state: disk.allArtifactsReady ? "ready" : "zealot-gate-only",
      baseUrl: attachedExternal.baseUrl,
      port: attachedExternal.port,
      disk,
      downloadInFlight: false,
      ...(dragoon ? { dragoon } : {}),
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
      ...(dragoon ? { dragoon } : {}),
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
    ...(dragoon ? { dragoon } : {}),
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
