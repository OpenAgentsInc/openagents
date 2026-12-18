/**
 * Runtime inspection helpers for compile-time Psionic Code feature flags.
 *
 * Fail-closed defaults: every optional feature defaults to `false` and the
 * build profile defaults to `"local-psionic"` unless explicitly defined at
 * compile/test time via Bun `--define` or Vitest `define`.
 *
 * NOTE: For dead-code elimination of dynamic `import()` seams in Bun `1.4.0`,
 * always guard directly with `typeof __PSIONIC_FEATURE_*__ !== "undefined" && __PSIONIC_FEATURE_*__`
 * at the call site rather than indirection through helper functions.
 */

export type PsionicBuildProfile = "local-psionic" | "dev" | "cloud"

declare global {
  const __PSIONIC_BUILD_PROFILE__: "local-psionic" | "dev" | "cloud" | undefined
  const __PSIONIC_FEATURE_CLOUD__: boolean | undefined
  const __PSIONIC_FEATURE_REMOTE__: boolean | undefined
  const __PSIONIC_FEATURE_OTEL__: boolean | undefined
  const __PSIONIC_FEATURE_UPDATER__: boolean | undefined
  const __PSIONIC_FEATURE_DEV_TBENCH__: boolean | undefined
  const __PSIONIC_FEATURE_WORKSPACE_TRUST__: boolean | undefined
  const __PSIONIC_FEATURE_DELEGATES__: boolean | undefined
}

export interface PsionicFeatureFlags {
  readonly profile: PsionicBuildProfile
  readonly cloud: boolean
  readonly remote: boolean
  readonly otel: boolean
  readonly updater: boolean
  readonly devTbench: boolean
  readonly workspaceTrust: boolean
  readonly delegates: boolean
}

export function getBuildProfile(): PsionicBuildProfile {
  if (typeof __PSIONIC_BUILD_PROFILE__ !== "undefined") {
    if (
      __PSIONIC_BUILD_PROFILE__ === "local-psionic" ||
      __PSIONIC_BUILD_PROFILE__ === "dev" ||
      __PSIONIC_BUILD_PROFILE__ === "cloud"
    ) {
      return __PSIONIC_BUILD_PROFILE__
    }
  }
  return "local-psionic"
}

export function isCloudFeatureEnabled(): boolean {
  return typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__ === true
}

export function isRemoteFeatureEnabled(): boolean {
  return typeof __PSIONIC_FEATURE_REMOTE__ !== "undefined" && __PSIONIC_FEATURE_REMOTE__ === true
}

export function isOtelFeatureEnabled(): boolean {
  return typeof __PSIONIC_FEATURE_OTEL__ !== "undefined" && __PSIONIC_FEATURE_OTEL__ === true
}

export function isUpdaterFeatureEnabled(): boolean {
  return typeof __PSIONIC_FEATURE_UPDATER__ !== "undefined" && __PSIONIC_FEATURE_UPDATER__ === true
}

export function isDevTbenchFeatureEnabled(): boolean {
  if (typeof __PSIONIC_FEATURE_DEV_TBENCH__ !== "undefined") {
    return __PSIONIC_FEATURE_DEV_TBENCH__ === true
  }
  return true
}

export function isWorkspaceTrustFeatureEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean {
  const raw = env["PSIONIC_FEATURE_WORKSPACE_TRUST"]?.trim().toLowerCase()
  if (raw === "1" || raw === "true" || raw === "yes") return true
  if (raw === "0" || raw === "false" || raw === "no") return false
  return (
    typeof __PSIONIC_FEATURE_WORKSPACE_TRUST__ !== "undefined" &&
    __PSIONIC_FEATURE_WORKSPACE_TRUST__ === true
  )
}

/**
 * Experimental dev-only gate for Mistral 5 Nano (`local/mistral-5-nano`).
 * Defaults to `false` so Mistral 5 Nano is hidden from `/model`, `/models`,
 * `psionic-code models`, and first-run onboarding unless explicitly enabled via
 * `--experimental-mistral-5-nano` or `PSIONIC_EXPERIMENTAL_MISTRAL_5_NANO=1`.
 */
export function isExperimentalMistral5NanoEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean {
  const raw = (
    env["PSIONIC_EXPERIMENTAL_MISTRAL_5_NANO"] ??
    env["PSIONIC_FEATURE_MISTRAL_5_NANO"]
  )
    ?.trim()
    .toLowerCase()
  return raw === "1" || raw === "true" || raw === "yes"
}

export function isDelegatesFeatureEnabled(): boolean {
  return typeof __PSIONIC_FEATURE_DELEGATES__ !== "undefined" && __PSIONIC_FEATURE_DELEGATES__ === true
}

export function getPsionicFeatureFlags(
  env: Readonly<Record<string, string | undefined>> = process.env
): PsionicFeatureFlags {
  return {
    profile: getBuildProfile(),
    cloud: isCloudFeatureEnabled(),
    remote: isRemoteFeatureEnabled(),
    otel: isOtelFeatureEnabled(),
    updater: isUpdaterFeatureEnabled(),
    devTbench: isDevTbenchFeatureEnabled(),
    workspaceTrust: isWorkspaceTrustFeatureEnabled(env),
    delegates: isDelegatesFeatureEnabled()
  }
}
