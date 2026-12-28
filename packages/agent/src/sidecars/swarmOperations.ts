// Firm reason: 6 (Electron main-process BEP 52 swarm telemetry parsers, defense-in-depth tracker URL redaction, PirateFace search/submit CLI wrappers, and custom transfer supervisor #14371).

import { spawn, type ChildProcessByStdio } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import type {
  PirateFaceRepoFileInfo,
  PirateFaceRepoInfoResult,
  PirateFaceSearchResult,
  PirateFaceSearchRow,
  SwarmActivePieceSnapshot,
  SwarmDiscoverySnapshot,
  SwarmInspectTorrentFileEntry,
  SwarmInspectTorrentResult,
  SwarmPeerSnapshot,
  SwarmSubmitFileSummary,
  SwarmSubmitResult,
  SwarmTorrentEdition,
  SwarmTorrentFileEntry,
  SwarmTorrentHeaderGate,
  SwarmTorrentRowSnapshot,
  SwarmTorrentState,
  SwarmTrackerSnapshot,
} from "@openagentsinc/shared/desktop-host-bridge.ts";
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"

const SEEDABLE_WEIGHT_EXTS = [".gguf", ".safetensors", ".bin", ".onnx"] as const;
const MAX_SEED_DISCOVERY_SLOTS = 96;

/**
 * Defense-in-depth TypeScript tracker URL redaction mirroring `#authority` `oa_redact_tracker_url`:
 * - Strips userinfo (`user:pass@...`) and query/fragment strings.
 * - Replaces any multi-segment path before `/announce` or `/scrape` (including `:6970/<passkey>/announce`)
 *   with `/<redacted>/announce` or `/<redacted>/scrape`.
 */
export function redactTrackerUrlTs(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  const schemeIdx = trimmed.indexOf("://");
  if (schemeIdx <= 0) return "<redacted>";

  const scheme = trimmed.slice(0, schemeIdx + 3);
  let rest = trimmed.slice(schemeIdx + 3);
  const qIdx = rest.search(/[?#]/);
  if (qIdx >= 0) {
    rest = rest.slice(0, qIdx);
  }

  const slashIdx = rest.indexOf("/");
  let authority = slashIdx >= 0 ? rest.slice(0, slashIdx) : rest;
  const urlPath = slashIdx >= 0 ? rest.slice(slashIdx) : "";
  const atIdx = authority.lastIndexOf("@");
  if (atIdx >= 0) {
    authority = authority.slice(atIdx + 1);
  }
  if (!authority) return "<redacted>";

  if (!urlPath || urlPath === "/" || urlPath === "/announce" || urlPath === "/scrape") {
    return `${scheme}${authority}${urlPath}`;
  }
  if (urlPath.endsWith("/announce")) {
    return `${scheme}${authority}/<redacted>/announce`;
  }
  if (urlPath.endsWith("/scrape")) {
    return `${scheme}${authority}/<redacted>/scrape`;
  }
  return `${scheme}${authority}/<redacted>`;
}

/**
 * Scrubs any accidental PirateFace bearer token or `:6970/<token>/announce` passkey from diagnostic strings.
 */
export function sanitizeSwarmSecretText(raw: string): string {
  if (!raw) return "";
  return raw
    .replace(/\bpfct_[A-Za-z0-9_-]+\b/g, "pfct_<redacted>")
    .replace(/(https?:\/\/[^/\s"']+:6970)\/[^/\s"']+\/(announce|scrape)/gi, "$1/<redacted>/$2")
    .replace(/([a-z][a-z0-9+.-]*:\/\/)([^/\s@]+@)/gi, "$1");
}

/**
 * Checks whether `$XDG_CONFIG_HOME/pirateface/key` or `~/.config/pirateface/key` exists as a non-empty file
 * WITHOUT reading its secret contents into TypeScript memory.
 */
export function hasPiratefaceConfigKeyOnDisk(env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    const xdg = env["XDG_CONFIG_HOME"]?.trim();
    const appData = env["APPDATA"]?.trim();
    const baseCfg =
      xdg && xdg.length > 0
        ? xdg
        : appData && appData.length > 0
          ? appData
          : path.join(os.homedir(), ".config");
    const keyPath = path.join(baseCfg, "pirateface", "key");
    const st = fs.statSync(keyPath);
    return st.isFile() && st.size >= 8;
  } catch {
    return false;
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function parseSwarmDiscovery(raw: unknown): SwarmDiscoverySnapshot | undefined {
  if (!isRecord(raw)) return undefined;
  const rawNatProto =
    typeof raw["natProtocol"] === "string" ? raw["natProtocol"].trim().toLowerCase() : undefined;
  const natProtocol = rawNatProto && rawNatProto.length > 0 ? rawNatProto : undefined;
  const externalPort =
    typeof raw["externalPort"] === "number" && Number.isFinite(raw["externalPort"])
      ? Math.max(0, Math.trunc(raw["externalPort"]))
      : undefined;
  const holepunchAttempts =
    typeof raw["holepunchAttempts"] === "number" && Number.isFinite(raw["holepunchAttempts"])
      ? Math.max(0, Math.trunc(raw["holepunchAttempts"]))
      : undefined;
  const holepunchHits =
    typeof raw["holepunchHits"] === "number" && Number.isFinite(raw["holepunchHits"])
      ? Math.max(0, Math.trunc(raw["holepunchHits"]))
      : undefined;
  return {
    lsdEnabled: raw["lsdEnabled"] === true,
    lsdPort: Math.max(0, Number(raw["lsdPort"] ?? 0) || 0),
    lsdAnnounces: Math.max(0, Number(raw["lsdAnnounces"] ?? 0) || 0),
    lsdPeerHits: Math.max(0, Number(raw["lsdPeerHits"] ?? 0) || 0),
    dhtEnabled: raw["dhtEnabled"] === true,
    dhtStatus: typeof raw["dhtStatus"] === "string" ? raw["dhtStatus"] : "disabled",
    dhtNodes: Math.max(0, Number(raw["dhtNodes"] ?? 0) || 0),
    dhtPeerHits: Math.max(0, Number(raw["dhtPeerHits"] ?? 0) || 0),
    pylonEnabled: raw["pylonEnabled"] === true,
    pylonStatus: typeof raw["pylonStatus"] === "string" ? raw["pylonStatus"] : "disabled",
    pylonRelays: Math.max(0, Number(raw["pylonRelays"] ?? 0) || 0),
    pylonBeacons: Math.max(0, Number(raw["pylonBeacons"] ?? 0) || 0),
    pylonPeerHits: Math.max(0, Number(raw["pylonPeerHits"] ?? 0) || 0),
    ...(typeof raw["natMapped"] === "boolean" ? { natMapped: raw["natMapped"] } : {}),
    ...(natProtocol !== undefined ? { natProtocol } : {}),
    ...(externalPort !== undefined ? { externalPort } : {}),
    ...(typeof raw["utpEnabled"] === "boolean" ? { utpEnabled: raw["utpEnabled"] } : {}),
    ...(holepunchAttempts !== undefined ? { holepunchAttempts } : {}),
    ...(holepunchHits !== undefined ? { holepunchHits } : {}),
  };
}

export function parseSwarmTrackers(raw: unknown): SwarmTrackerSnapshot[] {
  if (!Array.isArray(raw)) return [];
  const out: SwarmTrackerSnapshot[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const rawUrl = typeof item["url"] === "string" ? item["url"] : "";
    const url = redactTrackerUrlTs(rawUrl);
    if (!url) continue;
    const rawProto = item["protocol"];
    const protocol: SwarmTrackerSnapshot["protocol"] =
      rawProto === "http" || rawProto === "https" ? rawProto : "udp";
    const rawStatus = item["status"];
    const status: SwarmTrackerSnapshot["status"] =
      rawStatus === "ok" ||
      rawStatus === "announcing" ||
      rawStatus === "error" ||
      rawStatus === "disabled"
        ? rawStatus
        : "idle";
    out.push({
      url,
      tier: Math.max(0, Number(item["tier"] ?? out.length) || 0),
      protocol,
      status,
      seeders: Math.max(0, Number(item["seeders"] ?? 0) || 0),
      leechers: Math.max(0, Number(item["leechers"] ?? 0) || 0),
      completed: Math.max(0, Number(item["completed"] ?? 0) || 0),
      intervalSec: Math.max(0, Number(item["intervalSec"] ?? 0) || 0),
      lastAnnounceMs: Math.max(0, Number(item["lastAnnounceMs"] ?? 0) || 0),
      nextAnnounceMs: Math.max(0, Number(item["nextAnnounceMs"] ?? 0) || 0),
    });
  }
  return out;
}

export function parseSwarmActivePieces(raw: unknown): SwarmActivePieceSnapshot[] {
  if (!Array.isArray(raw)) return [];
  const out: SwarmActivePieceSnapshot[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    out.push({
      index: Math.max(0, Number(item["index"] ?? 0) || 0),
      source: item["source"] === "hf" ? "hf" : "swarm",
      receivedBlocks: Math.max(0, Number(item["receivedBlocks"] ?? 0) || 0),
      totalBlocks: Math.max(1, Number(item["totalBlocks"] ?? 1) || 1),
    });
  }
  return out;
}

export function parseSwarmTorrentRows(raw: unknown): SwarmTorrentRowSnapshot[] {
  if (!Array.isArray(raw)) return [];
  const out: SwarmTorrentRowSnapshot[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const id = typeof item["id"] === "string" ? item["id"].trim() : "";
    const filePath = typeof item["filePath"] === "string" ? item["filePath"] : "";
    if (!id && !filePath) continue;
    const rawEdition = item["edition"];
    const edition: SwarmTorrentEdition =
      rawEdition === "hybrid" || rawEdition === "v1" ? rawEdition : "v2";
    const rawGate = item["headerGate"];
    const headerGate: SwarmTorrentHeaderGate =
      rawGate === "admitted" || rawGate === "pending" || rawGate === "rejected"
        ? rawGate
        : "raw";
    const rawState = item["state"];
    const state: SwarmTorrentState =
      rawState === "downloading" ||
      rawState === "verifying" ||
      rawState === "paused" ||
      rawState === "error"
        ? rawState
        : "seeding";
    const files: SwarmTorrentFileEntry[] = Array.isArray(item["files"])
      ? item["files"]
          .filter(isRecord)
          .map((f) => ({
            path: typeof f["path"] === "string" ? f["path"] : filePath,
            relativePath:
              typeof f["relativePath"] === "string"
                ? f["relativePath"]
                : path.basename(filePath),
            bytes: Math.max(0, Number(f["bytes"] ?? 0) || 0),
            sha256: typeof f["sha256"] === "string" ? f["sha256"] : "",
            piecesRoot: typeof f["piecesRoot"] === "string" ? f["piecesRoot"] : "",
            verified: f["verified"] !== false,
          }))
      : [];
    out.push({
      id: id || filePath,
      displayName:
        typeof item["displayName"] === "string" && item["displayName"].length > 0
          ? item["displayName"]
          : path.basename(filePath || id),
      filePath,
      edition,
      totalBytes: Math.max(0, Number(item["totalBytes"] ?? 0) || 0),
      verifiedBytes: Math.max(0, Number(item["verifiedBytes"] ?? 0) || 0),
      pieceLength: Math.max(0, Number(item["pieceLength"] ?? 0) || 0),
      pieceCount: Math.max(0, Number(item["pieceCount"] ?? 0) || 0),
      bitfieldHex: typeof item["bitfieldHex"] === "string" ? item["bitfieldHex"] : "",
      activePieces: parseSwarmActivePieces(item["activePieces"]),
      headerGate,
      state,
      downloadBytesPerSec: Math.max(0, Number(item["downloadBytesPerSec"] ?? 0) || 0),
      uploadBytesPerSec: Math.max(0, Number(item["uploadBytesPerSec"] ?? 0) || 0),
      uploadedBytes: Math.max(0, Number(item["uploadedBytes"] ?? 0) || 0),
      swarmBytes: Math.max(0, Number(item["swarmBytes"] ?? 0) || 0),
      hfBytes: Math.max(0, Number(item["hfBytes"] ?? 0) || 0),
      lanBytes: Math.max(0, Number(item["lanBytes"] ?? 0) || 0),
      piecesRoot: typeof item["piecesRoot"] === "string" ? item["piecesRoot"] : "",
      btih: typeof item["btih"] === "string" ? item["btih"] : "",
      btmh: typeof item["btmh"] === "string" ? item["btmh"] : "",
      sha256: typeof item["sha256"] === "string" ? item["sha256"] : "",
      magnet: typeof item["magnet"] === "string" ? sanitizeSwarmSecretText(item["magnet"]) : "",
      seeders: Math.max(0, Number(item["seeders"] ?? 0) || 0),
      leechers: Math.max(0, Number(item["leechers"] ?? 0) || 0),
      connectedPeers: Math.max(0, Number(item["connectedPeers"] ?? 0) || 0),
      lanPeers: Math.max(0, Number(item["lanPeers"] ?? 0) || 0),
      error:
        typeof item["error"] === "string" ? sanitizeSwarmSecretText(item["error"]) : "",
      files,
    });
  }
  return out;
}

export function parseSwarmPeers(raw: unknown, defaultTorrentId = ""): SwarmPeerSnapshot[] {
  if (!Array.isArray(raw)) return [];
  const out: SwarmPeerSnapshot[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const endpoint = typeof item["endpoint"] === "string" ? item["endpoint"] : "";
    if (!endpoint) continue;
    out.push({
      id: typeof item["id"] === "string" && item["id"] ? item["id"] : endpoint,
      torrentId:
        typeof item["torrentId"] === "string" && item["torrentId"]
          ? item["torrentId"]
          : defaultTorrentId,
      endpoint,
      isLan: item["isLan"] === true,
      client: typeof item["client"] === "string" && item["client"] ? item["client"] : "Unknown",
      protocol:
        typeof item["protocol"] === "string" && item["protocol"]
          ? item["protocol"]
          : "BEP 52 v2",
      amChoking: item["amChoking"] === true,
      amInterested: item["amInterested"] === true,
      peerChoking: item["peerChoking"] === true,
      peerInterested: item["peerInterested"] === true,
      pipelineDepth: Math.max(0, Number(item["pipelineDepth"] ?? 0) || 0),
      downloadBytesPerSec: Math.max(0, Number(item["downloadBytesPerSec"] ?? 0) || 0),
      uploadBytesPerSec: Math.max(0, Number(item["uploadBytesPerSec"] ?? 0) || 0),
      downloadedBytes: Math.max(0, Number(item["downloadedBytes"] ?? 0) || 0),
      uploadedBytes: Math.max(0, Number(item["uploadedBytes"] ?? 0) || 0),
    });
  }
  return out;
}

/**
 * Discovers verified catalog paths plus any non-catalog regular weight files under `modelsRootDir`
 * (`.gguf`, `.safetensors`, `.bin`, `.onnx`, skipping `.part`, symlinks, and hidden directories).
 */
export function discoverSeedableModelPaths(opts: {
  readonly modelsRootDir: string;
  readonly verifiedCatalogPaths: ReadonlyArray<string>;
  readonly allCatalogCandidatePaths?: ReadonlySet<string> | undefined;
}): string[] {
  const ordered: string[] = [];
  const seenPaths = new Set<string>();
  const seenRealPaths = new Set<string>();
  const visitedDirs = new Set<string>();

  const registerFile = (candidate: string): void => {
    if (seenPaths.has(candidate)) return;
    seenPaths.add(candidate);
    try {
      seenRealPaths.add(fs.realpathSync(candidate));
    } catch {
      seenRealPaths.add(candidate);
    }
    ordered.push(candidate);
  };

  for (const p of opts.verifiedCatalogPaths) {
    registerFile(p);
  }

  const walk = (dir: string, depth: number): void => {
    if (depth > 8 || ordered.length >= MAX_SEED_DISCOVERY_SLOTS) return;
    try {
      const realDir = fs.realpathSync(dir);
      if (visitedDirs.has(realDir)) return;
      visitedDirs.add(realDir);
    } catch {
      return;
    }
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (ordered.length >= MAX_SEED_DISCOVERY_SLOTS) return;
      if (!ent.name || ent.name.startsWith(".")) continue;
      const fullPath = path.join(dir, ent.name);
      let st: fs.Stats;
      try {
        st = fs.statSync(fullPath);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        walk(fullPath, depth + 1);
        continue;
      }
      if (!st.isFile() || st.size <= 0) continue;
      const lower = ent.name.toLowerCase();
      if (
        lower.endsWith(".part") ||
        lower.endsWith(".state.json") ||
        lower === "manifest.json" ||
        lower.endsWith(".manifest.json") ||
        lower === "source.json"
      ) {
        continue;
      }
      if (!SEEDABLE_WEIGHT_EXTS.some((ext) => lower.endsWith(ext))) continue;
      if (seenPaths.has(fullPath)) continue;
      // Never seed a weight file while an active `.part` download exists alongside it.
      if (fs.existsSync(`${fullPath}.part`)) continue;
      let realFile = fullPath;
      try {
        realFile = fs.realpathSync(fullPath);
      } catch (err) { recordNonFatalError("sidecars/swarmOperations", err) }
      if (seenRealPaths.has(realFile)) continue;
      seenPaths.add(fullPath);
      seenRealPaths.add(realFile);
      ordered.push(fullPath);
    }
  };
  walk(opts.modelsRootDir, 0);
  return ordered;
}

async function execSwarmJsonCommand(opts: {
  readonly binaryPath: string;
  readonly args: readonly string[];
  readonly timeoutMs: number;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly piratefaceKey?: string | null | undefined;
}): Promise<{
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}> {
  const childEnv: NodeJS.ProcessEnv = { ...(opts.env ?? process.env) };
  if (opts.piratefaceKey && opts.piratefaceKey.trim().length > 0) {
    childEnv["PIRATEFACE_KEY"] = opts.piratefaceKey.trim();
  }
  return await new Promise((resolve, reject) => {
    const child = spawn(opts.binaryPath, [...opts.args], {
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill("SIGKILL");
      } catch (err) { recordNonFatalError("sidecars/swarmOperations", err) }
      reject(new Error(`openagents-swarm ${opts.args[0] ?? ""} timed out after ${opts.timeoutMs}ms`));
    }, opts.timeoutMs);

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (stdout.length < 512_000) stdout += chunk;
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      if (stderr.length < 16_384) stderr += chunk;
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        code,
        stdout: stdout.trim(),
        stderr: sanitizeSwarmSecretText(stderr.trim()),
      });
    });
  });
}

function parseLastJsonLine(stdout: string): Record<string, unknown> | null {
  const lines = stdout.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!.trim();
    if (!line.startsWith("{")) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (isRecord(parsed)) return parsed;
    } catch (err) { recordNonFatalError("sidecars/swarmOperations", err) }
  }
  return null;
}

export async function runSwarmSearchCli(opts: {
  readonly binaryPath: string;
  readonly query: string;
  readonly offline?: boolean | undefined;
  readonly syncIndex?: boolean | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
}): Promise<PirateFaceSearchResult> {
  if (opts.syncIndex) {
    await execSwarmJsonCommand({
      binaryPath: opts.binaryPath,
      args: ["index", "--sync", "--json"],
      timeoutMs: 15_000,
      env: opts.env,
    }).catch((err) => { recordNonFatalError("sidecars/swarmOperations", err); });
  }
  const args = ["search"];
  if (opts.query.length > 0) args.push(opts.query);
  if (opts.offline) args.push("--offline");
  args.push("--json");

  const res = await execSwarmJsonCommand({
    binaryPath: opts.binaryPath,
    args,
    timeoutMs: 20_000,
    env: opts.env,
  });
  const parsed = parseLastJsonLine(res.stdout);
  if (!parsed) {
    return {
      ok: false,
      query: opts.query,
      onlineOutcome: "unreachable",
      offlineEntries: 0,
      results: [],
      error: res.stderr || "PirateFace search returned no structured output.",
    };
  }
  const results: PirateFaceSearchRow[] = Array.isArray(parsed["results"])
    ? parsed["results"].filter(isRecord).map((r) => {
        const rawSrc = r["source"];
        const source: PirateFaceSearchRow["source"] =
          rawSrc === "offline_index" || rawSrc === "both" ? rawSrc : "pirateface";
        return {
          repoId: typeof r["repoId"] === "string" ? r["repoId"] : "",
          sizeLabel: typeof r["sizeLabel"] === "string" ? r["sizeLabel"] : "",
          seeders: Math.max(0, Number(r["seeders"] ?? 0) || 0),
          btih: typeof r["btih"] === "string" ? r["btih"] : "",
          btmh: typeof r["btmh"] === "string" ? r["btmh"] : "",
          magnet: typeof r["magnet"] === "string" ? sanitizeSwarmSecretText(r["magnet"]) : "",
          webseed: typeof r["webseed"] === "string" ? r["webseed"] : "",
          commit: typeof r["commit"] === "string" ? r["commit"] : "",
          source,
        };
      })
    : [];
  return {
    ok: parsed["ok"] !== false,
    query: typeof parsed["query"] === "string" ? parsed["query"] : opts.query,
    onlineOutcome:
      typeof parsed["onlineOutcome"] === "string" ? parsed["onlineOutcome"] : "ok",
    offlineEntries: Math.max(0, Number(parsed["offlineEntries"] ?? 0) || 0),
    results: results.filter((r) => r.repoId.length > 0),
  };
}

export async function runSwarmRepoInfoCli(opts: {
  readonly binaryPath: string;
  readonly repoId: string;
  readonly env?: NodeJS.ProcessEnv | undefined;
}): Promise<PirateFaceRepoInfoResult> {
  const res = await execSwarmJsonCommand({
    binaryPath: opts.binaryPath,
    args: ["search", "--repo", opts.repoId, "--json"],
    timeoutMs: 20_000,
    env: opts.env,
  });
  const parsed = parseLastJsonLine(res.stdout);
  if (!parsed) {
    return {
      ok: false,
      repoId: opts.repoId,
      revision: "",
      btih: "",
      magnet: "",
      webseed: "",
      torrent: "",
      seeders: 0,
      leechers: 0,
      files: [],
      error: res.stderr || "Repository metadata unavailable on PirateFace.",
    };
  }
  const files: PirateFaceRepoFileInfo[] = Array.isArray(parsed["files"])
    ? parsed["files"].filter(isRecord).map((f) => ({
        path: typeof f["path"] === "string" ? f["path"] : "",
        sha256: typeof f["sha256"] === "string" ? f["sha256"] : "",
      }))
    : [];
  return {
    ok: parsed["ok"] === true,
    repoId: typeof parsed["repoId"] === "string" ? parsed["repoId"] : opts.repoId,
    revision: typeof parsed["revision"] === "string" ? parsed["revision"] : "",
    btih: typeof parsed["btih"] === "string" ? parsed["btih"] : "",
    magnet: typeof parsed["magnet"] === "string" ? sanitizeSwarmSecretText(parsed["magnet"]) : "",
    webseed: typeof parsed["webseed"] === "string" ? parsed["webseed"] : "",
    torrent: typeof parsed["torrent"] === "string" ? parsed["torrent"] : "",
    seeders: Math.max(0, Number(parsed["seeders"] ?? 0) || 0),
    leechers: Math.max(0, Number(parsed["leechers"] ?? 0) || 0),
    files: files.filter((f) => f.path.length > 0),
    ...(parsed["ok"] !== true
      ? { error: res.stderr || "Repository not listed on PirateFace." }
      : {}),
  };
}

export async function runSwarmInspectTorrentCli(opts: {
  readonly binaryPath: string;
  readonly torrentPath: string;
  readonly env?: NodeJS.ProcessEnv | undefined;
}): Promise<SwarmInspectTorrentResult> {
  const res = await execSwarmJsonCommand({
    binaryPath: opts.binaryPath,
    args: ["inspect-torrent", opts.torrentPath, "--json"],
    timeoutMs: 15_000,
    env: opts.env,
  });
  const parsed = parseLastJsonLine(res.stdout);
  if (!parsed || parsed["ok"] !== true) {
    return {
      ok: false,
      torrentPath: opts.torrentPath,
      error: res.stderr || "Invalid or unreadable .torrent file.",
    };
  }
  const rawEd = parsed["edition"];
  const edition: SwarmTorrentEdition =
    rawEd === "hybrid" || rawEd === "v1" ? rawEd : "v2";
  const files: SwarmInspectTorrentFileEntry[] = Array.isArray(parsed["files"])
    ? parsed["files"].filter(isRecord).map((f) => ({
        path: typeof f["path"] === "string" ? f["path"] : "",
        bytes: Math.max(0, Number(f["bytes"] ?? 0) || 0),
        piecesRoot: typeof f["piecesRoot"] === "string" ? f["piecesRoot"] : "",
      }))
    : [];
  return {
    ok: true,
    torrentPath: opts.torrentPath,
    name: typeof parsed["name"] === "string" ? parsed["name"] : path.basename(opts.torrentPath),
    edition,
    pieceLength: Math.max(0, Number(parsed["pieceLength"] ?? 0) || 0),
    totalBytes: Math.max(0, Number(parsed["totalBytes"] ?? 0) || 0),
    hasPieceLayers: parsed["hasPieceLayers"] === true,
    btih: typeof parsed["btih"] === "string" ? parsed["btih"] : "",
    btmh: typeof parsed["btmh"] === "string" ? parsed["btmh"] : "",
    files,
  };
}

export async function runSwarmSubmitCli(opts: {
  readonly binaryPath: string;
  readonly repoId: string;
  readonly filePaths: readonly string[];
  readonly quant?: string | undefined;
  readonly revision?: string | undefined;
  readonly license?: string | undefined;
  readonly direct?: boolean | undefined;
  readonly dryRun: boolean;
  readonly piratefaceKey?: string | null | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
}): Promise<SwarmSubmitResult> {
  const args: string[] = ["submit", "--repo", opts.repoId, ...opts.filePaths];
  if (opts.quant) args.push("--quant", opts.quant);
  if (opts.revision) args.push("--revision", opts.revision);
  if (opts.license) args.push("--license", opts.license);
  if (opts.direct) args.push("--direct");
  if (opts.dryRun) args.push("--dry-run");
  args.push("--json");

  const res = await execSwarmJsonCommand({
    binaryPath: opts.binaryPath,
    args,
    timeoutMs: 120_000,
    env: opts.env,
    piratefaceKey: opts.piratefaceKey,
  });
  const parsed = parseLastJsonLine(res.stdout);
  if (!parsed || parsed["ok"] !== true) {
    return {
      ok: false,
      dryRun: opts.dryRun,
      submitted: false,
      listingStatus: "failed",
      repo: opts.repoId,
      torrentPath: "",
      torrentBytes: 0,
      totalBytes: 0,
      pieceLength: 0,
      btih: "",
      btmh: "",
      files: [],
      error: res.stderr || `openagents-swarm submit failed (exit ${String(res.code)})`,
    };
  }
  const files: SwarmSubmitFileSummary[] = Array.isArray(parsed["files"])
    ? parsed["files"].filter(isRecord).map((f) => ({
        path: typeof f["path"] === "string" ? f["path"] : "",
        bytes: Math.max(0, Number(f["bytes"] ?? 0) || 0),
        sha256: typeof f["sha256"] === "string" ? f["sha256"] : "",
        piecesRoot: typeof f["piecesRoot"] === "string" ? f["piecesRoot"] : "",
        leaf0Sha256: typeof f["leaf0Sha256"] === "string" ? f["leaf0Sha256"] : "",
        merkleProofDepth: Math.max(0, Number(f["merkleProofDepth"] ?? 0) || 0),
        merkleProofVerified: f["merkleProofVerified"] === true,
      }))
    : [];
  return {
    ok: true,
    dryRun: parsed["dryRun"] === true,
    submitted: parsed["submitted"] === true,
    listingStatus:
      typeof parsed["listingStatus"] === "string" ? parsed["listingStatus"] : "ok",
    repo: typeof parsed["repo"] === "string" ? parsed["repo"] : opts.repoId,
    ...(typeof parsed["revision"] === "string" ? { revision: parsed["revision"] } : {}),
    ...(typeof parsed["license"] === "string" ? { license: parsed["license"] } : {}),
    ...(typeof parsed["httpStatus"] === "number" ? { httpStatus: parsed["httpStatus"] } : {}),
    ...(typeof parsed["challengedBlocks"] === "number"
      ? { challengedBlocks: parsed["challengedBlocks"] }
      : {}),
    ...(typeof parsed["blockProofParts"] === "number"
      ? { blockProofParts: parsed["blockProofParts"] }
      : {}),
    torrentPath: typeof parsed["torrentPath"] === "string" ? parsed["torrentPath"] : "",
    torrentBytes: Math.max(0, Number(parsed["torrentBytes"] ?? 0) || 0),
    totalBytes: Math.max(0, Number(parsed["totalBytes"] ?? 0) || 0),
    pieceLength: Math.max(0, Number(parsed["pieceLength"] ?? 0) || 0),
    btih: typeof parsed["btih"] === "string" ? parsed["btih"] : "",
    btmh: typeof parsed["btmh"] === "string" ? parsed["btmh"] : "",
    files,
  };
}

/**
 * Rewrites browser Hugging Face file-page URLs (`https://huggingface.co/.../blob/<rev>/<file>`)
 * to direct download URLs (`https://huggingface.co/.../resolve/<rev>/<file>`).
 */
export function normalizeSwarmFallbackUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" && parsed.hostname === "huggingface.co") {
      const parts = parsed.pathname.split("/");
      // e.g. ["", "owner", "repo", "blob", "main", "file.bin"] or ["", "datasets", "owner", "repo", "blob", "main", "file.bin"]
      const blobIdx = parts.indexOf("blob");
      if (blobIdx >= 3 && blobIdx + 2 < parts.length) {
        parts[blobIdx] = "resolve";
        parsed.pathname = parts.join("/");
        return parsed.toString();
      }
    }
  } catch {
    return trimmed;
  }
  return trimmed;
}

function isPirateFaceDirectoryWebseed(url: string, pathInRepo: string): boolean {
  try {
    const parsed = new URL(url);
    if (!parsed.pathname.startsWith("/api/ws/")) return false;
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    return !cleanPath.endsWith(`/${pathInRepo}`);
  } catch {
    return false;
  }
}

function sanitizeSafeSegment(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!cleaned || cleaned === "." || cleaned === "..") return fallback;
  return cleaned.slice(0, 120);
}

function extractMagnetDisplayName(magnet?: string): string | null {
  if (!magnet || !magnet.toLowerCase().startsWith("magnet:?")) return null;
  try {
    const params = new URLSearchParams(magnet.slice("magnet:?".length));
    const dn = params.get("dn")?.trim();
    return dn && dn.length > 0 ? dn : null;
  } catch {
    return null;
  }
}

export interface StartCustomSwarmTransferInput {
  readonly magnet?: string | undefined;
  readonly torrentPath?: string | undefined;
  readonly webseedUrl?: string | undefined;
  readonly repoId?: string | undefined;
  readonly pathInRepo?: string | undefined;
  readonly sha256?: string | undefined;
  readonly expectedBytes?: number | undefined;
  readonly displayName?: string | undefined;
}

interface ManagedTransferEntry {
  readonly id: string;
  readonly outPath: string;
  proc: ChildProcessByStdio<Writable, Readable, Readable> | null;
  stdoutBuf: string;
  stderrBuf: string;
  row: SwarmTorrentRowSnapshot;
  peers: SwarmPeerSnapshot[];
  trackers: SwarmTrackerSnapshot[];
  discovery: SwarmDiscoverySnapshot | undefined;
}

export class SwarmTransferSupervisor {
  private readonly transfers = new Map<string, ManagedTransferEntry>();
  private readonly binaryPath: string | null;
  private readonly getModelsRootDir: () => string;
  private readonly getMaxDownloadBps: () => number;
  private readonly getHfFirst: () => boolean;
  private readonly getHfToken: () => Promise<string | null>;
  private readonly getPiratefaceKey: (() => string | null) | undefined;
  private readonly env: NodeJS.ProcessEnv | undefined;
  private readonly onChange: () => void;
  private readonly onCompletedFile: (finalPath: string) => void;

  constructor(opts: {
    readonly binaryPath: string | null;
    readonly getModelsRootDir: () => string;
    readonly getMaxDownloadBps: () => number;
    readonly getHfFirst: () => boolean;
    readonly getHfToken: () => Promise<string | null>;
    readonly getPiratefaceKey?: (() => string | null) | undefined;
    readonly env?: NodeJS.ProcessEnv | undefined;
    readonly onChange: () => void;
    readonly onCompletedFile: (finalPath: string) => void;
  }) {
    this.binaryPath = opts.binaryPath;
    this.getModelsRootDir = opts.getModelsRootDir;
    this.getMaxDownloadBps = opts.getMaxDownloadBps;
    this.getHfFirst = opts.getHfFirst;
    this.getHfToken = opts.getHfToken;
    this.getPiratefaceKey = opts.getPiratefaceKey;
    this.env = opts.env;
    this.onChange = opts.onChange;
    this.onCompletedFile = opts.onCompletedFile;
  }

  getActiveSnapshots(): {
    readonly rows: SwarmTorrentRowSnapshot[];
    readonly peers: SwarmPeerSnapshot[];
    readonly trackers: SwarmTrackerSnapshot[];
    readonly downloadBytesPerSec: number;
  } {
    const rows: SwarmTorrentRowSnapshot[] = [];
    const peers: SwarmPeerSnapshot[] = [];
    const trackers: SwarmTrackerSnapshot[] = [];
    let downloadBytesPerSec = 0;
    for (const entry of this.transfers.values()) {
      rows.push(entry.row);
      downloadBytesPerSec += entry.row.downloadBytesPerSec;
      for (const p of entry.peers) peers.push(p);
      for (const t of entry.trackers) trackers.push(t);
    }
    return { rows, peers, trackers, downloadBytesPerSec };
  }

  hasTransfer(idOrPath: string): boolean {
    if (this.transfers.has(idOrPath)) return true;
    for (const entry of this.transfers.values()) {
      if (
        entry.outPath === idOrPath ||
        entry.row.btmh === idOrPath ||
        entry.row.btih === idOrPath ||
        entry.row.piecesRoot === idOrPath
      ) {
        return true;
      }
    }
    return false;
  }

  private findEntry(idOrPath: string): ManagedTransferEntry | null {
    const direct = this.transfers.get(idOrPath);
    if (direct) return direct;
    for (const entry of this.transfers.values()) {
      if (
        entry.outPath === idOrPath ||
        entry.row.btmh === idOrPath ||
        entry.row.btih === idOrPath ||
        entry.row.piecesRoot === idOrPath
      ) {
        return entry;
      }
    }
    return null;
  }

  private sendLine(entry: ManagedTransferEntry, line: string): void {
    if (!entry.proc || entry.proc.killed || !entry.proc.stdin.writable) return;
    try {
      entry.proc.stdin.write(`${line}\n`);
    } catch (err) { recordNonFatalError("sidecars/swarmOperations", err) }
  }

  pause(idOrPath: string): boolean {
    const entry = this.findEntry(idOrPath);
    if (!entry) return false;
    this.sendLine(entry, "PAUSE");
    entry.row = { ...entry.row, state: "paused", downloadBytesPerSec: 0 };
    this.onChange();
    return true;
  }

  resume(idOrPath: string): boolean {
    const entry = this.findEntry(idOrPath);
    if (!entry) return false;
    this.sendLine(entry, "RESUME");
    entry.row = { ...entry.row, state: "downloading" };
    this.onChange();
    return true;
  }

  pauseAll(): void {
    for (const entry of this.transfers.values()) {
      if (entry.proc) {
        this.sendLine(entry, "PAUSE");
        entry.row = { ...entry.row, state: "paused", downloadBytesPerSec: 0 };
      }
    }
    this.onChange();
  }

  resumeAll(): void {
    for (const entry of this.transfers.values()) {
      if (entry.proc) {
        this.sendLine(entry, "RESUME");
        entry.row = { ...entry.row, state: "downloading" };
      }
    }
    this.onChange();
  }

  reannounce(idOrPath?: string): boolean {
    if (idOrPath) {
      const entry = this.findEntry(idOrPath);
      if (!entry) return false;
      this.sendLine(entry, "REANNOUNCE_ALL");
      return true;
    }
    for (const entry of this.transfers.values()) {
      this.sendLine(entry, "REANNOUNCE_ALL");
    }
    return true;
  }

  setMaxDownloadBps(bps: number): void {
    for (const entry of this.transfers.values()) {
      this.sendLine(entry, `DL_LIMIT ${bps}`);
    }
  }

  async detach(idOrPath: string): Promise<boolean> {
    const entry = this.findEntry(idOrPath);
    if (!entry) return false;
    const proc = entry.proc;
    entry.proc = null;
    this.transfers.delete(entry.id);
    if (proc) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          try {
            proc.kill("SIGKILL");
          } catch (err) { recordNonFatalError("sidecars/swarmOperations", err) }
          resolve();
        }, 1200);
        proc.once("close", () => {
          clearTimeout(timer);
          resolve();
        });
        try {
          proc.stdin.write("QUIT\n");
          proc.stdin.end();
        } catch {
          try {
            proc.kill("SIGTERM");
          } catch (err) { recordNonFatalError("sidecars/swarmOperations", err) }
        }
      });
    }
    this.onChange();
    return true;
  }

  async stopAll(): Promise<void> {
    const ids = [...this.transfers.keys()];
    await Promise.all(ids.map((id) => this.detach(id)));
  }

  async startTransfer(
    input: StartCustomSwarmTransferInput,
  ): Promise<{ readonly ok: boolean; readonly id?: string; readonly outPath?: string; readonly error?: string }> {
    if (!this.binaryPath) {
      return { ok: false, error: "Native openagents-swarm helper binary is unavailable." };
    }

    let magnet = input.magnet;
    let webseedUrl = input.webseedUrl ? normalizeSwarmFallbackUrl(input.webseedUrl) : undefined;
    let pathInRepo = input.pathInRepo;
    let sha256 = input.sha256;
    let expectedBytes = input.expectedBytes ?? 0;
    let displayName = input.displayName ?? "";

    // If user supplied a .torrent file, inspect it first via Coax `bt_metainfo_parse_ex(..., false)`!
    if (input.torrentPath) {
      const inspected = await runSwarmInspectTorrentCli({
        binaryPath: this.binaryPath,
        torrentPath: input.torrentPath,
        env: this.env,
      });
      if (!inspected.ok) {
        return { ok: false, error: inspected.error ?? "Invalid .torrent file." };
      }
      const files = inspected.files ?? [];
      if (!pathInRepo && files.length > 0) {
        const bestWeight =
          files.find((f) => SEEDABLE_WEIGHT_EXTS.some((ext) => f.path.toLowerCase().endsWith(ext))) ??
          files[0]!;
        pathInRepo = bestWeight.path;
        if (expectedBytes <= 0 && bestWeight.bytes > 0) expectedBytes = bestWeight.bytes;
      } else if (pathInRepo && expectedBytes <= 0) {
        const matched = files.find((f) => f.path === pathInRepo);
        if (matched && matched.bytes > 0) {
          expectedBytes = matched.bytes;
        } else if (inspected.totalBytes) {
          expectedBytes = inspected.totalBytes;
        }
      } else if (expectedBytes <= 0 && inspected.totalBytes) {
        expectedBytes = inspected.totalBytes;
      }
      if (!displayName) {
        displayName = pathInRepo ? path.basename(pathInRepo) : (inspected.name ?? "model.bin");
      }
    }

    // If user supplied a PirateFace repoId without a full locator/fallback, resolve repo files via `search --repo`:
    if (input.repoId && (!magnet || !pathInRepo || !webseedUrl)) {
      const repoInfo = await runSwarmRepoInfoCli({
        binaryPath: this.binaryPath,
        repoId: input.repoId,
        env: this.env,
      });
      if (repoInfo.ok) {
        if (!magnet && repoInfo.magnet) magnet = repoInfo.magnet;
        if (!pathInRepo && repoInfo.files.length > 0) {
          const picked =
            repoInfo.files.find((f) =>
              SEEDABLE_WEIGHT_EXTS.some((ext) => f.path.toLowerCase().endsWith(ext)),
            ) ?? repoInfo.files[0]!;
          pathInRepo = picked.path;
          if (!sha256 && picked.sha256.length === 64) sha256 = picked.sha256;
        } else if (pathInRepo) {
          const matched = repoInfo.files.find((f) => f.path === pathInRepo);
          if (matched && !sha256 && matched.sha256.length === 64) sha256 = matched.sha256;
        }
        if (!webseedUrl && pathInRepo) {
          const rev = repoInfo.revision || "main";
          webseedUrl = `https://huggingface.co/${repoInfo.repoId}/resolve/${encodeURIComponent(rev)}/${pathInRepo}`;
        }
      }
    }

    if (webseedUrl && pathInRepo && isPirateFaceDirectoryWebseed(webseedUrl, pathInRepo)) {
      webseedUrl = `${webseedUrl.replace(/\/+$/, "")}/${pathInRepo}`;
    }

    const rawLabel =
      displayName ||
      (pathInRepo ? path.basename(pathInRepo) : "") ||
      extractMagnetDisplayName(magnet) ||
      (webseedUrl ? path.basename(new URL(webseedUrl).pathname) : "") ||
      "swarm-download.gguf";
    const folderSlug = sanitizeSafeSegment(
      input.repoId ? input.repoId.replace("/", "__") : path.parse(rawLabel).name,
      "custom",
    );
    const hasKnownExt = /\.[A-Za-z0-9]{2,12}$/.test(rawLabel);
    const fileSlug = sanitizeSafeSegment(
      hasKnownExt ? rawLabel : `${rawLabel}.gguf`,
      "model.gguf",
    );
    const destDir = path.join(this.getModelsRootDir(), "swarm", folderSlug);
    fs.mkdirSync(destDir, { recursive: true });
    const outPath = path.join(destDir, fileSlug);

    for (const existing of this.transfers.values()) {
      if (existing.outPath === outPath && existing.proc !== null) {
        return { ok: true, id: existing.id, outPath };
      }
    }

    const args: string[] = [
      "fetch",
      "--out",
      outPath,
      "--final",
      "--json-progress",
      "--control-stdin",
    ];
    if (webseedUrl) args.push("--url", webseedUrl);
    if (magnet) args.push("--magnet", magnet);
    if (input.torrentPath) args.push("--torrent-file", input.torrentPath);
    if (pathInRepo) args.push("--path-in-repo", pathInRepo);
    if (sha256 && sha256.length === 64) args.push("--sha256", sha256.toLowerCase());
    if (expectedBytes > 0) args.push("--expected-bytes", String(expectedBytes));
    const dlLimit = this.getMaxDownloadBps();
    if (dlLimit > 0) args.push("--max-download-bps", String(dlLimit));
    if (this.getHfFirst() && webseedUrl) args.push("--hf-first");

    const id = `dl:${folderSlug}/${fileSlug}`;
    const hfToken = await this.getHfToken().catch((err) => { recordNonFatalError("sidecars/swarmOperations", err); return null });
    const pfKey = this.getPiratefaceKey?.() ?? null;
    const childEnv: NodeJS.ProcessEnv = { ...(this.env ?? process.env) };
    if (hfToken) childEnv["HF_TOKEN"] = hfToken;
    if (pfKey) childEnv["PIRATEFACE_KEY"] = pfKey;

    const proc = spawn(this.binaryPath, args, {
      env: childEnv,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const entry: ManagedTransferEntry = {
      id,
      outPath,
      proc,
      stdoutBuf: "",
      stderrBuf: "",
      peers: [],
      trackers: [],
      discovery: undefined,
      row: {
        id,
        displayName: fileSlug,
        filePath: outPath,
        edition: "v2",
        totalBytes: expectedBytes,
        verifiedBytes: 0,
        pieceLength: 0,
        pieceCount: 0,
        bitfieldHex: "",
        activePieces: [],
        headerGate: fileSlug.toLowerCase().endsWith(".gguf") ? "pending" : "raw",
        state: "downloading",
        downloadBytesPerSec: 0,
        uploadBytesPerSec: 0,
        uploadedBytes: 0,
        swarmBytes: 0,
        hfBytes: 0,
        lanBytes: 0,
        piecesRoot: "",
        btih: "",
        btmh: "",
        sha256: sha256 ?? "",
        magnet: magnet ? sanitizeSwarmSecretText(magnet) : "",
        seeders: 0,
        leechers: 0,
        connectedPeers: 0,
        lanPeers: 0,
        error: "",
        files: [
          {
            path: outPath,
            relativePath: pathInRepo ?? fileSlug,
            bytes: expectedBytes,
            sha256: sha256 ?? "",
            piecesRoot: "",
            verified: false,
          },
        ],
      },
    };
    this.transfers.set(id, entry);
    this.onChange();

    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk: string) => {
      entry.stdoutBuf += chunk;
      let nl = entry.stdoutBuf.indexOf("\n");
      while (nl >= 0) {
        const line = entry.stdoutBuf.slice(0, nl).trim();
        entry.stdoutBuf = entry.stdoutBuf.slice(nl + 1);
        nl = entry.stdoutBuf.indexOf("\n");
        if (!line.startsWith("{")) continue;
        try {
          const ev = JSON.parse(line) as Record<string, unknown>;
          const totalBytes = Math.max(
            entry.row.totalBytes,
            Number(ev["totalBytes"] ?? 0) || 0,
          );
          const verifiedBytes = Math.max(
            0,
            Number(ev["verifiedBytes"] ?? ev["downloadedBytes"] ?? 0) || 0,
          );
          const paused = ev["paused"] === true;
          const rawGate = ev["headerGate"];
          const headerGate: SwarmTorrentHeaderGate =
            rawGate === "admitted" || rawGate === "pending" || rawGate === "rejected"
              ? rawGate
              : entry.row.headerGate;
          const btmh = typeof ev["btmh"] === "string" && ev["btmh"] ? ev["btmh"] : entry.row.btmh;
          const btih = typeof ev["btih"] === "string" && ev["btih"] ? ev["btih"] : entry.row.btih;
          const piecesRoot =
            typeof ev["piecesRoot"] === "string" && ev["piecesRoot"]
              ? ev["piecesRoot"]
              : entry.row.piecesRoot;
          entry.peers = parseSwarmPeers(ev["peers"], entry.id);
          entry.trackers = parseSwarmTrackers(ev["trackers"]);
          entry.discovery = parseSwarmDiscovery(ev["discovery"]);
          entry.row = {
            ...entry.row,
            edition: btih && btmh ? "hybrid" : btmh ? "v2" : btih ? "v1" : entry.row.edition,
            totalBytes,
            verifiedBytes,
            pieceLength: Math.max(0, Number(ev["pieceLength"] ?? entry.row.pieceLength) || 0),
            pieceCount: Math.max(0, Number(ev["pieceCount"] ?? entry.row.pieceCount) || 0),
            bitfieldHex:
              typeof ev["bitfieldHex"] === "string" ? ev["bitfieldHex"] : entry.row.bitfieldHex,
            activePieces: parseSwarmActivePieces(ev["activePieces"]),
            headerGate,
            state: paused ? "paused" : "downloading",
            downloadBytesPerSec: paused ? 0 : Math.max(0, Number(ev["bytesPerSec"] ?? 0) || 0),
            swarmBytes: Math.max(0, Number(ev["swarmBytes"] ?? 0) || 0),
            hfBytes: Math.max(0, Number(ev["hfBytes"] ?? 0) || 0),
            lanBytes: Math.max(0, Number(ev["lanBytes"] ?? 0) || 0),
            piecesRoot,
            btih,
            btmh,
            seeders: Math.max(0, Number(ev["seeders"] ?? 0) || 0),
            leechers: Math.max(0, Number(ev["leechers"] ?? 0) || 0),
            connectedPeers: Math.max(0, Number(ev["connectedPeers"] ?? 0) || 0),
            lanPeers: Math.max(0, Number(ev["lanPeers"] ?? 0) || 0),
            files: [
              {
                path: outPath,
                relativePath: pathInRepo ?? fileSlug,
                bytes: totalBytes,
                sha256: entry.row.sha256,
                piecesRoot,
                verified: totalBytes > 0 && verifiedBytes >= totalBytes,
              },
            ],
          };
          this.onChange();
        } catch (err) { recordNonFatalError("sidecars/swarmOperations", err) }
      }
    });

    proc.stderr.setEncoding("utf8");
    proc.stderr.on("data", (chunk: string) => {
      if (entry.stderrBuf.length < 4096) entry.stderrBuf += chunk;
    });

    proc.on("close", (code) => {
      if (entry.proc !== proc) return;
      entry.proc = null;
      entry.peers = [];
      if (code === 0 && fs.existsSync(outPath)) {
        this.transfers.delete(entry.id);
        this.onCompletedFile(outPath);
        this.onChange();
      } else {
        entry.row = {
          ...entry.row,
          state: "error",
          downloadBytesPerSec: 0,
          activePieces: [],
          error:
            sanitizeSwarmSecretText(entry.stderrBuf.trim()) ||
            `Swarm download exited with code ${String(code)}`,
        };
        this.onChange();
      }
    });

    return { ok: true, id, outPath };
  }
}
