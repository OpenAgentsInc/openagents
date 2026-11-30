// Firm reason: 6 (Pure error sanitizer for Electron auto-updater UI messages — Node/Electron only).

export interface SanitizedUpdaterError {
  readonly missingFeed: boolean
  readonly message: string
}

/**
 * Sanitizes raw `electron-updater` / `HttpError` errors so HTTP headers, URLs,
 * local filesystem paths, and JS stack traces never reach the desktop UI.
 */
export function formatUpdaterError(err: unknown): SanitizedUpdaterError {
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : String(err ?? "")
  const normalized = raw.replace(/\r/g, "")

  if (
    /Cannot find channel\b/i.test(normalized) ||
    /\bHttpError:\s*404\b/i.test(normalized) ||
    /\b404\b/.test(normalized.split("\n")[0] ?? "")
  ) {
    return { missingFeed: true, message: "No update published for this channel yet." }
  }

  if (
    /\b(ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_REFUSED)\b/i.test(
      normalized
    )
  ) {
    return { missingFeed: false, message: "Unable to reach update server." }
  }

  const firstLine = normalized
    .split("\n")[0]!
    .split(/\s+Headers:\s*/i)[0]!
    .split(/\s+at\s+/)[0]!
    .replace(/https?:\/\/\S+/g, "")
    .replace(/\s+/g, " ")
    .trim()

  if (!firstLine) {
    return { missingFeed: false, message: "Update check failed." }
  }

  return {
    missingFeed: false,
    message: firstLine.length > 96 ? `${firstLine.slice(0, 93).trimEnd()}...` : firstLine
  }
}
