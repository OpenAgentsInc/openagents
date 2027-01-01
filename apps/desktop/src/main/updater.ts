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

const GCS_LATEST_MANIFEST_URL =
  "https://storage.googleapis.com/openagentsgemini-cli-releases/desktop/latest/release-manifest.json";
const DOWNLOAD_PAGE_URL = "https://openagents.com/download";

interface ParsedSemver {
  readonly core: readonly [number, number, number];
  readonly prerelease: readonly (string | number)[];
}

function parseSemver(raw: string): ParsedSemver {
  const cleaned = raw.replace(/^v/i, "").trim();
  const [corePart = "0.0.0", prePart] = cleaned.split("-", 2);
  const nums = corePart.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const core: [number, number, number] = [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0];
  if (!prePart) {
    return { core, prerelease: [] };
  }
  // Split prerelease into alphabetic and numeric tokens so rc19 > rc18 > rc9.
  const tokens: (string | number)[] = [];
  for (const seg of prePart.split(".")) {
    const matches = seg.match(/[A-Za-z]+|\d+/g) ?? [seg];
    for (const m of matches) {
      tokens.push(/^\d+$/.test(m) ? Number.parseInt(m, 10) : m.toLowerCase());
    }
  }
  return { core, prerelease: tokens };
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i++) {
    const diff = pa.core[i] - pb.core[i];
    if (diff !== 0) return diff;
  }
  const aHasPre = pa.prerelease.length > 0;
  const bHasPre = pb.prerelease.length > 0;
  // Stable release (no prerelease) is newer than any prerelease of the same core version.
  if (!aHasPre && !bHasPre) return 0;
  if (!aHasPre && bHasPre) return 1;
  if (aHasPre && !bHasPre) return -1;

  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i++) {
    const ta = pa.prerelease[i];
    const tb = pb.prerelease[i];
    if (ta === undefined) return -1;
    if (tb === undefined) return 1;
    if (typeof ta === "number" && typeof tb === "number") {
      if (ta !== tb) return ta - tb;
    } else {
      const cmp = String(ta).localeCompare(String(tb));
      if (cmp !== 0) return cmp;
    }
  }
  return 0;
}

export async function checkDesktopUpdates(): Promise<DesktopUpdateStatus> {
  const currentVersion = resolveDesktopAppVersion();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(GCS_LATEST_MANIFEST_URL, {
      headers: {
        Accept: "application/json",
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
    const payload = (await res.json()) as { version?: string; tag?: string };
    const latestVersion = (payload.version ?? payload.tag ?? "").replace(/^v/i, "").trim();
    if (!latestVersion) {
      return { state: "up_to_date", currentVersion, detail: "No newer release published." };
    }
    if (compareSemver(latestVersion, currentVersion) > 0) {
      return {
        state: "available",
        currentVersion,
        latestVersion,
        detail: `Version ${latestVersion} is available at ${DOWNLOAD_PAGE_URL}.`,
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
