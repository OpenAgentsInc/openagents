import fs from "node:fs";
import path from "node:path";
import { app } from "electron";
import type { DesktopUpdateStatus } from "@openagentsinc/app-contracts";

let cachedAppVersion: string | null = null;

/**
 * Returns the real OpenAgents Desktop semver version (`package.json`), avoiding Electron's
 * runtime version (e.g. `35.7.5`) when launched unpacked in development mode.
 */
export function resolveDesktopAppVersion(): string {
  if (cachedAppVersion) return cachedAppVersion;
  const raw = app.getVersion() || "";
  if (raw && raw !== process.versions.electron) {
    cachedAppVersion = raw;
    return raw;
  }
  const candidates = [
    path.resolve(__dirname, "../../package.json"),
    path.resolve(process.cwd(), "package.json"),
    path.resolve(process.cwd(), "apps/desktop/package.json"),
  ];
  for (const pkgPath of candidates) {
    try {
      if (!fs.existsSync(pkgPath)) continue;
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
        name?: string;
        version?: string;
      };
      if (typeof pkg.version === "string" && pkg.version.trim().length > 0) {
        cachedAppVersion = pkg.version.trim();
        return cachedAppVersion;
      }
    } catch {
      // try next candidate
    }
  }
  cachedAppVersion = "1.0.0";
  return cachedAppVersion;
}

/**
 * Lightweight GitHub Releases update checker for OpenAgents Desktop.
 * When packaged via `electron-builder`, checks the latest release tag cleanly without
 * crashing unpacked dev launches or introducing third-party telemetry.
 */
const RELEASES_API_URL = "https://api.github.com/repos/OpenAgentsInc/openagents/releases/latest";

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export async function checkDesktopUpdates(): Promise<DesktopUpdateStatus> {
  const currentVersion = resolveDesktopAppVersion();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(RELEASES_API_URL, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": `OpenAgents-Desktop/${currentVersion}`,
      },
      signal: controller.signal,
    });
    if (res.status === 404) {
      return {
        state: "up_to_date",
        currentVersion,
        detail: app.isPackaged ? "You are on the latest build." : "Running local dev build.",
      };
    }
    if (!res.ok) {
      return {
        state: "error",
        currentVersion,
        detail: `Release check returned HTTP ${res.status}`,
      };
    }
    const payload = (await res.json()) as { tag_name?: string; html_url?: string };
    const latestVersion = (payload.tag_name ?? "").replace(/^v/i, "").trim();
    if (!latestVersion) {
      return { state: "up_to_date", currentVersion, detail: "No newer release published." };
    }
    if (compareSemver(latestVersion, currentVersion) > 0) {
      return {
        state: "available",
        currentVersion,
        latestVersion,
        detail: payload.html_url || `Version ${latestVersion} is available.`,
      };
    }
    return {
      state: "up_to_date",
      currentVersion,
      latestVersion,
      detail: "Up to date.",
    };
  } catch (err) {
    return {
      state: "error",
      currentVersion,
      detail: err instanceof Error ? err.message : "Unable to check for updates",
    };
  } finally {
    clearTimeout(timer);
  }
}
