/**
 * Phase-locked spinner animation epoch (`--oa-spinner-epoch-ms`).
 *
 * Sets a single shared timestamp custom property on `:root` so concurrently
 * mounted loading spinners animate in lockstep rather than drifting out of phase.
 */

export const SPINNER_EPOCH_CSS_VAR = "--oa-spinner-epoch-ms" as const

let epochMs: number | null = null

export function getSpinnerEpochMs(nowMs = Date.now()): number {
  if (epochMs === null) {
    epochMs = Math.floor(nowMs)
  }
  return epochMs
}

export function initSpinnerEpoch(nowMs = Date.now()): number {
  const value = getSpinnerEpochMs(nowMs)
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.style.setProperty(SPINNER_EPOCH_CSS_VAR, `${value}ms`)
  }
  return value
}

export function resetSpinnerEpochForTests(): void {
  epochMs = null
}
