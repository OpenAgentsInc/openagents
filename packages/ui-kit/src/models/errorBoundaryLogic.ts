import { redactSecrets } from "@openagentsinc/shared/app";

export const DEFAULT_ERROR_MESSAGE = "An unexpected rendering error occurred.";
export const DEFAULT_MAX_ERROR_LENGTH = 240;

/**
 * Formats an unknown thrown value into a single-line, secret-redacted message
 * safe to display in Coder Noir fallback UI or write to diagnostic logs.
 */
export function formatBoundaryError(
  error: unknown,
  maxLength: number = DEFAULT_MAX_ERROR_LENGTH,
): string {
  let raw = "";
  if (error instanceof Error) {
    raw = error.message || error.name || "";
  } else if (typeof error === "string") {
    raw = error;
  } else if (error !== null && error !== undefined) {
    try {
      raw = String(error);
    } catch {
      raw = "";
    }
  }

  const normalized = raw.replace(/\s+/g, " ").trim();
  if (!normalized) {
    return DEFAULT_ERROR_MESSAGE;
  }

  const redacted = redactSecrets(normalized);
  if (maxLength > 1 && redacted.length > maxLength) {
    return `${redacted.slice(0, maxLength - 1).trimEnd()}…`;
  }
  return redacted;
}

/**
 * Formats a secret-redacted diagnostic log line for `componentDidCatch`.
 */
export function formatBoundaryLog(
  scope: string,
  error: unknown,
  componentStack?: string | null,
): string {
  const message = formatBoundaryError(error, 1000);
  const stackPart = componentStack ? `\n${redactSecrets(componentStack.trim())}` : "";
  return `[ErrorBoundary:${scope}] ${message}${stackPart}`;
}

/**
 * Returns true if two `resetKeys` arrays differ in length or by `Object.is` at any index.
 */
export function haveResetKeysChanged(
  prev?: readonly unknown[],
  next?: readonly unknown[],
): boolean {
  const a = prev ?? [];
  const b = next ?? [];
  if (a.length !== b.length) {
    return true;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (!Object.is(a[i], b[i])) {
      return true;
    }
  }
  return false;
}
