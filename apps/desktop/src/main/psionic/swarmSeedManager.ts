// Firm reason: 6 (Electron desktop main-process lifecycle adapter supervising native Coax openagents-swarm seed & fetch child processes #14369).

import { spawn, type ChildProcessByStdio } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import type {
  LocalModelDownloadSource,
  LocalModelSwarmSeedingSnapshot,
} from "@openagentsinc/shared/electron-bridge.ts";
import type { SwarmLocator } from "./catalog.ts";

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

  for (const candidate of candidates) {
    try {
      const st = fs.statSync(candidate);
      if (st.isFile() && st.size > 0) {
        return candidate;
      }
    } catch {
      // Check next candidate.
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

  return await new Promise<{ readonly lastEvent: SwarmFetchProgressEvent | null }>(
    (resolve, reject) => {
      const child = spawn(opts.binaryPath, args, {
        env: childEnv,
        stdio: ["ignore", "pipe", "pipe"],
      });

      let lastEvent: SwarmFetchProgressEvent | null = null;
      let stdoutBuf = "";
      let stderrBuf = "";
      let settled = false;

      const onAbort = (): void => {
        try {
          child.kill("SIGTERM");
        } catch {
          // Ignore kill error.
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
            opts.onProgress(ev);
          } catch {
            // Ignore malformed stdout line.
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
        reject(err);
      });

      child.on("close", (code) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (opts.signal.aborted) {
          reject(new Error("Download aborted."));
          return;
        }
        if (code === 0) {
          resolve({ lastEvent });
        } else {
          const detail = stderrBuf.trim() || `openagents-swarm fetch exited with code ${String(code)}`;
          reject(new Error(detail));
        }
      });
    },
  );
}

export interface SwarmSeedManagerOptions {
  readonly binaryPath: string | null;
  readonly getEnabled: () => boolean;
  readonly getMaxUploadMbps: () => number;
  readonly getHfFirst: () => boolean;
  readonly hasPiratefaceKey: () => boolean;
  readonly isOnBattery?: (() => boolean) | undefined;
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

export class SwarmSeedManager extends EventEmitter {
  private readonly opts: SwarmSeedManagerOptions;
  private proc: ChildProcessByStdio<Writable, Readable, Readable> | null = null;
  private stdoutBuf = "";
  private readonly desiredPaths = new Set<string>();
  private readonly activePaths = new Set<string>();
  private readonly seededFileMeta = new Map<string, SeededFileMetadata>();
  private readonly pendingDetachWaiters = new Map<string, Array<() => void>>();
  private listenPort = 0;
  private activeTorrents = 0;
  private connectedPeers = 0;
  private uploadBytesPerSec = 0;
  private uploadedBytesTotal = 0;
  private onBattery = false;
  private stopping = false;

  constructor(opts: SwarmSeedManagerOptions) {
    super();
    this.opts = opts;
    this.onBattery = opts.isOnBattery?.() ?? false;
  }

  getListenPort(): number {
    return this.listenPort;
  }

  getSeededFileInfo(filePath: string): SeededFileMetadata | null {
    return this.seededFileMeta.get(filePath) ?? null;
  }

  getSnapshot(): LocalModelSwarmSeedingSnapshot {
    const enabled = this.opts.getEnabled();
    const pausedOnBattery = enabled && this.onBattery;
    return {
      enabled,
      pausedOnBattery,
      activeTorrents: enabled ? this.activeTorrents : 0,
      connectedPeers: enabled ? this.connectedPeers : 0,
      uploadBytesPerSec: enabled && !pausedOnBattery ? this.uploadBytesPerSec : 0,
      uploadedBytesTotal: this.uploadedBytesTotal,
      maxUploadMbps: this.opts.getMaxUploadMbps(),
      hfFirst: this.opts.getHfFirst(),
      piratefaceKeyConfigured: this.opts.hasPiratefaceKey(),
      binaryAvailable: this.opts.binaryPath !== null,
    };
  }

  private maxUploadBps(): number {
    const mbps = this.opts.getMaxUploadMbps();
    if (!Number.isFinite(mbps) || mbps <= 0) {
      return -1; // unlimited
    }
    return Math.round(mbps * 1024 * 1024);
  }

  private sendLine(line: string): void {
    if (!this.proc || this.proc.killed || !this.proc.stdin.writable) return;
    try {
      this.proc.stdin.write(`${line}\n`);
    } catch {
      // Ignore broken pipe during teardown.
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
    if (this.onBattery) {
      args.push("--paused");
    }

    const proc = spawn(this.opts.binaryPath, args, {
      env: this.opts.env ?? process.env,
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
      const msg = chunk.trim();
      if (msg) {
        this.opts.logWarn?.(`[swarm-seed] ${msg}`);
      }
    });

    proc.on("close", () => {
      if (this.proc === proc) {
        this.proc = null;
        this.activeTorrents = 0;
        this.connectedPeers = 0;
        this.uploadBytesPerSec = 0;
        this.listenPort = 0;
        this.activePaths.clear();
        this.seededFileMeta.clear();
        for (const [, waiters] of this.pendingDetachWaiters) {
          for (const w of waiters) w();
        }
        this.pendingDetachWaiters.clear();
        this.emit("change", this.getSnapshot());
      }
    });

    for (const p of this.desiredPaths) {
      this.sendLine(`ADD ${p}`);
      this.activePaths.add(p);
    }
  }

  private handleEventLine(line: string): void {
    try {
      const ev = JSON.parse(line) as Record<string, unknown>;
      const kind = ev["event"];
      if (kind === "telemetry") {
        this.listenPort = Number(ev["listenPort"]) || this.listenPort;
        this.activeTorrents = Number(ev["activeTorrents"]) || 0;
        this.connectedPeers = Number(ev["connectedPeers"]) || 0;
        this.uploadBytesPerSec = Number(ev["uploadBytesPerSec"]) || 0;
        this.uploadedBytesTotal = Number(ev["uploadedBytesTotal"]) || this.uploadedBytesTotal;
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
        this.emit("change", this.getSnapshot());
      }
    } catch {
      // Ignore malformed line.
    }
  }

  syncVerifiedFiles(paths: readonly string[]): void {
    const normalized = new Set<string>();
    for (const p of paths) {
      try {
        if (fs.statSync(p).isFile()) {
          normalized.add(p);
        }
      } catch {
        // Skip missing file.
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
    const waits: Array<Promise<void>> = [];
    for (const p of paths) {
      this.desiredPaths.delete(p);
      if (this.proc && this.activePaths.has(p)) {
        this.activePaths.delete(p);
        waits.push(
          new Promise<void>((resolve) => {
            const list = this.pendingDetachWaiters.get(p) ?? [];
            let done = false;
            const finish = (): void => {
              if (done) return;
              done = true;
              clearTimeout(timer);
              resolve();
            };
            const timer = setTimeout(finish, 1500);
            list.push(finish);
            this.pendingDetachWaiters.set(p, list);
            this.sendLine(`DETACH ${p}`);
          }),
        );
      }
    }
    if (waits.length > 0) {
      await Promise.all(waits);
    }
  }

  setBatteryPower(onBattery: boolean): void {
    if (this.onBattery === onBattery) return;
    this.onBattery = onBattery;
    if (this.proc) {
      this.sendLine(onBattery ? "PAUSE" : "RESUME");
    }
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
      this.sendLine(this.onBattery ? "PAUSE" : "RESUME");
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
    this.uploadBytesPerSec = 0;
    this.listenPort = 0;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        try {
          proc.kill("SIGKILL");
        } catch {
          // Ignore.
        }
        resolve();
      }, 1500);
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
        } catch {
          // Ignore.
        }
      }
    });
  }

  async stop(): Promise<void> {
    this.stopping = true;
    await this.stopProcessOnly();
  }
}
