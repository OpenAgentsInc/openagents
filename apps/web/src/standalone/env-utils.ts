// Firm reason: 6 (Approved apps/web strict TypeScript standalone CLI shared utilities, #14322).
import fs from "node:fs"

export type JsonRecord = Record<string, unknown>

export const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export const parseJsonSafe = (raw: string): { readonly ok: true; readonly value: unknown } | { readonly ok: false } => {
  try {
    return { ok: true, value: JSON.parse(raw) as unknown }
  } catch {
    return { ok: false }
  }
}

export const parseJsonOrNull = (raw: string): unknown => {
  const parsed = parseJsonSafe(raw)
  return parsed.ok ? parsed.value : null
}

export const asString = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback

export const asOptionalString = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined

export const asNumber = (value: unknown, fallback = 0): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback

export const asOptionalNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined

export const asBoolean = (value: unknown, fallback = false): boolean =>
  typeof value === "boolean" ? value : fallback

export const parseEnvFile = (filePath: string): Record<string, string> => {
  const out: Record<string, string> = {}
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    for (const line of raw.split("\n")) {
      const t = line.trim()
      if (!t || t.startsWith("#")) continue
      const eq = t.indexOf("=")
      if (eq <= 0) continue
      const k = t.slice(0, eq).trim()
      let v = t.slice(eq + 1).trim()
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1)
      }
      out[k] = v
    }
  } catch {
    // ignore missing/unreadable file
  }
  return out
}
