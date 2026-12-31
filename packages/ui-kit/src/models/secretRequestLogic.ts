import type { DesktopBridgeApi } from "@openagentsinc/app-contracts";
import {
  buildSecretProvidedNotice,
  isValidSecretKey,
  toSecretStorageKey,
} from "@openagentsinc/shared/app";
import type { SaveSecretResult, SecretStoreWriter } from "../contracts/index.ts";

export type { SaveSecretResult, SecretStoreWriter };

function resolveDesktopSecretWriter(
  override?: SecretStoreWriter | null,
): SecretStoreWriter | null {
  if (override !== undefined) return override;
  const api = (
    globalThis as { window?: { openAgentsDesktop?: DesktopBridgeApi } }
  ).window?.openAgentsDesktop;
  return api ?? null;
}

/**
 * Fail-closed Keychain write helper for `SecretRequestCard`.
 * Validates the key strictly, writes directly to `setSecureItem("oa.secret." + key, value)`,
 * and guarantees the returned result/error never echoes the raw secret value.
 */
export function saveSecretToKeychain(
  key: string,
  rawValue: string,
  desktopApi?: SecretStoreWriter | null,
): SaveSecretResult {
  if (!isValidSecretKey(key)) {
    return { ok: false, error: "Invalid secret key name." };
  }
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return { ok: false, error: "Enter a value before saving to Keychain." };
  }

  const writer = resolveDesktopSecretWriter(desktopApi);
  if (!writer || typeof writer.setSecureItem !== "function") {
    return {
      ok: false,
      error: "Keychain storage is unavailable in this environment.",
    };
  }

  const storageKey = toSecretStorageKey(key);
  let stored = false;
  try {
    stored = writer.setSecureItem(storageKey, trimmed) === true;
  } catch {
    return {
      ok: false,
      error: "Keychain storage failed. Your secret was not saved.",
    };
  }

  if (!stored) {
    return {
      ok: false,
      error: "Keychain refused to store this secret. Verify OS Keychain access and retry.",
    };
  }

  return {
    ok: true,
    key,
    storageKey,
    notice: buildSecretProvidedNotice(key),
  };
}
