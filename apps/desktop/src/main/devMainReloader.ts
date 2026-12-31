import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  DesktopDevMainReloadPhase,
  DesktopDevMainReloadResult,
  DesktopDevMainStatus,
} from "@openagentsinc/app-contracts";

export interface CommandRunResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
  readonly error?: string | undefined;
}

export type CommandRunner = (
  cmd: string,
  args: readonly string[],
  options: {
    readonly cwd: string;
    readonly timeoutMs: number;
    readonly env?: NodeJS.ProcessEnv | undefined;
  },
) => Promise<CommandRunResult>;

export interface RelaunchSpawnOptions {
  readonly execPath: string;
  readonly mainEntry: string;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly graceMs: number;
}

export type RelaunchSpawner = (
  options: RelaunchSpawnOptions,
) => Promise<{ readonly ok: boolean; readonly error?: string | undefined }>;

export interface DesktopDevMainReloaderOptions {
  /** Strictly `app.isPackaged`. When `true`, the reloader is completely disabled. */
  readonly isPackaged: boolean;
  /** Path to `apps/desktop` directory. Defaults to `path.resolve(__dirname, "../..")`. */
  readonly desktopDir?: string | undefined;
  /** Electron executable path to spawn on relaunch. Defaults to `process.execPath`. */
  readonly execPath?: string | undefined;
  /** Optional explicit boot commit override (for testing; ignored when `isPackaged` is true). */
  readonly bootCommitOverride?: string | undefined;
  /** Poll interval in milliseconds. Defaults to 30_000 (30s). */
  readonly pollIntervalMs?: number | undefined;
  /** Initial check delay after `start()`. Defaults to 1_500ms. */
  readonly initialDelayMs?: number | undefined;
  /** Minimum interval between focus-triggered checks. Defaults to 10_000ms. */
  readonly focusThrottleMs?: number | undefined;
  /** Grace window to verify the relaunched process stays alive before closing. Defaults to 800ms. */
  readonly relaunchGraceMs?: number | undefined;
  /** Called whenever status changes so main can broadcast to renderer windows. */
  readonly onStatusChange?: ((status: DesktopDevMainStatus) => void) | undefined;
  /** Called ONLY after pull + build + relaunch all succeed. */
  readonly quitApp: () => void;
  /** Injectable command runner for unit tests. */
  readonly runCommand?: CommandRunner | undefined;
  /** Injectable relaunch spawner for unit tests. */
  readonly spawnRelaunch?: RelaunchSpawner | undefined;
  /** Injectable clock for unit tests. */
  readonly now?: (() => number) | undefined;
}

const DISABLED_STATUS: DesktopDevMainStatus = Object.freeze({
  enabled: false,
  stale: false,
  aheadCount: 0,
  needsPull: false,
  phase: "idle",
});

const GIT_SHORT_TIMEOUT_MS = 8_000;
const GIT_FETCH_TIMEOUT_MS = 12_000;
const GIT_PULL_TIMEOUT_MS = 30_000;
const PNPM_INSTALL_TIMEOUT_MS = 120_000;
const PNPM_BUILD_TIMEOUT_MS = 240_000;

export function buildDevCommandEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  delete env.ELECTRON_RUN_AS_NODE;

  const home = os.homedir();
  const extraPaths = [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    path.join(home, ".local/share/pnpm"),
    path.join(home, ".volta/bin"),
    path.join(home, ".fnm/current/bin"),
    path.join(home, "Library/pnpm"),
  ];
  const currentPath = env.PATH ?? "";
  const parts = currentPath.split(path.delimiter).filter(Boolean);
  for (const extra of extraPaths) {
    if (!parts.includes(extra)) {
      parts.push(extra);
    }
  }
  env.PATH = parts.join(path.delimiter);
  return env;
}

export function extractConciseCommandError(result: CommandRunResult, fallback: string): string {
  const combined = `${result.stderr ?? ""}\n${result.stdout ?? ""}`
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const lastLine = combined[combined.length - 1] ?? result.error ?? fallback;
  return lastLine.length > 220 ? `${lastLine.slice(0, 217)}…` : lastLine;
}

const defaultRunCommand: CommandRunner = (cmd, args, options) =>
  new Promise<CommandRunResult>((resolve) => {
    execFile(
      cmd,
      [...args],
      {
        cwd: options.cwd,
        timeout: options.timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        env: options.env ?? buildDevCommandEnv(),
      },
      (err, stdout, stderr) => {
        if (err) {
          resolve({
            ok: false,
            stdout: String(stdout ?? ""),
            stderr: String(stderr ?? ""),
            error: err.message,
          });
          return;
        }
        resolve({
          ok: true,
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? ""),
        });
      },
    );
  });

const defaultSpawnRelaunch: RelaunchSpawner = (options) =>
  new Promise((resolve) => {
    let settled = false;
    const finish = (res: { readonly ok: boolean; readonly error?: string | undefined }) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };

    try {
      const child = spawn(options.execPath, [options.mainEntry], {
        cwd: options.cwd,
        detached: true,
        stdio: "ignore",
        env: options.env,
      });

      if (!child.pid) {
        finish({ ok: false, error: "Failed to spawn relaunched OpenAgents Desktop process." });
        return;
      }

      const timer = setTimeout(() => {
        child.removeListener("error", onError);
        child.removeListener("exit", onExit);
        try {
          child.unref();
        } catch {
          // Best-effort unref.
        }
        finish({ ok: true });
      }, options.graceMs);

      const onError = (err: Error) => {
        clearTimeout(timer);
        finish({ ok: false, error: err.message || "Failed to spawn relaunched app." });
      };

      const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
        clearTimeout(timer);
        finish({
          ok: false,
          error: signal
            ? `Relaunched app terminated early (${signal}).`
            : `Relaunched app exited early (code ${code ?? "unknown"}).`,
        });
      };

      child.once("error", onError);
      child.once("exit", onExit);
    } catch (err) {
      finish({
        ok: false,
        error: err instanceof Error ? err.message : "Failed to spawn relaunched app.",
      });
    }
  });

function statusEquals(a: DesktopDevMainStatus, b: DesktopDevMainStatus): boolean {
  return (
    a.enabled === b.enabled &&
    a.stale === b.stale &&
    a.branch === b.branch &&
    a.bootCommit === b.bootCommit &&
    a.latestCommit === b.latestCommit &&
    a.latestSubject === b.latestSubject &&
    a.aheadCount === b.aheadCount &&
    a.needsPull === b.needsPull &&
    a.phase === b.phase &&
    a.error === b.error
  );
}

/**
 * Development-only `main` branch staleness watcher & safe rebuild/relaunch coordinator.
 *
 * Hard invariants:
 * 1. Completely disabled when `isPackaged === true` (never runs git/pnpm, never polls, never renders).
 * 2. Only active when the unpacked checkout is currently on the `main` branch.
 * 3. Only closes the running app after `git pull --ff-only` (if needed), `pnpm install` (if lockfile
 *    changed), `pnpm --dir apps/desktop build`, and detached relaunch spawn ALL succeed.
 */
export class DesktopDevMainReloader {
  readonly #isPackaged: boolean;
  readonly #desktopDir: string;
  readonly #execPath: string;
  readonly #bootCommitOverride?: string | undefined;
  readonly #pollIntervalMs: number;
  readonly #initialDelayMs: number;
  readonly #focusThrottleMs: number;
  readonly #relaunchGraceMs: number;
  readonly #onStatusChange?: ((status: DesktopDevMainStatus) => void) | undefined;
  readonly #quitApp: () => void;
  readonly #runCommand: CommandRunner;
  readonly #spawnRelaunch: RelaunchSpawner;
  readonly #now: () => number;

  #repoRoot: string | null = null;
  #bootCommit: string | null = null;
  #initialized = false;
  #status: DesktopDevMainStatus = DISABLED_STATUS;
  #pollTimer: ReturnType<typeof setInterval> | null = null;
  #initialTimer: ReturnType<typeof setTimeout> | null = null;
  #lastCheckAtMs = 0;
  #inFlightCheck: Promise<DesktopDevMainStatus> | null = null;
  #inFlightReload: Promise<DesktopDevMainReloadResult> | null = null;
  #stopped = false;

  constructor(options: DesktopDevMainReloaderOptions) {
    this.#isPackaged = options.isPackaged;
    this.#desktopDir = options.desktopDir ?? path.resolve(__dirname, "../..");
    this.#execPath = options.execPath ?? process.execPath;
    this.#bootCommitOverride = options.isPackaged
      ? undefined
      : (options.bootCommitOverride ?? (process.env.OPENAGENTS_DEV_BOOT_COMMIT?.trim() || undefined));
    this.#pollIntervalMs = options.pollIntervalMs ?? 30_000;
    this.#initialDelayMs = options.initialDelayMs ?? 1_500;
    this.#focusThrottleMs = options.focusThrottleMs ?? 10_000;
    this.#relaunchGraceMs = options.relaunchGraceMs ?? 800;
    this.#onStatusChange = options.onStatusChange;
    this.#quitApp = options.quitApp;
    this.#runCommand = options.runCommand ?? defaultRunCommand;
    this.#spawnRelaunch = options.spawnRelaunch ?? defaultSpawnRelaunch;
    this.#now = options.now ?? (() => Date.now());
  }

  getStatus(): DesktopDevMainStatus {
    return this.#isPackaged ? DISABLED_STATUS : this.#status;
  }

  start(): void {
    if (this.#isPackaged || this.#stopped) return;
    if (this.#pollTimer || this.#initialTimer) return;

    this.#initialTimer = setTimeout(() => {
      this.#initialTimer = null;
      if (!this.#stopped) {
        void this.checkNow();
      }
    }, this.#initialDelayMs);
    this.#initialTimer.unref?.();

    this.#pollTimer = setInterval(() => {
      if (!this.#stopped) {
        void this.checkNow();
      }
    }, this.#pollIntervalMs);
    this.#pollTimer.unref?.();
  }

  stop(): void {
    this.#stopped = true;
    if (this.#initialTimer) {
      clearTimeout(this.#initialTimer);
      this.#initialTimer = null;
    }
    if (this.#pollTimer) {
      clearInterval(this.#pollTimer);
      this.#pollTimer = null;
    }
  }

  notifyWindowFocused(): void {
    if (this.#isPackaged || this.#stopped || this.#inFlightReload) return;
    if (this.#now() - this.#lastCheckAtMs < this.#focusThrottleMs) return;
    void this.checkNow();
  }

  #setStatus(next: DesktopDevMainStatus): DesktopDevMainStatus {
    const changed = !statusEquals(this.#status, next);
    this.#status = next;
    if (changed) {
      this.#onStatusChange?.(next);
    }
    return next;
  }

  #setPhase(phase: DesktopDevMainReloadPhase, error?: string): DesktopDevMainStatus {
    return this.#setStatus({
      ...this.#status,
      phase,
      error,
      checkedAt: this.#now(),
    });
  }

  async #ensureInitialized(): Promise<boolean> {
    if (this.#isPackaged) return false;
    if (this.#initialized) {
      return Boolean(this.#repoRoot && this.#bootCommit);
    }
    this.#initialized = true;

    const topRes = await this.#runCommand(
      "git",
      ["rev-parse", "--show-toplevel"],
      { cwd: this.#desktopDir, timeoutMs: GIT_SHORT_TIMEOUT_MS },
    );
    const root = topRes.ok ? topRes.stdout.trim() : "";
    if (!root || !fs.existsSync(path.join(root, "apps", "desktop", "package.json"))) {
      return false;
    }

    let bootCommit = this.#bootCommitOverride ?? "";
    if (!bootCommit) {
      const headRes = await this.#runCommand(
        "git",
        ["rev-parse", "HEAD"],
        { cwd: root, timeoutMs: GIT_SHORT_TIMEOUT_MS },
      );
      bootCommit = headRes.ok ? headRes.stdout.trim() : "";
    }
    if (!bootCommit) {
      return false;
    }

    this.#repoRoot = root;
    this.#bootCommit = bootCommit;
    return true;
  }

  async #countCommits(repoRoot: string, range: string): Promise<number> {
    const res = await this.#runCommand(
      "git",
      ["rev-list", "--count", range],
      { cwd: repoRoot, timeoutMs: GIT_SHORT_TIMEOUT_MS },
    );
    if (!res.ok) return 0;
    const parsed = Number.parseInt(res.stdout.trim(), 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }

  async checkNow(): Promise<DesktopDevMainStatus> {
    if (this.#isPackaged) {
      return DISABLED_STATUS;
    }
    if (this.#inFlightReload) {
      return this.#status;
    }
    if (this.#inFlightCheck) {
      return this.#inFlightCheck;
    }

    const run = this.#performCheck().finally(() => {
      this.#inFlightCheck = null;
    });
    this.#inFlightCheck = run;
    return run;
  }

  async #performCheck(): Promise<DesktopDevMainStatus> {
    this.#lastCheckAtMs = this.#now();

    const ready = await this.#ensureInitialized();
    if (!ready || !this.#repoRoot || !this.#bootCommit) {
      return this.#setStatus(DISABLED_STATUS);
    }

    const repoRoot = this.#repoRoot;
    const bootCommit = this.#bootCommit;

    const branchRes = await this.#runCommand(
      "git",
      ["rev-parse", "--abbrev-ref", "HEAD"],
      { cwd: repoRoot, timeoutMs: GIT_SHORT_TIMEOUT_MS },
    );
    const branch = branchRes.ok ? branchRes.stdout.trim() : "";
    if (branch !== "main") {
      return this.#setStatus({
        enabled: false,
        stale: false,
        aheadCount: 0,
        needsPull: false,
        phase: "idle",
        checkedAt: this.#now(),
      });
    }

    // Best-effort fetch of origin/main; offline failures still allow detecting local main updates.
    await this.#runCommand(
      "git",
      ["fetch", "origin", "main", "--quiet"],
      { cwd: repoRoot, timeoutMs: GIT_FETCH_TIMEOUT_MS },
    );

    const localHeadRes = await this.#runCommand(
      "git",
      ["rev-parse", "HEAD"],
      { cwd: repoRoot, timeoutMs: GIT_SHORT_TIMEOUT_MS },
    );
    const localHead = localHeadRes.ok ? localHeadRes.stdout.trim() : "";
    if (!localHead) {
      return this.#setStatus(DISABLED_STATUS);
    }

    const remoteHeadRes = await this.#runCommand(
      "git",
      ["rev-parse", "--verify", "origin/main"],
      { cwd: repoRoot, timeoutMs: GIT_SHORT_TIMEOUT_MS },
    );
    const remoteHead = remoteHeadRes.ok ? remoteHeadRes.stdout.trim() : "";

    const behindOriginCount =
      remoteHead && remoteHead !== localHead
        ? await this.#countCommits(repoRoot, "HEAD..origin/main")
        : 0;
    const needsPull = behindOriginCount > 0;
    const latestCommit = needsPull && remoteHead ? remoteHead : localHead;
    const stale = latestCommit !== bootCommit;

    let aheadCount = 0;
    let latestSubject: string | undefined;
    if (stale) {
      const counted = await this.#countCommits(repoRoot, `${bootCommit}..${latestCommit}`);
      aheadCount = counted > 0 ? counted : 1;
      const subjectRes = await this.#runCommand(
        "git",
        ["log", "-1", "--format=%s", latestCommit],
        { cwd: repoRoot, timeoutMs: GIT_SHORT_TIMEOUT_MS },
      );
      const subject = subjectRes.ok ? subjectRes.stdout.trim() : "";
      if (subject) latestSubject = subject;
    }

    const preserveError = this.#status.phase === "error" && stale;
    return this.#setStatus({
      enabled: true,
      stale,
      branch,
      bootCommit,
      latestCommit,
      latestSubject,
      aheadCount,
      needsPull,
      phase: preserveError ? "error" : "idle",
      error: preserveError ? this.#status.error : undefined,
      checkedAt: this.#now(),
    });
  }

  async reload(): Promise<DesktopDevMainReloadResult> {
    if (this.#isPackaged) {
      return { ok: false, error: "Dev main reload is disabled in packaged builds." };
    }
    if (this.#inFlightReload) {
      return { ok: false, error: "Reload is already in progress." };
    }

    const run = this.#performReload().finally(() => {
      this.#inFlightReload = null;
    });
    this.#inFlightReload = run;
    return run;
  }

  async #performReload(): Promise<DesktopDevMainReloadResult> {
    const ready = await this.#ensureInitialized();
    if (!ready || !this.#repoRoot || !this.#bootCommit) {
      const error = "OpenAgents Desktop is not running from a local git repository.";
      this.#setPhase("error", error);
      return { ok: false, error };
    }

    const repoRoot = this.#repoRoot;
    const bootCommit = this.#bootCommit;
    const cmdEnv = buildDevCommandEnv();

    const branchRes = await this.#runCommand(
      "git",
      ["rev-parse", "--abbrev-ref", "HEAD"],
      { cwd: repoRoot, timeoutMs: GIT_SHORT_TIMEOUT_MS, env: cmdEnv },
    );
    const branch = branchRes.ok ? branchRes.stdout.trim() : "";
    if (branch !== "main") {
      const error = `Current branch is "${branch || "detached"}"; switch to main to reload.`;
      this.#setPhase("error", error);
      return { ok: false, error };
    }

    // 1. Fetch & fast-forward pull origin/main if behind.
    this.#setPhase("pulling");
    await this.#runCommand(
      "git",
      ["fetch", "origin", "main", "--quiet"],
      { cwd: repoRoot, timeoutMs: GIT_FETCH_TIMEOUT_MS, env: cmdEnv },
    );
    const behindOrigin = await this.#countCommits(repoRoot, "HEAD..origin/main");
    if (behindOrigin > 0) {
      const pullRes = await this.#runCommand(
        "git",
        ["pull", "--ff-only", "origin", "main"],
        { cwd: repoRoot, timeoutMs: GIT_PULL_TIMEOUT_MS, env: cmdEnv },
      );
      if (!pullRes.ok) {
        const error = extractConciseCommandError(
          pullRes,
          "git pull --ff-only origin main failed.",
        );
        this.#setPhase("error", error);
        return { ok: false, error };
      }
    }

    // 2. Refresh workspace links if lockfile or desktop manifest changed since boot.
    const diffRes = await this.#runCommand(
      "git",
      [
        "diff",
        "--name-only",
        `${bootCommit}..HEAD`,
        "--",
        "pnpm-lock.yaml",
        "package.json",
        "apps/desktop/package.json",
      ],
      { cwd: repoRoot, timeoutMs: GIT_SHORT_TIMEOUT_MS, env: cmdEnv },
    );
    if (diffRes.ok && diffRes.stdout.trim().length > 0) {
      this.#setPhase("installing");
      const installRes = await this.#runCommand(
        "pnpm",
        ["install", "--prefer-offline"],
        { cwd: repoRoot, timeoutMs: PNPM_INSTALL_TIMEOUT_MS, env: cmdEnv },
      );
      if (!installRes.ok) {
        const error = extractConciseCommandError(installRes, "pnpm install failed.");
        this.#setPhase("error", error);
        return { ok: false, error };
      }
    }

    // 3. Rebuild OpenAgents Desktop (main, preload, psionic-acp worker, security gate, renderer).
    this.#setPhase("building");
    const buildRes = await this.#runCommand(
      "pnpm",
      ["--dir", "apps/desktop", "build"],
      { cwd: repoRoot, timeoutMs: PNPM_BUILD_TIMEOUT_MS, env: cmdEnv },
    );
    if (!buildRes.ok) {
      const error = extractConciseCommandError(buildRes, "Desktop rebuild failed.");
      this.#setPhase("error", error);
      return { ok: false, error };
    }

    const mainEntry = path.join(this.#desktopDir, "dist", "main", "index.cjs");
    if (!fs.existsSync(mainEntry)) {
      const error = `Built entrypoint missing: ${mainEntry}`;
      this.#setPhase("error", error);
      return { ok: false, error };
    }

    // 4. Relaunch from the newly built main bundle; only close the current app if spawn survives.
    this.#setPhase("relaunching");
    const relaunchEnv: NodeJS.ProcessEnv = { ...cmdEnv };
    delete relaunchEnv.OPENAGENTS_DEV_BOOT_COMMIT;

    const spawnRes = await this.#spawnRelaunch({
      execPath: this.#execPath,
      mainEntry,
      cwd: this.#desktopDir,
      env: relaunchEnv,
      graceMs: this.#relaunchGraceMs,
    });
    if (!spawnRes.ok) {
      const error = spawnRes.error ?? "Failed to reopen OpenAgents Desktop.";
      this.#setPhase("error", error);
      return { ok: false, error };
    }

    // Success: schedule clean quit after IPC reply flushes to renderer.
    setTimeout(() => {
      this.#quitApp();
    }, 80);

    return { ok: true };
  }
}
