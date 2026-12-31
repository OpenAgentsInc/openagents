/**
 * Canonical lightweight string/URL formatters shared across host modules and UI screens.
 */

/**
 * Normalizes a host base URL for daemon HTTP requests:
 * trims whitespace, strips trailing slashes, and prepends `http://` when no scheme is present.
 */
export function normalizeHostBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

/** Formats a filesystem path into its trailing 2 path segments (`org/repo` or `~`). */
export function formatShortCwd(cwd: string): string {
  const parts = cwd.split("/").filter(Boolean);
  return parts.length >= 2 ? parts.slice(-2).join("/") : cwd || "~";
}

/** Formats a provider-qualified model ID (`psionic/zeratul`) into its short slug (`zeratul`). */
export function formatShortModel(model: string): string {
  const parts = model.split("/");
  return parts[parts.length - 1] || model;
}
