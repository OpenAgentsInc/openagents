import type { PsiPlatform } from "psi-platform";
import { getPsiPlatform } from "./hostLink.ts";

export type PsionicThemePreference = "oled_dark" | "dark" | "system";

export type PsionicPermissionMode = "bypassPermissions" | "default" | "plan";

export interface PsionicPreferences {
  readonly activeHostId: string | null;
  readonly theme: PsionicThemePreference;
  /** Default permission mode across Psionic Code is always `bypassPermissions`. */
  readonly permissionMode: PsionicPermissionMode;
  readonly pushOptInRelayOrigin: string | null;
}

/** Stored inside durable `Documents/preferences.json` (never `Library/Caches/`). */
export const PREFERENCES_DOCUMENT_PATH = "preferences.json" as const;

export const DEFAULT_PREFERENCES: PsionicPreferences = {
  activeHostId: null,
  theme: "oled_dark",
  permissionMode: "bypassPermissions",
  pushOptInRelayOrigin: null,
};

function normalizeTheme(raw: unknown): PsionicThemePreference {
  switch (raw) {
    case "oled_dark":
    case "dark":
    case "system":
      return raw;
    default:
      return DEFAULT_PREFERENCES.theme;
  }
}

function normalizePermissionMode(raw: unknown): PsionicPermissionMode {
  switch (raw) {
    case "bypassPermissions":
    case "default":
    case "plan":
      return raw;
    default:
      return "bypassPermissions";
  }
}

export function normalizePreferences(raw: unknown): PsionicPreferences {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_PREFERENCES };
  }
  const obj = raw as Record<string, unknown>;
  const activeHostId =
    typeof obj["activeHostId"] === "string" && obj["activeHostId"].trim().length > 0
      ? obj["activeHostId"].trim()
      : null;
  const pushOptInRelayOrigin =
    typeof obj["pushOptInRelayOrigin"] === "string" &&
    obj["pushOptInRelayOrigin"].trim().length > 0
      ? obj["pushOptInRelayOrigin"].trim()
      : null;

  return {
    activeHostId,
    theme: normalizeTheme(obj["theme"]),
    permissionMode: normalizePermissionMode(obj["permissionMode"]),
    pushOptInRelayOrigin,
  };
}

let cachedPreferences: PsionicPreferences | null = null;
let writeChain: Promise<void> = Promise.resolve();

/**
 * Synchronously reads durable `Documents/preferences.json` at cold boot.
 * Always defaults `permissionMode` to `"bypassPermissions"`.
 */
export function loadPreferencesSync(platform: PsiPlatform = getPsiPlatform()): PsionicPreferences {
  try {
    const raw = platform.readDocumentFileSync(PREFERENCES_DOCUMENT_PATH);
    if (!raw || raw.trim().length === 0) {
      cachedPreferences = { ...DEFAULT_PREFERENCES };
      return cachedPreferences;
    }
    const parsed = JSON.parse(raw) as unknown;
    cachedPreferences = normalizePreferences(parsed);
    return cachedPreferences;
  } catch {
    cachedPreferences = { ...DEFAULT_PREFERENCES };
    return cachedPreferences;
  }
}

/**
 * Atomically writes `PsionicPreferences` to durable `Documents/preferences.json`.
 */
export async function savePreferences(
  prefs: PsionicPreferences,
  platform: PsiPlatform = getPsiPlatform(),
): Promise<void> {
  const normalized = normalizePreferences(prefs);
  cachedPreferences = normalized;
  const serialized = JSON.stringify(normalized, null, 2);
  writeChain = writeChain
    .catch(() => undefined)
    .then(() => platform.writeDocumentFile(PREFERENCES_DOCUMENT_PATH, serialized));
  await writeChain;
}

/**
 * Merges a partial patch into durable `Documents/preferences.json` and returns the saved record.
 */
export async function updatePreferences(
  patch: Partial<PsionicPreferences>,
  platform: PsiPlatform = getPsiPlatform(),
): Promise<PsionicPreferences> {
  const current = cachedPreferences ?? loadPreferencesSync(platform);
  const next = normalizePreferences({
    ...current,
    ...patch,
  });
  await savePreferences(next, platform);
  return next;
}
