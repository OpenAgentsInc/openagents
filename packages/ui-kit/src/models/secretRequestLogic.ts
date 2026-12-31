import { getPlatformBridge, type DesktopBridgeApi } from "@openagentsinc/app-contracts";
import {
  buildSecretProvidedNotice,
  isValidSecretKey,
  toSecretStorageKey,
} from "@openagentsinc/shared/app";
import type {
  NativeSecretStoreWriter,
  SaveSecretResult,
  SecretStoreWriter,
} from "../contracts/index.ts";

export type { NativeSecretStoreWriter, SaveSecretResult, SecretStoreWriter };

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
 * Applies a native `TextInput` edit against the raw secret buffer while displaying
 * masked bullets (`•`). Preserves insertions, pastes, and deletions accurately.
 */
export function applyMaskedSecretEdit(
  currentRaw: string,
  prevDisplayed: string,
  proposedDisplayed: string,
): string {
  let prefix = 0;
  const maxPrefix = Math.min(prevDisplayed.length, proposedDisplayed.length);
  while (prefix < maxPrefix && prevDisplayed[prefix] === proposedDisplayed[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < prevDisplayed.length - prefix &&
    suffix < proposedDisplayed.length - prefix &&
    prevDisplayed[prevDisplayed.length - 1 - suffix] ===
      proposedDisplayed[proposedDisplayed.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const inserted = proposedDisplayed.slice(prefix, proposedDisplayed.length - suffix);
  return `${currentRaw.slice(0, prefix)}${inserted}${currentRaw.slice(Math.max(prefix, currentRaw.length - suffix))}`;
}

/**
 * Fail-closed Keychain write helper for native Mobile surfaces (where platform
 * `setSecureItem` returns `void | boolean` and throws or returns `false` on failure).
 */
export function saveNativeSecretToKeychain(
  key: string,
  rawValue: string,
  writer?: NativeSecretStoreWriter | null,
): SaveSecretResult {
  if (!isValidSecretKey(key)) {
    return { ok: false, error: "Invalid secret key name." };
  }
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return { ok: false, error: "Enter a value before saving to Keychain." };
  }

  const targetWriter =
    writer !== undefined
      ? writer
      : (getPlatformBridge() as NativeSecretStoreWriter | null);
  if (!targetWriter || typeof targetWriter.setSecureItem !== "function") {
    return {
      ok: false,
      error: "Keychain storage is unavailable on this device.",
    };
  }

  const storageKey = toSecretStorageKey(key);
  try {
    if (targetWriter.setSecureItem(storageKey, trimmed) === false) {
      return {
        ok: false,
        error: "Keychain refused to store this secret. Verify Keychain access and retry.",
      };
    }
  } catch {
    return {
      ok: false,
      error: "Keychain storage failed. Your secret was not saved.",
    };
  }

  return {
    ok: true,
    key,
    storageKey,
    notice: buildSecretProvidedNotice(key),
  };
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
