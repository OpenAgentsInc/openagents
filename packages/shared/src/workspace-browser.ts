/**
 * Shared `#authority` mirror (`runtime/cloud/workspace-browser-policy.coax`) and types
 * for Batched Cloud Browser Execution, Single-Writer Profile Leases & Recorded Replay (#14533).
 */

export const BROWSER_MIN_LEASE_TTL_MS = 5_000
export const BROWSER_MAX_LEASE_TTL_MS = 900_000
export const BROWSER_DEFAULT_LEASE_TTL_MS = 60_000
export const BROWSER_MAX_BATCH_STEPS = 50
export const BROWSER_MAX_SELECTOR_LEN = 512

export type BrowserLeaseDecision =
  | "grant_new"
  | "renew_holder"
  | "reject_profile_in_use"
  | "reject_bad_ttl"

export type BrowserBatchStepVerb =
  | "navigate"
  | "snapshot"
  | "click"
  | "fill"
  | "select"
  | "extract_text"
  | "wait_for"

export type BrowserBatchStepDecision =
  | "admit"
  | "reject_batch_bounds"
  | "reject_password"
  | "reject_bad_target"
  | "pause_approval"

export type BrowserReplayDriftDecision =
  | "replay_ok"
  | "origin_redirect_blocked"
  | "dom_drift_detected"

export interface BrowserBatchStepSpec {
  readonly op: BrowserBatchStepVerb
  readonly url?: string | undefined
  readonly ref?: string | undefined
  readonly selector?: string | undefined
  readonly label?: string | undefined
  readonly field_type?: string | undefined
  readonly value?: string | undefined
  readonly approval_token?: string | undefined
}

export interface BrowserLandmarkExpectation {
  readonly role?: string | undefined
  readonly label: string
  readonly ref?: string | undefined
}

const PASSWORD_HINT_RE =
  /(?:^|[_.\-\s])(password|passwd|passcode|raw_password|user_password)(?:$|[_.\-\s])/i

export const isPasswordFieldStep = (step: {
  readonly field_type?: string | undefined
  readonly selector?: string | undefined
  readonly label?: string | undefined
}): boolean => {
  if ((step.field_type ?? "").trim().toLowerCase() === "password") return true
  if (step.selector && PASSWORD_HINT_RE.test(step.selector)) return true
  if (step.label && PASSWORD_HINT_RE.test(step.label)) return true
  return false
}

export const admitBrowserProfileLease = (params: {
  readonly hasActiveLease: boolean
  readonly leaseExpiresAtMs: number
  readonly nowMs: number
  readonly sameHolder: boolean
  readonly requestedTtlMs: number
}): BrowserLeaseDecision => {
  if (
    !Number.isInteger(params.requestedTtlMs) ||
    params.requestedTtlMs < BROWSER_MIN_LEASE_TTL_MS ||
    params.requestedTtlMs > BROWSER_MAX_LEASE_TTL_MS
  ) {
    return "reject_bad_ttl"
  }
  if (!params.hasActiveLease || params.nowMs >= params.leaseExpiresAtMs) {
    return "grant_new"
  }
  if (params.sameHolder) {
    return "renew_holder"
  }
  return "reject_profile_in_use"
}

export const isValidBrowserElementRef = (ref: string): boolean =>
  ref.length >= 2 && ref.length <= 7 && /^e[1-9][0-9]{0,5}$/.test(ref)

export const stepRequiresElementTarget = (op: BrowserBatchStepVerb): boolean =>
  op === "click" || op === "fill" || op === "select" || op === "extract_text"

export const mapBatchVerbToVaultActionKind = (op: BrowserBatchStepVerb): string => {
  switch (op) {
    case "navigate":
      return "navigate_granted"
    case "snapshot":
      return "snapshot_a11y"
    case "extract_text":
      return "extract_dom"
    case "wait_for":
      return "wait"
    case "click":
      return "click"
    case "fill":
    case "select":
      return "fill_form"
  }
}

export const admitBrowserBatchStep = (params: {
  readonly batchLen: number
  readonly stepNeedsTarget: boolean
  readonly hasValidElemRef: boolean
  readonly selectorLen: number
  readonly isPasswordField: boolean
  readonly isWriteRisk: boolean
  readonly hasStepApproval: boolean
}): BrowserBatchStepDecision => {
  if (params.batchLen < 1 || params.batchLen > BROWSER_MAX_BATCH_STEPS) {
    return "reject_batch_bounds"
  }
  if (params.isPasswordField) {
    return "reject_password"
  }
  if (
    params.stepNeedsTarget &&
    !params.hasValidElemRef &&
    (params.selectorLen < 1 || params.selectorLen > BROWSER_MAX_SELECTOR_LEN)
  ) {
    return "reject_bad_target"
  }
  if (params.isWriteRisk && !params.hasStepApproval) {
    return "pause_approval"
  }
  return "admit"
}

export const verifyBrowserReplayDrift = (params: {
  readonly originMatches: boolean
  readonly requiredLandmarks: number
  readonly matchedLandmarks: number
  readonly minExtractedRows: number
  readonly actualExtractedRows: number
}): BrowserReplayDriftDecision => {
  if (!params.originMatches) return "origin_redirect_blocked"
  if (
    params.matchedLandmarks < params.requiredLandmarks ||
    params.actualExtractedRows < params.minExtractedRows
  ) {
    return "dom_drift_detected"
  }
  return "replay_ok"
}

// ---------------------------------------------------------------------------
// Live CDP Step Safety Policy Mirror (`runtime/cloud/workspace-browser-cdp-policy.coax`, #14558)
// ---------------------------------------------------------------------------

export const CDP_MAX_SNAPSHOT_REFS = 500
export const CDP_MAX_INJECTED_COOKIES = 256

export type CdpOriginDecision =
  | "admit"
  | "admit_subframe"
  | "reject_scheme"
  | "reject_empty"
  | "reject_drift"

export type CdpCookieDecision =
  | "admit"
  | "reject_invalid"
  | "reject_wildcard"
  | "reject_cross_host"
  | "reject_insecure"

export const admitCdpFrameOrigin = (params: {
  readonly scheme: string
  readonly observedOrigin: string
  readonly expectedOrigin: string
  readonly isMainFrame: boolean
  readonly allowCrossOriginSubframe?: boolean | undefined
}): CdpOriginDecision => {
  const scheme = params.scheme.trim().toLowerCase().replace(/:$/, "")
  if (scheme !== "https") {
    return "reject_scheme"
  }
  const observed = params.observedOrigin.trim().toLowerCase()
  const expected = params.expectedOrigin.trim().toLowerCase()
  if (observed.length === 0 || expected.length === 0) {
    return "reject_empty"
  }
  if (observed === expected) {
    return "admit"
  }
  if (!params.isMainFrame && params.allowCrossOriginSubframe === true) {
    return "admit_subframe"
  }
  return "reject_drift"
}

export const admitCdpSnapshotTableSize = (rawCount: number): number => {
  if (!Number.isInteger(rawCount) || rawCount < 0) return -1
  return rawCount > CDP_MAX_SNAPSHOT_REFS ? CDP_MAX_SNAPSHOT_REFS : rawCount
}

export const admitCdpRefLookup = (refIndex: number, tableSize: number): boolean => {
  if (!Number.isInteger(tableSize) || tableSize < 1 || tableSize > CDP_MAX_SNAPSHOT_REFS) {
    return false
  }
  return Number.isInteger(refIndex) && refIndex >= 1 && refIndex <= tableSize
}

export const admitCdpCookieForHost = (params: {
  readonly cookieDomain: string
  readonly expectedHost: string
  readonly cookieIndex: number
  readonly isSecure: boolean
  readonly targetIsHttps: boolean
}): CdpCookieDecision => {
  if (
    !Number.isInteger(params.cookieIndex) ||
    params.cookieIndex < 0 ||
    params.cookieIndex >= CDP_MAX_INJECTED_COOKIES
  ) {
    return "reject_invalid"
  }
  const domain = params.cookieDomain.trim().toLowerCase()
  const expectedHost = params.expectedHost.trim().toLowerCase()
  if (domain.length === 0 || expectedHost.length === 0) {
    return "reject_invalid"
  }
  if (domain.startsWith(".") || domain.includes("*")) {
    return "reject_wildcard"
  }
  if (domain !== expectedHost) {
    return "reject_cross_host"
  }
  if (params.isSecure && !params.targetIsHttps) {
    return "reject_insecure"
  }
  return "admit"
}
