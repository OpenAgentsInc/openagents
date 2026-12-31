/**
 * Zero-Transcript `request_secret` Directive Parser & Confirmation Helpers (`SecretRequest`).
 *
 * Pure TypeScript, zero React/DOM/Electron/Nitro imports — shared across
 * OpenAgents Desktop and OpenAgents Mobile so Autopilot can request credentials
 * via an inline masked card that writes straight to OS Keychain without the
 * secret value ever entering chat transcripts or LLM context.
 */

export const SECRET_REQUEST_BLOCK_LANG = "openagents-secret-request";
export const SECRET_STORAGE_KEY_PREFIX = "oa.secret.";
export const SECRET_KEY_REGEX = /^[A-Za-z0-9._:-]{1,96}$/;

export const MAX_SECRET_LABEL_LENGTH = 120;
export const MAX_SECRET_DESCRIPTION_LENGTH = 400;
export const MAX_SECRET_PLACEHOLDER_LENGTH = 80;

const DISALLOWED_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]+/g;
const COLLAPSE_WHITESPACE_RE = /\s+/g;

export interface SecretRequestDirective {
  readonly key: string;
  readonly label: string;
  readonly description?: string;
  readonly placeholder?: string;
}

export interface SecretProvidedConfirmation {
  readonly key: string;
  readonly provided: true;
  readonly notice: string;
}

/**
 * Strictly validates a secret key name against `/^[A-Za-z0-9._:-]{1,96}$/`
 * and blocks prototype-pollution keys.
 */
export function isValidSecretKey(key: unknown): key is string {
  if (typeof key !== "string") return false;
  if (!SECRET_KEY_REGEX.test(key)) return false;
  if (DISALLOWED_KEYS.has(key)) return false;
  return true;
}

/**
 * Returns the namespaced Keychain storage key (`"oa.secret." + key`).
 * Throws if `key` fails strict validation.
 */
export function toSecretStorageKey(key: string): string {
  if (!isValidSecretKey(key)) {
    throw new RangeError("Invalid secret key name.");
  }
  return `${SECRET_STORAGE_KEY_PREFIX}${key}`;
}

/**
 * Checks whether a Markdown fenced code block language tag targets the
 * structured `openagents-secret-request` directive.
 */
export function isSecretRequestFenceLanguage(language: string): boolean {
  return language.trim().toLowerCase() === SECRET_REQUEST_BLOCK_LANG;
}

/**
 * Sanitizes untrusted display strings (label, description, placeholder) by
 * stripping ASCII control characters, collapsing whitespace, and capping length.
 */
export function sanitizeSecretFieldText(raw: unknown, maxLength: number): string {
  if (typeof raw !== "string") return "";
  const cleaned = raw
    .replace(CONTROL_CHARS_RE, " ")
    .replace(COLLAPSE_WHITESPACE_RE, " ")
    .trim();
  if (!cleaned) return "";
  if (cleaned.length <= maxLength) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

/**
 * Parses the JSON body of an ` ```openagents-secret-request ` fenced block.
 * Returns `null` if the JSON is malformed, not an object, or fails strict key validation.
 * Any `value` / `defaultValue` fields are intentionally ignored to preserve zero-transcript safety.
 */
export function parseSecretRequestBlock(rawContent: string): SecretRequestDirective | null {
  if (typeof rawContent !== "string") return null;
  const trimmed = rawContent.trim();
  if (!trimmed) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }

  const record = parsed as Record<string, unknown>;
  if (!isValidSecretKey(record.key)) {
    return null;
  }

  const label =
    sanitizeSecretFieldText(record.label, MAX_SECRET_LABEL_LENGTH) || record.key;
  const description = sanitizeSecretFieldText(
    record.description,
    MAX_SECRET_DESCRIPTION_LENGTH,
  );
  const placeholder = sanitizeSecretFieldText(
    record.placeholder,
    MAX_SECRET_PLACEHOLDER_LENGTH,
  );

  return {
    key: record.key,
    label,
    ...(description ? { description } : {}),
    ...(placeholder ? { placeholder } : {}),
  };
}

/**
 * Builds the zero-transcript confirmation message confirming a secret was
 * stored in Keychain. By construction, this function does not accept a secret
 * value and can never leak one into chat transcripts.
 */
export function buildSecretProvidedNotice(key: string): string {
  if (!isValidSecretKey(key)) {
    throw new RangeError("Invalid secret key name.");
  }
  return `Saved secret "${key}" directly to Keychain ({ provided: true }).`;
}

/**
 * Builds the structured confirmation payload (`{ key, provided: true, notice }`)
 * for notifying the agent/session without ever exposing the credential value.
 */
export function buildSecretProvidedPayload(key: string): SecretProvidedConfirmation {
  const notice = buildSecretProvidedNotice(key);
  return {
    key,
    provided: true,
    notice,
  };
}
