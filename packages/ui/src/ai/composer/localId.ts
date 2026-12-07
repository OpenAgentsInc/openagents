/** A short id for a draft item (attachment, chip, stash entry) that never leaves this device. */
export const nextLocalId = (prefix: string): string => {
  if (
    typeof globalThis.crypto !== "undefined" &&
    typeof globalThis.crypto.randomUUID === "function"
  ) {
    return `${prefix}_${globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}
