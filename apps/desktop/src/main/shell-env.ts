// Firm reason: 6 (Off-main-thread worker_threads login-shell environment harvester #14271).
/**
 * Worker-Isolated Login-Shell `PATH` & Toolchain Environment Harvester (`#14271`).
 *
 * Harvests the user's login-shell `PATH` (`zsh -lc 'env -0'`) inside a `worker_threads`
 * worker off the Electron main thread with a hard `<= 5s` deadline and an instant synchronous
 * developer-toolchain fallback (`~/.cargo/bin`, `pnpm`, `homebrew`, `nix`) so cold `BrowserWindow`
 * creation stays `< 150 ms` and never blocks on slow `.zshrc` initialization.
 */
import os, { userInfo } from "node:os"
import path from "node:path"
import { Worker } from "node:worker_threads"

const WORKER_PROBE_TIMEOUT_MS = 4_500

export function resolveUserShell(
  envShell: string | undefined,
  loginShell: string | null | undefined
): string {
  const cleanEnv = envShell?.trim()
  const cleanLogin = loginShell && loginShell !== "unknown" ? loginShell.trim() : ""
  return cleanEnv || cleanLogin || "/bin/sh"
}

export function getUserShell(): string {
  if (process.platform === "win32") {
    return process.env["COMSPEC"] || "powershell.exe"
  }
  try {
    return resolveUserShell(process.env["SHELL"], userInfo().shell)
  } catch {
    return resolveUserShell(process.env["SHELL"], undefined)
  }
}

export function isNushell(shellPath: string): boolean {
  const base = path.basename(shellPath).toLowerCase()
  const lower = shellPath.toLowerCase()
  return base === "nu" || base === "nu.exe" || lower.endsWith("\\nu.exe")
}

export function parseShellEnv(out: Buffer): Record<string, string> {
  const env: Record<string, string> = {}
  for (const entry of out.toString("utf8").split("\0")) {
    if (!entry) continue
    const idx = entry.indexOf("=")
    if (idx <= 0) continue
    env[entry.slice(0, idx)] = entry.slice(idx + 1)
  }
  return env
}

export function buildAugmentedDeveloperPath(
  existingPath: string | undefined,
  homeDir = os.homedir()
): string {
  const defaults =
    process.platform === "win32"
      ? []
      : [
          path.join(homeDir, ".openagents", "bin"),
          path.join(homeDir, ".cargo", "bin"),
          path.join(homeDir, ".local", "share", "pnpm"),
          path.join(homeDir, "Library", "pnpm"),
          path.join(homeDir, ".local", "bin"),
          "/opt/homebrew/bin",
          "/opt/homebrew/sbin",
          "/usr/local/bin",
          "/nix/var/nix/profiles/default/bin",
          "/usr/bin",
          "/bin",
          "/usr/sbin",
          "/sbin"
        ]
  const sep = process.platform === "win32" ? ";" : ":"
  const seen = new Set<string>()
  const merged: Array<string> = []
  for (const seg of [...(existingPath ?? "").split(sep), ...defaults]) {
    const clean = seg.trim()
    if (clean && !seen.has(clean)) {
      seen.add(clean)
      merged.push(clean)
    }
  }
  return merged.join(sep)
}

/**
 * Returns a non-blocking, zero-subprocess environment snapshot augmented with standard
 * developer toolchain directories so cold window startup never blocks on `zsh -ilc`.
 */
export function getFastFallbackShellEnv(): Record<string, string> {
  if (cachedShellEnv) return cachedShellEnv
  const base: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v === "string") base[k] = v
  }
  if (process.platform !== "win32") {
    base["PATH"] = buildAugmentedDeveloperPath(base["PATH"])
  }
  return base
}

const SHELL_PATH_WORKER_SOURCE = `
const { spawn } = require("node:child_process");
const { parentPort, workerData } = require("node:worker_threads");

function probe(shell, mode, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (buf) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(buf);
    };
    const child = spawn(shell, [mode, "-c", "env -0"], {
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true
    });
    const chunks = [];
    child.stdout.on("data", (c) => chunks.push(c));
    child.on("error", () => done(null));
    child.on("close", (code) => {
      done(code === 0 && chunks.length > 0 ? Buffer.concat(chunks) : null);
    });
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch (_) {}
      done(null);
    }, timeoutMs);
  });
}

(async () => {
  const { shell, perAttemptMs } = workerData;
  const out = (await probe(shell, "-l", perAttemptMs)) || (await probe(shell, "-il", perAttemptMs));
  parentPort.postMessage({ raw: out ? out.toString("base64") : null });
})();
`

function runOffThreadShellEnvWorker(
  shell: string,
  timeoutMs = WORKER_PROBE_TIMEOUT_MS
): Promise<Record<string, string> | null> {
  return new Promise((resolve) => {
    let settled = false
    const perAttemptMs = Math.max(400, Math.floor(timeoutMs / 2))
    const worker = new Worker(SHELL_PATH_WORKER_SOURCE, {
      eval: true,
      workerData: { shell, perAttemptMs }
    })
    worker.unref()

    const finish = (val: Record<string, string> | null) => {
      if (settled) return
      settled = true
      clearTimeout(deadline)
      void worker.terminate().catch(() => undefined)
      resolve(val)
    }

    const deadline = setTimeout(() => {
      finish(null)
    }, timeoutMs)
    if (typeof deadline.unref === "function") {
      deadline.unref()
    }

    worker.once("message", (msg: { readonly raw?: string | null }) => {
      if (msg && typeof msg.raw === "string" && msg.raw.length > 0) {
        const parsed = parseShellEnv(Buffer.from(msg.raw, "base64"))
        finish(Object.keys(parsed).length > 0 ? parsed : null)
        return
      }
      finish(null)
    })
    worker.once("error", () => finish(null))
    worker.once("exit", () => finish(null))
  })
}

let cachedShellEnv: Record<string, string> | null = null
let shellEnvPromise: Promise<Record<string, string>> | null = null

export function resetShellEnvCacheForTests(): void {
  cachedShellEnv = null
  shellEnvPromise = null
}

/**
 * Kicks off off-main-thread `shell-path` worker harvesting in the background without blocking
 * Electron `createEarlyWindow()`.
 */
export function prewarmLoginShellEnvOffThread(): void {
  void resolveLoginShellEnv().catch(() => undefined)
}

/**
 * Resolves the user's login shell environment asynchronously via an isolated `worker_threads`
 * `shell-path` worker (falling back cleanly to `getFastFallbackShellEnv()` on timeout/Windows).
 */
export async function resolveLoginShellEnv(options?: {
  readonly shellOverride?: string | undefined
  readonly timeoutMs?: number | undefined
}): Promise<Record<string, string>> {
  if (!options?.shellOverride && cachedShellEnv) return cachedShellEnv
  if (!options?.shellOverride && shellEnvPromise) return shellEnvPromise

  const task = (async () => {
    const base = getFastFallbackShellEnv()

    if (process.platform === "win32" || process.env["OA_SMOKE_EXIT"] === "1") {
      if (!options?.shellOverride) cachedShellEnv = base
      return base
    }

    const shell = options?.shellOverride ?? getUserShell()
    if (isNushell(shell)) {
      if (!options?.shellOverride) cachedShellEnv = base
      return base
    }

    const loaded = await runOffThreadShellEnvWorker(
      shell,
      options?.timeoutMs ?? WORKER_PROBE_TIMEOUT_MS
    )
    if (loaded) {
      const merged: Record<string, string> = { ...loaded, ...base }
      const combinedPath = buildAugmentedDeveloperPath(
        [loaded["PATH"] ?? "", base["PATH"] ?? ""].filter(Boolean).join(":")
      )
      merged["PATH"] = combinedPath
      if (!options?.shellOverride) {
        process.env["PATH"] = combinedPath
        cachedShellEnv = merged
      }
      return merged
    }

    if (!options?.shellOverride) {
      cachedShellEnv = base
    }
    return base
  })()

  if (!options?.shellOverride) {
    shellEnvPromise = task
  }
  return task
}
