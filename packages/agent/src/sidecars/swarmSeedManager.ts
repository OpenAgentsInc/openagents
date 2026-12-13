// Firm reason: 6 (Electron desktop main-process lifecycle adapter supervising native Coax openagents-swarm seed & fetch child processes #14369).

import { spawn, type ChildProcessByStdio } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { Data, Duration, Effect, Layer, ManagedRuntime } from "effect";
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts";
import { EffectPubSubEmitter } from "./effectEventBus.ts";

class SwarmFetchError extends Data.TaggedError("SwarmFetchError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

const swarmSeedRuntime = ManagedRuntime.make(Layer.empty);
import type {
  LocalModelDownloadSource,
  LocalModelSwarmSeedingSnapshot,
  SwarmDiscoverySnapshot,
  SwarmPeerSnapshot,
  SwarmTorrentRowSnapshot,
  SwarmTrackerSnapshot,
} from "@openagentsinc/shared/electron-bridge.ts";
import type { SwarmLocator } from "./catalog.ts";
import {
  parseSwarmDiscovery,
  parseSwarmPeers,
  parseSwarmTorrentRows,
  parseSwarmTrackers,
  sanitizeSwarmSecretText,
} from "./swarmOperations.ts";

export interface ResolveSwarmBinaryOptions {
  readonly resourcesPath?: string | undefined;
  readonly isPackaged?: boolean | undefined;
  readonly repoRoot?: string | null | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly arch?: string | undefined;
}

export function resolveSwarmBinaryPath(opts: ResolveSwarmBinaryOptions = {}): string | null {
  const env = opts.env ?? process.env;
  if (env["OPENAGENTS_SWARM_DISABLE"] === "1") {
    return null;
  }
  const explicit = env["OPENAGENTS_SWARM_BIN"]?.trim();
  if (explicit && fs.existsSync(explicit)) {
    return explicit;
  }

  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const targetDir = `${platform}-${arch}`;
  const binName = platform === "win32" ? "openagents-swarm.exe" : "openagents-swarm";

  const candidates: string[] = [];
  if (opts.resourcesPath) {
    candidates.push(
      path.join(opts.resourcesPath, "psionic", binName),
      path.join(opts.resourcesPath, "psionic", targetDir, binName),
    );
  }
  if (!opts.isPackaged && opts.repoRoot) {
    candidates.push(
      path.join(opts.repoRoot, "apps", "desktop", "resources", "psionic", targetDir, binName),
      path.join(opts.repoRoot, "runtime", "local", "build", binName),
      path.join(opts.repoRoot, "apps", "cli", "build", binName),
    );
  }
  if (!opts.isPackaged) {
    const home = env["HOME"]?.trim() || os.homedir();
    if (home) {
      candidates.push(path.join(home, ".openagents", "bin", binName));
    }
  }

  for (const candidate of candidates) {
    try {
      const st = fs.statSync(candidate);
      if (st.isFile() && st.size > 0) {
        return candidate;
      }
    } catch (err) {
      recordNonFatalError("swarmSeedManager", err, `stat-candidate:${candidate}`);
    }
  }
  return null;
}

export interface SwarmFetchProgressEvent {
  readonly phase: "downloading" | "downloaded";
  readonly downloadedBytes: number;
  readonly totalBytes: number;
  readonly bytesPerSec: number;
  readonly source: LocalModelDownloadSource;
  readonly connectedPeers: number;
  readonly lanPeers: number;
  readonly seeders: number;
  readonly swarmBytes: number;
  readonly hfBytes: number;
}

export interface RunSwarmFetchOptions {
  readonly binaryPath: string;
  readonly id: string;
  readonly downloadURL: string;
  readonly partPath: string;
  readonly expectedBytes: number;
  readonly sha256?: string | undefined;
  readonly swarm?: SwarmLocator | undefined;
  readonly httpRangeEnd: number | null;
  readonly gateTarget?: string | undefined;
  readonly hfToken: string | null;
  readonly hfFirst: boolean;
  readonly extraPeers?: readonly string[] | undefined;
  readonly disableLsd?: boolean | undefined;
  readonly disableDht?: boolean | undefined;
  readonly swarmGraceMs?: number | undefined;
  /** Maximum milliseconds with zero forward byte progress before killing a stalled swarm fetch so HTTP fallback runs (default: 25_000; <= 0 disables). */
  readonly stallTimeoutMs?: number | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly signal: AbortSignal;
  readonly onProgress: (ev: SwarmFetchProgressEvent) => void;
}

export async function runSwarmFetch(
  opts: RunSwarmFetchOptions,
): Promise<{ readonly lastEvent: SwarmFetchProgressEvent | null }> {
  if (opts.signal.aborted) {
    throw new Error("Download aborted.");
  }

  const args: string[] = [
    "fetch",
    "--url",
    opts.downloadURL,
    "--out",
    opts.partPath,
    "--expected-bytes",
    String(opts.expectedBytes),
    "--json-progress",
  ];
  if (opts.sha256 && opts.sha256.length === 64) {
    args.push("--sha256", opts.sha256.toLowerCase());
  }
  if (opts.swarm?.piecesRoot && opts.swarm.piecesRoot.length === 64) {
    args.push("--pieces-root", opts.swarm.piecesRoot.toLowerCase());
  }
  if (opts.swarm?.infohashV2 && opts.swarm.infohashV2.length === 64) {
    args.push("--btmh", opts.swarm.infohashV2.toLowerCase());
  }
  if (opts.swarm?.repoInfohashV1 && opts.swarm.repoInfohashV1.length === 40) {
    args.push("--repo-btih", opts.swarm.repoInfohashV1.toLowerCase());
  }
  if (opts.swarm?.pathInRepoTorrent) {
    args.push("--path-in-repo", opts.swarm.pathInRepoTorrent);
  }
  if (opts.httpRangeEnd !== null && opts.httpRangeEnd >= 0) {
    args.push("--http-range-end", String(opts.httpRangeEnd));
  }
  if (opts.gateTarget) {
    args.push("--gate", opts.gateTarget);
  }
  if (opts.hfFirst) {
    args.push("--hf-first");
  }
  if (opts.disableLsd) {
    args.push("--no-lsd");
  }
  if (opts.disableDht) {
    args.push("--no-dht");
  }
  if (opts.swarmGraceMs !== undefined) {
    args.push("--swarm-grace-ms", String(opts.swarmGraceMs));
  }
  for (const peer of opts.extraPeers ?? []) {
    if (peer.trim().length > 0) {
      args.push("--peer", peer.trim());
    }
  }

  const baseEnv = opts.env ?? process.env;
  const childEnv: NodeJS.ProcessEnv = { ...baseEnv };
  if (opts.hfToken) {
    childEnv["HF_TOKEN"] = opts.hfToken;
  }

  let lastEvent: SwarmFetchProgressEvent | null = null;
  let lastProgressBytes = 0;
  let lastProgressAtMs = Date.now();
  const stallTimeoutMs = opts.stallTimeoutMs ?? 25_000;

  const fetchEffect = Effect.callback<{ readonly lastEvent: SwarmFetchProgressEvent | null }, SwarmFetchError>(
    (resume) => {
      const child = spawn(opts.binaryPath, args, {
        env: childEnv,
        stdio: ["ignore", "pipe", "pipe"],
      });

      let stdoutBuf = "";
      let stderrBuf = "";
      let settled = false;

      const onAbort = (): void => {
        try {
          child.kill("SIGTERM");
        } catch (err) {
          recordNonFatalError("swarmSeedManager", err, "abort-swarm-fetch-kill");
        }
      };
      opts.signal.addEventListener("abort", onAbort, { once: true });

      const cleanup = (): void => {
        opts.signal.removeEventListener("abort", onAbort);
      };

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdoutBuf += chunk;
        let nl = stdoutBuf.indexOf("\n");
        while (nl >= 0) {
          const line = stdoutBuf.slice(0, nl).trim();
          stdoutBuf = stdoutBuf.slice(nl + 1);
          nl = stdoutBuf.indexOf("\n");
          if (!line.startsWith("{")) continue;
          try {
            const raw = JSON.parse(line) as Record<string, unknown>;
            const srcRaw = raw["source"];
            const source: LocalModelDownloadSource =
              srcRaw === "lan" ||
              srcRaw === "swarm" ||
              srcRaw === "swarm+hf" ||
              srcRaw === "huggingface"
                ? srcRaw
                : "huggingface";
            const ev: SwarmFetchProgressEvent = {
              phase: raw["phase"] === "downloaded" ? "downloaded" : "downloading",
              downloadedBytes: Number(raw["downloadedBytes"]) || 0,
              totalBytes: Number(raw["totalBytes"]) || opts.expectedBytes,
              bytesPerSec: Number(raw["bytesPerSec"]) || 0,
              source,
              connectedPeers: Number(raw["connectedPeers"]) || 0,
              lanPeers: Number(raw["lanPeers"]) || 0,
              seeders: Number(raw["seeders"]) || 0,
              swarmBytes: Number(raw["swarmBytes"]) || 0,
              hfBytes: Number(raw["hfBytes"]) || 0,
            };
            lastEvent = ev;
            if (ev.downloadedBytes > lastProgressBytes) {
              lastProgressBytes = ev.downloadedBytes;
              lastProgressAtMs = Date.now();
            }
            opts.onProgress(ev);
          } catch (err) {
            recordNonFatalError("swarmSeedManager", err, "parse-fetch-stdout-line");
          }
        }
      });

      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        if (stderrBuf.length < 4096) {
          stderrBuf += chunk;
        }
      });

      child.on("error", (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        resume(Effect.fail(new SwarmFetchError({ message: err.message, cause: err })));
      });

      child.on("close", (code) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (opts.signal.aborted) {
          resume(Effect.fail(new SwarmFetchError({ message: "Download aborted." })));
          return;
        }
        if (code === 0) {
          resume(Effect.succeed({ lastEvent }));
        } else {
          const detail =
            sanitizeSwarmSecretText(stderrBuf.trim()) ||
            `openagents-swarm fetch exited with code ${String(code)}`;
          resume(Effect.fail(new SwarmFetchError({ message: detail })));
        }
      });

      return Effect.sync(() => {
        if (!settled) {
          settled = true;
          cleanup();
          try {
            child.kill("SIGTERM");
          } catch (err) {
            recordNonFatalError("swarmSeedManager", err, "interrupt-swarm-fetch-kill");
          }
        }
      });
    },
  );

  const guardedEffect =
    stallTimeoutMs > 0
      ? Effect.raceFirst(
          fetchEffect,
          Effect.gen(function* () {
            const checkInterval = Duration.millis(
              Math.max(250, Math.min(2000, Math.floor(stallTimeoutMs / 4))),
            );
            while (true) {
              yield* Effect.sleep(checkInterval);
              if (
                Date.now() - lastProgressAtMs >= stallTimeoutMs &&
                (lastEvent?.bytesPerSec ?? 0) <= 0
              ) {
                return yield* Effect.fail(
                  new SwarmFetchError({
                    message: `openagents-swarm fetch stalled with no byte progress for ${Math.round(stallTimeoutMs / 1000)}s`,
                  }),
                );
              }
            }
          }),
        )
      : fetchEffect;

  return await swarmSeedRuntime.runPromise(guardedEffect);
}

export interface SwarmSeedManagerOptions {
  readonly binaryPath: string | null;
  readonly getEnabled: () => boolean;
  readonly getMaxUploadMbps: () => number;
  readonly getMaxDownloadMbps?: (() => number) | undefined;
  readonly getHfFirst: () => boolean;
  readonly hasPiratefaceKey: () => boolean;
  readonly getPiratefaceKey?: (() => string | null) | undefined;
  readonly getExtraTransfers?: (() => {
    readonly rows: readonly SwarmTorrentRowSnapshot[];
    readonly peers: readonly SwarmPeerSnapshot[];
    readonly trackers: readonly SwarmTrackerSnapshot[];
    readonly downloadBytesPerSec: number;
  }) | undefined;
  readonly bindPort?: number | undefined;
  readonly disableTrackers?: boolean | undefined;
  readonly disableLsd?: boolean | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly logInfo?: ((msg: string) => void) | undefined;
  readonly logWarn?: ((msg: string) => void) | undefined;
}

export interface SeededFileMetadata {
  readonly btmh: string;
  readonly piecesRoot: string;
  readonly bytes: number;
}

export class SwarmSeedManager extends EffectPubSubEmitter {
  private readonly opts: SwarmSeedManagerOptions;
  private extraTransfersProvider: SwarmSeedManagerOptions["getExtraTransfers"] = undefined;
  private proc: ChildProcessByStdio<Writable, Readable, Readable> | null = null;
  private stdoutBuf = "";
  private readonly desiredPaths = new Set<string>();
  private readonly activePaths = new Set<string>();
  private readonly userDetachedPaths = new Set<string>();
  private readonly seededFileMeta = new Map<string, SeededFileMetadata>();
  private readonly pendingDetachWaiters = new Map<string, Array<() => void>>();
  private listenPort = 0;
  private activeTorrents = 0;
  private connectedPeers = 0;
  private lanPeers = 0;
  private uploadBytesPerSec = 0;
  private uploadedBytesTotal = 0;
  private pausedAll = false;
  private discovery: SwarmDiscoverySnapshot | undefined = undefined;
  private trackers: SwarmTrackerSnapshot[] = [];
  private torrents: SwarmTorrentRowSnapshot[] = [];
  private peers: SwarmPeerSnapshot[] = [];
  private stopping = false;

  constructor(opts: SwarmSeedManagerOptions) {
    super();
    this.opts = opts;
    this.extraTransfersProvider = opts.getExtraTransfers;
  }

  getBinaryPath(): string | null {
    return this.opts.binaryPath;
  }

  getEnv(): NodeJS.ProcessEnv | undefined {
    return this.opts.env;
  }

  setExtraTransfersProvider(
    provider: SwarmSeedManagerOptions["getExtraTransfers"],
  ): void {
    this.extraTransfersProvider = provider;
  }

  getListenPort(): number {
    return this.listenPort;
  }

  getSeededFileInfo(filePath: string): SeededFileMetadata | null {
    return this.seededFileMeta.get(filePath) ?? null;
  }

  findTorrentByIdOrPath(idOrPath: string): SwarmTorrentRowSnapshot | null {
    const extra = this.extraTransfersProvider?.();
    for (const row of [...this.torrents, ...(extra?.rows ?? [])]) {
      if (
        row.id === idOrPath ||
        row.filePath === idOrPath ||
        row.btmh === idOrPath ||
        row.btih === idOrPath ||
        row.piecesRoot === idOrPath
      ) {
        return row;
      }
    }
    return null;
  }

  getSnapshot(): LocalModelSwarmSeedingSnapshot {
    const enabled = this.opts.getEnabled();
    const extra = this.extraTransfersProvider?.();
    const seedRows = enabled ? this.torrents : [];
    const extraRows = extra?.rows ?? [];
    const mergedTorrents = [...extraRows, ...seedRows];
    const seedPeers = enabled ? this.peers : [];
    const mergedPeers = [...(extra?.peers ?? []), ...seedPeers];

    const trackerByUrl = new Map<string, SwarmTrackerSnapshot>();
    for (const t of [...(enabled ? this.trackers : []), ...(extra?.trackers ?? [])]) {
      if (!trackerByUrl.has(t.url)) {
        trackerByUrl.set(t.url, t);
      }
    }
    const mergedTrackers = [...trackerByUrl.values()];
    const extraConnectedPeers = (extra?.peers ?? []).length;
    const extraLanPeers = (extra?.peers ?? []).filter((p) => p.isLan).length;
    const totalActiveTorrents = (enabled ? this.activeTorrents : 0) + extraRows.length;

    return {
      enabled,
      pausedOnBattery: false,
      activeTorrents: totalActiveTorrents,
      connectedPeers: (enabled ? this.connectedPeers : 0) + extraConnectedPeers,
      uploadBytesPerSec: enabled && !this.pausedAll ? this.uploadBytesPerSec : 0,
      uploadedBytesTotal: this.uploadedBytesTotal,
      maxUploadMbps: this.opts.getMaxUploadMbps(),
      maxDownloadMbps: this.opts.getMaxDownloadMbps?.() ?? 0,
      hfFirst: this.opts.getHfFirst(),
      piratefaceKeyConfigured: this.opts.hasPiratefaceKey(),
      binaryAvailable: this.opts.binaryPath !== null,
      listenPort: enabled ? this.listenPort : 0,
      lanPeers: (enabled ? this.lanPeers : 0) + extraLanPeers,
      downloadBytesPerSec: extra?.downloadBytesPerSec ?? 0,
      pausedAll: this.pausedAll,
      ...(this.discovery !== undefined ? { discovery: this.discovery } : {}),
      trackers: mergedTrackers,
      torrents: mergedTorrents,
      peers: mergedPeers,
    };
  }

  private maxUploadBps(): number {
    const mbps = this.opts.getMaxUploadMbps();
    if (!Number.isFinite(mbps) || mbps <= 0) {
      return -1; // unlimited
    }
    return Math.round(mbps * 1024 * 1024);
  }

  private maxDownloadBps(): number {
    const mbps = this.opts.getMaxDownloadMbps?.() ?? 0;
    if (!Number.isFinite(mbps) || mbps <= 0) {
      return -1; // unlimited
    }
    return Math.round(mbps * 1024 * 1024);
  }

  private sendLine(line: string): void {
    if (!this.proc || this.proc.killed || !this.proc.stdin.writable) return;
    try {
      this.proc.stdin.write(`${line}\n`);
    } catch (err) {
      recordNonFatalError("swarmSeedManager", err, "send-line-broken-pipe");
    }
  }

  private ensureProcess(): void {
    if (this.stopping || !this.opts.binaryPath || !this.opts.getEnabled()) return;
    if (this.proc) return;
    if (this.desiredPaths.size === 0) return;

    const args: string[] = [
      "seed",
      "--control-stdin",
      "--max-upload-bps",
      String(this.maxUploadBps()),
    ];
    if (this.opts.bindPort && this.opts.bindPort > 0) {
      args.push("--port", String(this.opts.bindPort));
    }
    if (this.opts.disableTrackers) {
      args.push("--no-trackers");
    }
    if (this.opts.disableLsd) {
      args.push("--no-lsd");
    }
    if (this.pausedAll) {
      args.push("--paused");
    }

    const childEnv: NodeJS.ProcessEnv = { ...(this.opts.env ?? process.env) };
    const pfKey = this.opts.getPiratefaceKey?.();
    if (pfKey && pfKey.trim().length > 0) {
      childEnv["PIRATEFACE_KEY"] = pfKey.trim();
    }

    const proc = spawn(this.opts.binaryPath, args, {
      env: childEnv,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.proc = proc;
    this.stdoutBuf = "";
    this.activePaths.clear();

    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk: string) => {
      this.stdoutBuf += chunk;
      let nl = this.stdoutBuf.indexOf("\n");
      while (nl >= 0) {
        const line = this.stdoutBuf.slice(0, nl).trim();
        this.stdoutBuf = this.stdoutBuf.slice(nl + 1);
        nl = this.stdoutBuf.indexOf("\n");
        if (!line.startsWith("{")) continue;
        this.handleEventLine(line);
      }
    });

    proc.stderr.setEncoding("utf8");
    proc.stderr.on("data", (chunk: string) => {
      const msg = sanitizeSwarmSecretText(chunk.trim());
      if (msg) {
        this.opts.logWarn?.(`[swarm-seed] ${msg}`);
      }
    });

    proc.on("close", () => {
      if (this.proc === proc) {
        this.proc = null;
        this.activeTorrents = 0;
        this.connectedPeers = 0;
        this.lanPeers = 0;
        this.uploadBytesPerSec = 0;
        this.listenPort = 0;
        this.torrents = [];
        this.peers = [];
        this.trackers = [];
        this.activePaths.clear();
        this.seededFileMeta.clear();
        for (const [, waiters] of this.pendingDetachWaiters) {
          for (const w of waiters) w();
        }
        this.pendingDetachWaiters.clear();
        this.emit("change", this.getSnapshot());
      }
    });

    const dlBps = this.maxDownloadBps();
    if (dlBps > 0) {
      this.sendLine(`DL_LIMIT ${dlBps}`);
    }
    for (const p of this.desiredPaths) {
      this.sendLine(`ADD ${p}`);
      this.activePaths.add(p);
    }
    this.sendLine("STATUS");
  }

  private handleEventLine(line: string): void {
    try {
      const ev = JSON.parse(line) as Record<string, unknown>;
      const kind = ev["event"];
      if (kind === "telemetry") {
        this.listenPort = Number(ev["listenPort"]) || this.listenPort;
        this.activeTorrents = Number(ev["activeTorrents"]) || 0;
        this.connectedPeers = Number(ev["connectedPeers"]) || 0;
        this.lanPeers = Number(ev["lanPeers"]) || 0;
        this.uploadBytesPerSec = Number(ev["uploadBytesPerSec"]) || 0;
        this.uploadedBytesTotal = Number(ev["uploadedBytesTotal"]) || this.uploadedBytesTotal;
        if (typeof ev["paused"] === "boolean") {
          this.pausedAll = ev["paused"];
        }
        const rawDisc = ev["discovery"];
        const discSource =
          typeof rawDisc === "object" && rawDisc !== null && !Array.isArray(rawDisc)
            ? {
                ...(typeof ev["natMapped"] === "boolean" ? { natMapped: ev["natMapped"] } : {}),
                ...(typeof ev["natProtocol"] === "string" ? { natProtocol: ev["natProtocol"] } : {}),
                ...(typeof ev["externalPort"] === "number" ? { externalPort: ev["externalPort"] } : {}),
                ...(typeof ev["utpEnabled"] === "boolean" ? { utpEnabled: ev["utpEnabled"] } : {}),
                ...(typeof ev["holepunchAttempts"] === "number"
                  ? { holepunchAttempts: ev["holepunchAttempts"] }
                  : {}),
                ...(typeof ev["holepunchHits"] === "number"
                  ? { holepunchHits: ev["holepunchHits"] }
                  : {}),
                ...(rawDisc as Record<string, unknown>),
              }
            : rawDisc;
        const parsedDisc = parseSwarmDiscovery(discSource);
        if (parsedDisc) this.discovery = parsedDisc;
        if (Array.isArray(ev["trackers"])) {
          this.trackers = parseSwarmTrackers(ev["trackers"]);
        }
        if (Array.isArray(ev["torrents"])) {
          this.torrents = parseSwarmTorrentRows(ev["torrents"]);
        }
        if (Array.isArray(ev["peers"])) {
          this.peers = parseSwarmPeers(ev["peers"]);
        }
        this.emit("change", this.getSnapshot());
      } else if (
        kind === "paused_torrent" ||
        kind === "resumed_torrent" ||
        kind === "verified" ||
        kind === "reannounced" ||
        kind === "paused" ||
        kind === "resumed" ||
        kind === "limited" ||
        kind === "dl_limited"
      ) {
        this.sendLine("STATUS");
        this.emit("change", this.getSnapshot());
      } else if (kind === "added") {
        this.listenPort = Number(ev["listenPort"]) || this.listenPort;
        this.activeTorrents = Number(ev["activeTorrents"]) || this.activeTorrents;
        const p = typeof ev["path"] === "string" ? ev["path"] : "";
        const btmh = typeof ev["btmh"] === "string" ? ev["btmh"] : "";
        const piecesRoot = typeof ev["piecesRoot"] === "string" ? ev["piecesRoot"] : "";
        const bytes = Number(ev["bytes"]) || 0;
        if (p && btmh && piecesRoot) {
          this.seededFileMeta.set(p, { btmh, piecesRoot, bytes });
        }
        this.sendLine("STATUS");
        this.emit("change", this.getSnapshot());
      } else if (kind === "detached") {
        const p = typeof ev["path"] === "string" ? ev["path"] : "";
        this.activeTorrents = Number(ev["activeTorrents"]) || 0;
        if (p) {
          this.seededFileMeta.delete(p);
          const waiters = this.pendingDetachWaiters.get(p);
          if (waiters) {
            this.pendingDetachWaiters.delete(p);
            for (const w of waiters) w();
          }
        }
        this.sendLine("STATUS");
        this.emit("change", this.getSnapshot());
      }
    } catch (err) {
      recordNonFatalError("swarmSeedManager", err, "parse-seed-stdout-line");
    }
  }

  syncVerifiedFiles(paths: readonly string[]): void {
    const normalized = new Set<string>();
    for (const p of paths) {
      if (this.userDetachedPaths.has(p)) continue;
      try {
        if (fs.statSync(p).isFile()) {
          normalized.add(p);
        }
      } catch (err) {
        recordNonFatalError("swarmSeedManager", err, `sync-stat:${p}`);
      }
    }

    for (const existing of [...this.desiredPaths]) {
      if (!normalized.has(existing)) {
        this.desiredPaths.delete(existing);
        if (this.activePaths.has(existing)) {
          this.activePaths.delete(existing);
          this.sendLine(`DETACH ${existing}`);
        }
      }
    }

    for (const next of normalized) {
      this.desiredPaths.add(next);
    }

    if (!this.opts.getEnabled() || this.desiredPaths.size === 0) {
      void this.stopProcessOnly();
      return;
    }

    if (!this.proc) {
      this.ensureProcess();
    } else {
      for (const p of this.desiredPaths) {
        if (!this.activePaths.has(p)) {
          this.activePaths.add(p);
          this.sendLine(`ADD ${p}`);
        }
      }
    }
  }

  async detachPaths(paths: readonly string[]): Promise<void> {
    const waitEffects: Array<Effect.Effect<void>> = [];
    for (const p of paths) {
      this.desiredPaths.delete(p);
      if (this.proc && this.activePaths.has(p)) {
        this.activePaths.delete(p);
        waitEffects.push(
          Effect.callback<void>((resume) => {
            const list = this.pendingDetachWaiters.get(p) ?? [];
            let done = false;
            const finish = (): void => {
              if (done) return;
              done = true;
              resume(Effect.void);
            };
            list.push(finish);
            this.pendingDetachWaiters.set(p, list);
            this.sendLine(`DETACH ${p}`);
            return Effect.sync(() => {
              done = true;
            });
          }).pipe(Effect.timeoutOption(Duration.millis(1500)), Effect.asVoid),
        );
      }
    }
    if (waitEffects.length > 0) {
      await swarmSeedRuntime.runPromise(Effect.all(waitEffects, { concurrency: "unbounded" }));
    }
  }

  addSeedPath(filePath: string): void {
    this.userDetachedPaths.delete(filePath);
    try {
      if (!fs.statSync(filePath).isFile()) return;
    } catch {
      return;
    }
    this.desiredPaths.add(filePath);
    if (!this.opts.getEnabled()) return;
    if (!this.proc) {
      this.ensureProcess();
    } else if (!this.activePaths.has(filePath)) {
      this.activePaths.add(filePath);
      this.sendLine(`ADD ${filePath}`);
    }
  }

  pauseAll(): void {
    this.pausedAll = true;
    if (this.proc) {
      this.sendLine("PAUSE");
    }
    this.emit("change", this.getSnapshot());
  }

  resumeAll(): void {
    this.pausedAll = false;
    if (this.proc) {
      this.sendLine("RESUME");
    }
    this.emit("change", this.getSnapshot());
  }

  pauseTorrent(idOrPath: string): boolean {
    if (!this.proc) return false;
    this.sendLine(`PAUSE_TORRENT ${idOrPath}`);
    return true;
  }

  resumeTorrent(idOrPath: string): boolean {
    const matched = this.findTorrentByIdOrPath(idOrPath);
    if (matched?.filePath) {
      this.userDetachedPaths.delete(matched.filePath);
    }
    if (!this.proc) return false;
    this.pausedAll = false;
    this.sendLine(`RESUME_TORRENT ${idOrPath}`);
    this.emit("change", this.getSnapshot());
    return true;
  }

  verifyTorrent(idOrPath: string): boolean {
    if (!this.proc) return false;
    this.sendLine(`VERIFY ${idOrPath}`);
    return true;
  }

  reannounceTorrent(idOrPath: string): boolean {
    if (!this.proc) return false;
    this.sendLine(`REANNOUNCE ${idOrPath}`);
    return true;
  }

  reannounceAll(): boolean {
    if (!this.proc) return false;
    this.sendLine("REANNOUNCE_ALL");
    return true;
  }

  async detachUserTorrent(idOrPath: string): Promise<boolean> {
    const matched = this.findTorrentByIdOrPath(idOrPath);
    const targetPath = matched?.filePath || (path.isAbsolute(idOrPath) ? idOrPath : "");
    if (targetPath) {
      this.userDetachedPaths.add(targetPath);
      await this.detachPaths([targetPath]);
      if (this.desiredPaths.size === 0) {
        await this.stopProcessOnly();
      }
      this.emit("change", this.getSnapshot());
      return true;
    }
    if (!this.proc) return false;
    this.sendLine(`DETACH ${idOrPath}`);
    return true;
  }

  notifyExternalTransferChange(): void {
    this.emit("change", this.getSnapshot());
  }

  refreshConfig(): void {
    if (!this.opts.getEnabled()) {
      void this.stopProcessOnly();
      this.emit("change", this.getSnapshot());
      return;
    }
    if (!this.proc && this.desiredPaths.size > 0) {
      this.ensureProcess();
    } else if (this.proc) {
      this.sendLine(`LIMIT ${this.maxUploadBps()}`);
      this.sendLine(`DL_LIMIT ${this.maxDownloadBps()}`);
      if (this.pausedAll) {
        this.sendLine("PAUSE");
      }
    }
    this.emit("change", this.getSnapshot());
  }

  private async stopProcessOnly(): Promise<void> {
    const proc = this.proc;
    if (!proc) return;
    this.proc = null;
    this.activePaths.clear();
    this.seededFileMeta.clear();
    this.activeTorrents = 0;
    this.connectedPeers = 0;
    this.lanPeers = 0;
    this.uploadBytesPerSec = 0;
    this.listenPort = 0;
    this.torrents = [];
    this.peers = [];
    this.trackers = [];
    await swarmSeedRuntime.runPromise(
      Effect.callback<void>((resume) => {
        let closed = false;
        const onClose = () => {
          if (closed) return;
          closed = true;
          resume(Effect.void);
        };
        proc.once("close", onClose);
        try {
          proc.stdin.write("QUIT\n");
          proc.stdin.end();
        } catch (err) {
          recordNonFatalError("swarmSeedManager", err, "stop-quit-stdin");
          try {
            proc.kill("SIGTERM");
          } catch (killErr) {
            recordNonFatalError("swarmSeedManager", killErr, "stop-sigterm");
          }
        }
        return Effect.sync(() => {
          proc.off("close", onClose);
          if (!closed) {
            closed = true;
            try {
              proc.kill("SIGKILL");
            } catch (killErr) {
              recordNonFatalError("swarmSeedManager", killErr, "stop-sigkill");
            }
          }
        });
      }).pipe(Effect.timeoutOption(Duration.millis(1500)), Effect.asVoid),
    );
  }

  async stop(): Promise<void> {
    this.stopping = true;
    await this.stopProcessOnly();
  }
}
