// Firm reason: 6 (Approved apps/web strict TypeScript shared record/json helpers for standalone desktop-host-bridge, #14322).
export type UnknownRecord = Record<string, unknown>

export const isObj = (v: unknown): v is UnknownRecord =>
  typeof v === "object" && v !== null && !Array.isArray(v)

export const asObj = (v: unknown): UnknownRecord =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as UnknownRecord) : {}

export const errCode = (err: unknown): string =>
  isObj(err) && typeof err["code"] === "string" ? err["code"] : ""

export const errNumCode = (err: unknown): number | undefined =>
  isObj(err) && typeof err["code"] === "number" ? err["code"] : undefined

export const errStatus = (err: unknown): number | undefined =>
  isObj(err) && typeof err["status"] === "number" ? err["status"] : undefined
